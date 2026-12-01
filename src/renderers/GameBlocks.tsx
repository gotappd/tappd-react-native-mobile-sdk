/**
 * In-app message game blocks (React Native): spin the wheel, scratch & reveal, pick a gift.
 *
 * No SVG or canvas dependency: the wheel is built from rotated, clipped half-discs, the
 * scratch cover is a grid of tiles, and gift boxes are plain Views.
 *
 * Styling v2 (docs/IAM_GAMES_PLAN.md "Game styling v2"): every field is optional and a
 * missing field keeps the v1 look exactly.
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Image,
  PanResponder,
  Pressable,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import type { Block, GiftBoxBlockConfig, InAppMessage, ScratchBlockConfig } from '../types/inAppMessage';
import {
  DEFAULT_CONFETTI_COLORS,
  SCRATCH_COLS,
  SCRATCH_ROWS,
  WHEEL_REDUCED_SPIN_MS,
  WHEEL_SPIN_MS,
  clampNumber,
  fillGameTokens,
  findFirstGameBlock,
  fitLabel,
  getIamClipboard,
  getIamGameClient,
  getIamGameStarter,
  getIamGameState,
  isIamGameWin,
  mixHexColors,
  readIamGame,
  registerIamGameStarter,
  requestIamGamePlay,
  setIamGameState,
  subscribeIamGame,
  targetRotation,
  tilesUnderStroke,
  wheelSlices,
  type IamDeliveredGame,
  type IamGameBlockType,
  type IamGameResult,
  type IamGameShadow,
  type IamGameState,
  type IamGameStyleConfig,
  type WheelBlockConfig,
} from '../iamGames';

// ---------------------------------------------------------------------------
// Controller + context
// ---------------------------------------------------------------------------

export type OnPlayGame = (messageId: string, gameType: IamGameBlockType | null) => Promise<IamGameResult>;

export interface IamGameController {
  messageId: string;
  game: IamDeliveredGame | null;
  gameBlockId: string | null;
  gameType: IamGameBlockType | null;
  state: IamGameState;
  /** Calls /play once; null on failure (state.error is set). */
  requestPlay(): Promise<IamGameResult | null>;
  /** The animation finished: fill tokens and (for a live play) auto-advance. */
  finishReveal(options?: { advance?: boolean }): void;
  /** `play_game` button. */
  start(): void;
  /** Replaces game tokens; blank until the prize is revealed. */
  fill(text: string, html?: boolean): string;
  track(eventType: string, metadata: Record<string, any>): void;
}

const IamGameContext = createContext<IamGameController | null>(null);

export function useIamGame(): IamGameController | null {
  return useContext(IamGameContext);
}

function useGameStore(messageId: string, game: IamDeliveredGame | null): IamGameState {
  const [, force] = useReducer((x: number) => x + 1, 0);
  useEffect(() => subscribeIamGame(messageId, force), [messageId]);
  return getIamGameState(messageId, game);
}

export interface IamGameProviderProps {
  message: InAppMessage;
  currentPageIndex?: number;
  onNavigatePage?: (messageId: string, pageIndex: number) => void;
  /** Overrides the SDK's built-in /play call. */
  onPlayGame?: OnPlayGame;
  children: ReactNode;
}

/**
 * Holds the game for one message. State lives in a module store keyed by message id, so it
 * survives page changes and remounts.
 */
export function IamGameProvider({ message, currentPageIndex, onNavigatePage, onPlayGame, children }: IamGameProviderProps) {
  const parent = useContext(IamGameContext);
  if (parent && parent.messageId === message._id) return <>{children}</>;
  return (
    <IamGameProviderInner
      message={message}
      currentPageIndex={currentPageIndex}
      onNavigatePage={onNavigatePage}
      onPlayGame={onPlayGame}
    >
      {children}
    </IamGameProviderInner>
  );
}

function IamGameProviderInner({ message, currentPageIndex, onNavigatePage, onPlayGame, children }: IamGameProviderProps) {
  const messageId = String(message._id);
  const config: any = message.config;
  const game = useMemo(() => readIamGame(config), [config]);
  const gameBlock = useMemo(() => (game ? findFirstGameBlock(config) : null), [config, game]);
  const state = useGameStore(messageId, game);

  // Latest props for timers and callbacks.
  const live = useRef({ currentPageIndex, onNavigatePage, onPlayGame, config, game, gameBlock });
  live.current = { currentPageIndex, onNavigatePage, onPlayGame, config, game, gameBlock };

  const advanceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (advanceTimer.current) clearTimeout(advanceTimer.current);
  }, []);

  const track = useCallback(
    (eventType: string, metadata: Record<string, any>) => {
      try {
        const r = getIamGameClient()?.track?.(messageId, eventType, metadata);
        if (r && typeof (r as any).catch === 'function') (r as Promise<void>).catch(() => {});
      } catch {
        // tracking never breaks the game
      }
    },
    [messageId]
  );

  const requestPlay = useCallback(() => {
    const type = live.current.gameBlock?.type ?? null;
    return requestIamGamePlay(messageId, (id) => {
      const custom = live.current.onPlayGame;
      if (custom) return custom(id, type);
      const client = getIamGameClient();
      if (!client) return Promise.reject(new Error('Tappd SDK is not initialised'));
      return client.play(id, type);
    });
  }, [messageId]);

  const finishReveal = useCallback(
    (options?: { advance?: boolean }) => {
      const s = getIamGameState(messageId);
      if (s.phase === 'revealed' || !s.result) return;
      setIamGameState(messageId, { phase: 'revealed' });
      if (options?.advance === false) return;

      const { config: cfg, game: g, currentPageIndex: page = 0 } = live.current;
      const pages = Array.isArray(cfg?.pages) ? cfg.pages.length : 0;
      let target = g?.revealPageIndex;
      if (target === undefined) target = page + 1 < pages ? page + 1 : undefined;
      if (target === undefined || target < 0 || target >= pages || target === page) return;
      const delay = g?.autoAdvanceMs ?? 1500;
      if (advanceTimer.current) clearTimeout(advanceTimer.current);
      advanceTimer.current = setTimeout(() => {
        advanceTimer.current = null;
        live.current.onNavigatePage?.(messageId, target!);
      }, delay);
    },
    [messageId]
  );

  const start = useCallback(() => {
    const s = getIamGameState(messageId);
    if (s.phase !== 'idle') return;
    const starter = getIamGameStarter(messageId);
    if (starter) {
      starter();
      return;
    }
    // The game block isn't on screen: draw the prize and reveal it straight away.
    requestPlay().then((res) => {
      if (res) finishReveal();
    });
  }, [messageId, requestPlay, finishReveal]);

  const revealed = state.phase === 'revealed' ? state.result : null;
  const fill = useCallback((text: string, html = false) => fillGameTokens(text, revealed, html), [revealed]);

  const value = useMemo<IamGameController>(
    () => ({
      messageId,
      game,
      gameBlockId: gameBlock?.id ?? null,
      gameType: gameBlock?.type ?? null,
      state,
      requestPlay,
      finishReveal,
      start,
      fill,
      track,
    }),
    [messageId, game, gameBlock, state, requestPlay, finishReveal, start, fill, track]
  );

  return <IamGameContext.Provider value={value}>{children}</IamGameContext.Provider>;
}

/** Copies the code (host clipboard) or opens the share sheet. */
export async function copyGameCode(code: string): Promise<'copied' | 'shared' | 'none'> {
  if (!code) return 'none';
  const writer = getIamClipboard();
  if (writer) {
    try {
      await writer(code);
      return 'copied';
    } catch {
      // fall through to share
    }
  }
  try {
    await Share.share({ message: code });
    return 'shared';
  } catch {
    return 'none';
  }
}

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

/**
 * Reduce-motion setting. Returned as a ref (read at animation time); a state update also
 * re-renders the block so render-time reads stay current.
 */
function useReduceMotion(): React.MutableRefObject<boolean> {
  const ref = useRef(false);
  const [, setOn] = useState(false);
  useEffect(() => {
    let active = true;
    AccessibilityInfo.isReduceMotionEnabled?.()
      .then((v) => {
        if (!active) return;
        ref.current = !!v;
        setOn(!!v);
      })
      .catch(() => {});
    const sub: any = (AccessibilityInfo as any).addEventListener?.('reduceMotionChanged', (v: boolean) => {
      ref.current = !!v;
      setOn(!!v);
    });
    return () => {
      active = false;
      sub?.remove?.();
    };
  }, []);
  return ref;
}

function useScreenReader(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let active = true;
    AccessibilityInfo.isScreenReaderEnabled?.()
      .then((v) => {
        if (active) setOn(!!v);
      })
      .catch(() => {});
    const sub: any = (AccessibilityInfo as any).addEventListener?.('screenReaderChanged', (v: boolean) => setOn(!!v));
    return () => {
      active = false;
      sub?.remove?.();
    };
  }, []);
  return on;
}

/** Ends a half-finished reveal when the block unmounts (e.g. the customer changed page). */
function useFinishOnUnmount(ctl: IamGameController) {
  const ref = useRef(ctl);
  ref.current = ctl;
  useEffect(
    () => () => {
      const s = getIamGameState(ref.current.messageId);
      if (s.phase === 'revealing') ref.current.finishReveal({ advance: false });
    },
    []
  );
}

function alignFor(a?: string) {
  if (a === 'left') return 'flex-start' as const;
  if (a === 'right') return 'flex-end' as const;
  return 'center' as const;
}

function useAvailableWidth(): [number, (e: LayoutChangeEvent) => void] {
  const [w, setW] = useState(0);
  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const next = e.nativeEvent.layout.width;
    setW((prev) => (Math.abs(prev - next) > 0.5 ? next : prev));
  }, []);
  return [w, onLayout];
}

function GameError({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <Text style={styles.error} accessibilityLiveRegion="polite" accessibilityRole="alert">
      {text}
    </Text>
  );
}

/** True when a numeric styling field was actually set (so v1 defaults apply otherwise). */
function hasNum(v: unknown): boolean {
  return v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v));
}

function nonEmpty(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function colorList(v: unknown, max = 6): string[] {
  return Array.isArray(v) ? v.filter((c) => typeof c === 'string' && c.trim()).slice(0, max) : [];
}

function shadowStyle(shadow?: IamGameShadow) {
  if (shadow === 'soft') {
    return { shadowColor: '#000', shadowOpacity: 0.14, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 3 };
  }
  if (shadow === 'lifted') {
    return { shadowColor: '#000', shadowOpacity: 0.24, shadowRadius: 16, shadowOffset: { width: 0, height: 8 }, elevation: 8 };
  }
  return null;
}

/** "Copied" for 2s after a tap; copies through the same path as the `copy_code` button. */
function useCopy(code: string | null | undefined): [boolean, () => void] {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = useCallback(() => {
    if (!code) return;
    copyGameCode(code).then((how) => {
      if (how === 'copied') setCopied(true);
    });
  }, [code]);
  return [copied, copy];
}

function CodeChip({ code, color }: { code: string; color: string }) {
  const [copied, copy] = useCopy(code);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={copied ? 'Copied' : `Code ${code}. Copy`}
      onPress={copy}
      style={[styles.codeChip, { borderColor: color }]}
    >
      <Text style={[styles.codeChipText, { color }]} numberOfLines={1}>
        {copied ? 'Copied' : code}
      </Text>
    </Pressable>
  );
}

// ---------------------------------------------------------------------------
// Confetti: a short Animated burst, no extra dependencies.
// ---------------------------------------------------------------------------

const CONFETTI_PIECES = 28;
const CONFETTI_MS = 1400;

interface ConfettiPiece {
  color: string;
  vx: number;
  vy: number;
  spin: number;
  w: number;
  h: number;
  round: boolean;
}

function ConfettiBurst({ colors, onDone }: { colors: string[]; onDone: () => void }) {
  const progress = useRef(new Animated.Value(0)).current;
  const pieces = useMemo<ConfettiPiece[]>(() => {
    const palette = colors.length ? colors : DEFAULT_CONFETTI_COLORS;
    return Array.from({ length: CONFETTI_PIECES }, (_, i) => {
      // Fan out upwards (-160°..-20°), then gravity pulls the pieces down.
      const angle = ((-160 + Math.random() * 140) * Math.PI) / 180;
      const speed = 70 + Math.random() * 90;
      return {
        color: palette[i % palette.length],
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        spin: (Math.random() < 0.5 ? -1 : 1) * (240 + Math.random() * 480),
        w: 5 + Math.random() * 4,
        h: 8 + Math.random() * 5,
        round: Math.random() < 0.3,
      };
    });
  }, [colors.join(',')]);

  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const anim = Animated.timing(progress, {
      toValue: 1,
      duration: CONFETTI_MS,
      easing: Easing.linear,
      useNativeDriver: true,
    });
    anim.start(() => done.current());
    return () => anim.stop();
  }, [progress]);

  const steps = [0, 0.2, 0.4, 0.6, 0.8, 1];
  const gravity = 220;
  return (
    <View pointerEvents="none" style={styles.confettiLayer}>
      {pieces.map((p, i) => {
        const tx = progress.interpolate({ inputRange: steps, outputRange: steps.map((t) => p.vx * t * 1.6) });
        const ty = progress.interpolate({
          inputRange: steps,
          outputRange: steps.map((t) => p.vy * t * 1.6 + gravity * t * t),
        });
        const rotate = progress.interpolate({ inputRange: [0, 1], outputRange: ['0deg', `${p.spin}deg`] });
        const opacity = progress.interpolate({ inputRange: [0, 0.7, 1], outputRange: [1, 1, 0] });
        return (
          <Animated.View
            key={i}
            style={{
              position: 'absolute',
              width: p.w,
              height: p.round ? p.w : p.h,
              borderRadius: p.round ? p.w / 2 : 1,
              backgroundColor: p.color,
              opacity,
              transform: [{ translateX: tx }, { translateY: ty }, { rotate }],
            }}
          />
        );
      })}
    </View>
  );
}

/**
 * Fires once when a live play reaches 'revealed' with a winning prize and `confetti` is on.
 * Never for a result that came with the message, and never with reduce motion.
 */
function useConfetti(
  ctl: IamGameController,
  cfg: IamGameStyleConfig,
  reduced: React.MutableRefObject<boolean>
): ReactNode {
  const [burst, setBurst] = useState(0);
  const { phase, fromServer, result } = ctl.state;
  const prev = useRef(phase);
  useEffect(() => {
    const was = prev.current;
    prev.current = phase;
    if (cfg.confetti !== true || phase !== 'revealed' || was === 'revealed' || fromServer) return;
    if (reduced.current || !isIamGameWin(ctl.game, result)) return;
    setBurst((b) => b + 1);
  }, [phase]); // eslint-disable-line react-hooks/exhaustive-deps

  const colors = colorList(cfg.confettiColors);
  const clear = useCallback(() => setBurst(0), []);
  return burst ? <ConfettiBurst key={burst} colors={colors} onDone={clear} /> : null;
}

// ---------------------------------------------------------------------------
// Wheel
// ---------------------------------------------------------------------------

/**
 * One slice from 12 o'clock clockwise by `sweep` (<= 180): a half-disc rotated inside a
 * clip of the wheel's right half. The whole slice is then rotated to its start angle.
 */
function WheelWedge({ size, start, sweep, color }: { size: number; start: number; sweep: number; color: string }) {
  const half = size / 2;
  if (sweep >= 359.9) {
    return <View style={[StyleSheet.absoluteFill, { borderRadius: half, backgroundColor: color }]} />;
  }
  return (
    <View style={[styles.wheelLayer, { width: size, height: size, transform: [{ rotate: `${start}deg` }] }]}>
      <View style={{ position: 'absolute', left: half, top: 0, width: half, height: size, overflow: 'hidden' }}>
        <View
          style={{
            position: 'absolute',
            left: -half,
            top: 0,
            width: size,
            height: size,
            transform: [{ rotate: `${sweep - 180}deg` }],
          }}
        >
          <View
            style={{
              position: 'absolute',
              left: half,
              top: 0,
              width: half,
              height: size,
              backgroundColor: color,
              borderTopRightRadius: half,
              borderBottomRightRadius: half,
            }}
          />
        </View>
      </View>
    </View>
  );
}

const WHEEL_LIGHTS = 16;

export function WheelBlock({ block }: { block: Block }) {
  const ctl = useIamGame();
  if (!ctl || !ctl.game || ctl.gameBlockId !== block.id) return null;
  return <WheelGame block={block} ctl={ctl} />;
}

function WheelGame({ block, ctl }: { block: Block; ctl: IamGameController }) {
  const cfg: WheelBlockConfig = ((block.config as any).wheel || {}) as WheelBlockConfig;
  const game = ctl.game!;
  const labels = game.prizes.map((p) => p.label);
  const n = labels.length;
  const slices = useMemo(() => wheelSlices(labels, cfg), [labels.join('\u0000'), cfg]);
  const [avail, onLayout] = useAvailableWidth();
  const pad = clampNumber(cfg.padding, 0, 64, 8);
  const want = clampNumber(cfg.size, 160, 480, 280);
  const size = Math.max(120, avail > 0 ? Math.min(want, avail - pad * 2) : want);
  const k = size / 200;
  const reduced = useReduceMotion();
  useFinishOnUnmount(ctl);
  const confetti = useConfetti(ctl, cfg, reduced);

  const { state, messageId } = ctl;
  const rotation = useRef(
    new Animated.Value(state.result && state.phase === 'revealed' ? targetRotation(state.result.prizeIndex, n, 0, 0) : 0)
  ).current;

  // Rim lights chase while the wheel spins.
  const lights = cfg.rimLights === true;
  const chase = useRef(new Animated.Value(0)).current;
  const chaseLoop = useRef<Animated.CompositeAnimation | null>(null);
  const [spinning, setSpinning] = useState(false);
  useEffect(() => () => chaseLoop.current?.stop(), []);

  const spinMs = hasNum(cfg.spinSeconds) ? clampNumber(cfg.spinSeconds, 2, 10, 4.5) * 1000 : WHEEL_SPIN_MS;

  const spin = useCallback(async () => {
    if (getIamGameState(messageId).phase !== 'idle') return;
    const res = await ctl.requestPlay();
    if (!res) return;
    if (res.prizeIndex < 0 || res.prizeIndex >= n) {
      ctl.finishReveal();
      return;
    }
    const fast = reduced.current;
    if (lights && !fast) {
      setSpinning(true);
      chase.setValue(0);
      chaseLoop.current = Animated.loop(
        Animated.timing(chase, { toValue: 1, duration: 360, easing: Easing.linear, useNativeDriver: true })
      );
      chaseLoop.current.start();
    }
    Animated.timing(rotation, {
      toValue: targetRotation(res.prizeIndex, n, fast ? 1 : 6, Math.random() * 2 - 1),
      duration: fast ? WHEEL_REDUCED_SPIN_MS : spinMs,
      easing: Easing.bezier(0.15, 0.85, 0.2, 1),
      useNativeDriver: true,
    }).start(() => {
      chaseLoop.current?.stop();
      chaseLoop.current = null;
      setSpinning(false);
      ctl.finishReveal();
    });
  }, [ctl, messageId, n, rotation, reduced, lights, chase, spinMs]);

  const spinRef = useRef(spin);
  spinRef.current = spin;
  useEffect(() => registerIamGameStarter(messageId, () => spinRef.current()), [messageId]);

  if (!n) return null;

  const border = cfg.borderColor || '#FFFFFF';
  const pointer = cfg.pointerColor || '#111827';
  const rotate = rotation.interpolate({ inputRange: [0, 360], outputRange: ['0deg', '360deg'] });
  const idle = state.phase === 'idle';
  const revealedPrize = state.phase === 'revealed' ? state.result : null;
  const spokenPrizes = labels.join(', ');

  // Geometry in a 200-unit wheel. v1 (no rimWidth): slices fill r=100 and a 3-unit border
  // is drawn over them. v2: the rim is a ring from r=100-rimWidth to 100.
  const v2Rim = hasNum(cfg.rimWidth);
  const rimW = v2Rim ? clampNumber(cfg.rimWidth, 2, 14, 3) : 3;
  const discR = v2Rim ? 100 - rimW : 100;
  const disc = discR * 2 * k;
  const discOff = (100 - discR) * k;

  const hubImage = nonEmpty(cfg.hubImage);
  const hubText = hubImage ? '' : Array.from(nonEmpty(cfg.hubText)).slice(0, 6).join('');
  const bigHub = !!hubImage || !!hubText;
  const hubR = bigHub ? 22 : 12;
  const hubFill = cfg.hubColor || border;
  const hubTextColor = cfg.hubTextColor || pointer;

  // Labels run from just outside the hub to 76 units out (v1: 12..76).
  const labelStart = bigHub ? hubR + 4 : 12;
  const labelEnd = Math.min(76, discR - 4);
  const labelW = labelEnd - labelStart;
  const labelScale = Math.min(1, labelW / 64);

  const shadow = shadowStyle(cfg.shadow);
  const lightColor = cfg.lightColor || '#FDE68A';
  const lightRing = v2Rim ? 100 - rimW / 2 : 98.5;
  const bulbR = v2Rim ? Math.max(1.6, rimW * 0.3) : 1.4;

  return (
    <View style={[styles.gameWrap, { alignItems: alignFor(cfg.alignment), padding: pad }]} onLayout={onLayout}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={revealedPrize ? `Prize wheel. You won ${revealedPrize.label}` : `Prize wheel: ${spokenPrizes}. Spin the wheel`}
        accessibilityState={{ disabled: !idle, busy: state.phase === 'playing' || state.phase === 'revealing' }}
        disabled={!idle}
        onPress={() => spinRef.current()}
        style={{ width: size, height: size }}
      >
        {v2Rim || shadow ? (
          <View
            pointerEvents="none"
            style={[styles.wheelLayer, { width: size, height: size, borderRadius: size / 2, backgroundColor: border }, shadow]}
          />
        ) : null}
        <Animated.View
          style={[
            styles.wheelLayer,
            { left: discOff, top: discOff, width: disc, height: disc, borderRadius: disc / 2, overflow: 'hidden', transform: [{ rotate }] },
          ]}
        >
          {slices.map((s, i) => (
            <WheelWedge key={`w${i}`} size={disc} start={s.startAngle} sweep={s.sweep} color={s.fill} />
          ))}
          {n > 1
            ? slices.map((s, i) => (
                <View
                  key={`d${i}`}
                  style={[styles.wheelLayer, { width: disc, height: disc, transform: [{ rotate: `${s.startAngle}deg` }] }]}
                >
                  <View style={{ position: 'absolute', left: disc / 2 - 0.5 * k, top: 0, width: Math.max(1, k), height: disc / 2, backgroundColor: border }} />
                </View>
              ))
            : null}
          {slices.map((s, i) => {
            const fitted = fitLabel(s.label, n);
            const font = fitted.fontSize * k * labelScale;
            return (
              <View
                key={`t${i}`}
                style={[styles.wheelLayer, { width: disc, height: disc, transform: [{ rotate: `${s.centerAngle - 90}deg` }] }]}
              >
                <Text
                  numberOfLines={1}
                  allowFontScaling={false}
                  style={{
                    position: 'absolute',
                    left: disc / 2 + labelStart * k,
                    top: disc / 2 - font * 0.75,
                    width: labelW * k,
                    height: font * 1.5,
                    lineHeight: font * 1.5,
                    fontSize: font,
                    fontWeight: '600',
                    textAlign: 'right',
                    color: s.textColor,
                  }}
                >
                  {fitted.text}
                </Text>
              </View>
            );
          })}
        </Animated.View>
        {!v2Rim ? (
          <View
            pointerEvents="none"
            style={[styles.wheelLayer, { width: size, height: size, borderRadius: size / 2, borderWidth: 3 * k, borderColor: border }]}
          />
        ) : null}
        {lights
          ? Array.from({ length: WHEEL_LIGHTS }, (_, i) => {
              const a = (i * 2 * Math.PI) / WHEEL_LIGHTS;
              const cx = (100 + lightRing * Math.sin(a)) * k;
              const cy = (100 - lightRing * Math.cos(a)) * k;
              const r = bulbR * k;
              const even = i % 2 === 0;
              const opacity = spinning
                ? chase.interpolate({ inputRange: [0, 0.5, 1], outputRange: even ? [1, 0.25, 1] : [0.25, 1, 0.25] })
                : 1;
              return (
                <Animated.View
                  key={`l${i}`}
                  pointerEvents="none"
                  style={{
                    position: 'absolute',
                    left: cx - r,
                    top: cy - r,
                    width: r * 2,
                    height: r * 2,
                    borderRadius: r,
                    backgroundColor: lightColor,
                    opacity,
                    shadowColor: lightColor,
                    shadowOpacity: 0.9,
                    shadowRadius: r * 1.5,
                    shadowOffset: { width: 0, height: 0 },
                  }}
                />
              );
            })
          : null}
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            left: size / 2 - hubR * k,
            top: size / 2 - hubR * k,
            width: hubR * 2 * k,
            height: hubR * 2 * k,
            borderRadius: hubR * k,
            backgroundColor: hubFill,
            borderWidth: 2 * k,
            borderColor: pointer,
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'hidden',
          }}
        >
          {hubImage ? (
            <Image
              source={{ uri: hubImage }}
              resizeMode="cover"
              style={{ width: (hubR - 2) * 2 * k, height: (hubR - 2) * 2 * k, borderRadius: (hubR - 2) * k }}
            />
          ) : hubText ? (
            <Text
              numberOfLines={1}
              allowFontScaling={false}
              style={{
                fontSize: Math.min(11, 34 / (0.62 * Math.max(1, hubText.length))) * k,
                fontWeight: '800',
                color: hubTextColor,
                textAlign: 'center',
              }}
            >
              {hubText}
            </Text>
          ) : null}
        </View>
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            left: size / 2 - 10 * k,
            top: 0,
            width: 0,
            height: 0,
            borderLeftWidth: 10 * k,
            borderRightWidth: 10 * k,
            borderTopWidth: 18 * k,
            borderLeftColor: 'transparent',
            borderRightColor: 'transparent',
            borderTopColor: pointer,
          }}
        />
      </Pressable>
      {revealedPrize ? (
        <View style={styles.wheelResult} accessibilityLiveRegion="polite">
          <Text style={styles.resultLabel}>{revealedPrize.label}</Text>
          {revealedPrize.message ? <Text style={styles.resultMessage}>{revealedPrize.message}</Text> : null}
        </View>
      ) : null}
      <GameError text={state.error} />
      {confetti}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Scratch card
// ---------------------------------------------------------------------------

export function ScratchBlock({ block }: { block: Block }) {
  const ctl = useIamGame();
  if (!ctl || !ctl.game || ctl.gameBlockId !== block.id) return null;
  return <ScratchGame block={block} ctl={ctl} />;
}

const BRUSH_SHARE: Record<string, number> = { small: 0.08, medium: 0.13, large: 0.2 };

/** Cover color for one tile: flat, a diagonal gradient, or banded "foil". */
function scratchTileColor(cfg: ScratchBlockConfig, base: string, second: string, c: number, r: number): string {
  if (cfg.coverStyle === 'gradient') {
    const t = (c / (SCRATCH_COLS - 1) + r / (SCRATCH_ROWS - 1)) / 2;
    return mixHexColors(base, second, t);
  }
  if (cfg.coverStyle === 'foil') {
    const d = (c / (SCRATCH_COLS - 1)) * 0.7 + (r / (SCRATCH_ROWS - 1)) * 0.3;
    const t = 0.5 - 0.5 * Math.cos(d * Math.PI * 3);
    const tone = mixHexColors(base, second, t);
    // A soft highlight band across the diagonal.
    const glint = Math.max(0, 1 - Math.abs(d - 0.38) / 0.12);
    return glint > 0 ? mixHexColors(tone, '#FFFFFF', glint * 0.35) : tone;
  }
  return base;
}

function ScratchGame({ block, ctl }: { block: Block; ctl: IamGameController }) {
  const cfg: ScratchBlockConfig = ((block.config as any).scratch || {}) as ScratchBlockConfig;
  const { state, messageId } = ctl;
  const [avail, onLayout] = useAvailableWidth();
  const pad = clampNumber(cfg.padding, 0, 64, 8);
  const baseW = clampNumber(cfg.width, 160, 480, 300);
  const baseH = clampNumber(cfg.height, 100, 320, 160);
  const room = avail > 0 ? avail - pad * 2 : baseW;
  const shape = cfg.shape;
  const w = cfg.fullWidth === true && avail > 0 ? Math.max(100, room) : Math.max(100, Math.min(baseW, room));
  const h = shape === 'circle' ? w : baseH * (w / baseW);
  const threshold = clampNumber(cfg.threshold, 0.2, 0.9, 0.5);
  const baseRadius = clampNumber(cfg.borderRadius, 0, 64, 12);
  // 'ticket' has no true notch (no masking without a native dependency): it uses the rounded corners.
  const radius = shape === 'rectangle' ? 0 : shape === 'pill' ? h / 2 : shape === 'circle' ? w / 2 : baseRadius;
  const screenReader = useScreenReader();
  const reduced = useReduceMotion();
  useFinishOnUnmount(ctl);
  const confetti = useConfetti(ctl, cfg, reduced);

  // A circle only counts tiles inside it towards the threshold.
  const countable = useMemo(() => {
    const out = new Set<number>();
    for (let i = 0; i < SCRATCH_COLS * SCRATCH_ROWS; i++) {
      if (shape === 'circle') {
        const c = i % SCRATCH_COLS;
        const r = Math.floor(i / SCRATCH_COLS);
        const dx = (c + 0.5) / SCRATCH_COLS - 0.5;
        const dy = (r + 0.5) / SCRATCH_ROWS - 0.5;
        if (dx * dx + dy * dy > 0.25) continue;
      }
      out.add(i);
    }
    return out;
  }, [shape]);
  const total = countable.size;

  const cleared = useRef<Set<number>>(new Set());
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const coverOpacity = useRef(new Animated.Value(1)).current;
  const coverTextOpacity = useRef(new Animated.Value(1)).current;
  const wantClear = useRef(false);
  const fading = useRef(false);
  const last = useRef<{ x: number; y: number } | null>(null);
  const dims = useRef({ w, h });
  dims.current = { w, h };

  const done = state.phase === 'revealed';

  // Idle hint until the first scratch.
  const hint = cfg.hint === 'shine' || cfg.hint === 'swipe' ? cfg.hint : null;
  const [touched, setTouched] = useState(false);
  const hintAnim = useRef(new Animated.Value(0)).current;
  const hintOn = !!hint && !touched && state.phase === 'idle' && !reduced.current;
  useEffect(() => {
    if (!hintOn) return;
    hintAnim.setValue(0);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(hintAnim, {
          toValue: 1,
          duration: hint === 'shine' ? 1300 : 1600,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.delay(hint === 'shine' ? 900 : 400),
        Animated.timing(hintAnim, { toValue: 0, duration: 0, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [hintOn, hint, hintAnim]);

  const maybeFinish = useCallback(() => {
    const s = getIamGameState(messageId);
    if (!wantClear.current || !s.result || s.phase === 'revealed' || fading.current) return;
    fading.current = true;
    Animated.timing(coverOpacity, {
      toValue: 0,
      duration: reduced.current ? 120 : 350,
      useNativeDriver: true,
    }).start(() => ctl.finishReveal());
  }, [ctl, messageId, coverOpacity, reduced]);

  const begin = useCallback(() => {
    setTouched(true);
    const s = getIamGameState(messageId);
    if (s.phase !== 'idle') return;
    Animated.timing(coverTextOpacity, { toValue: 0, duration: 200, useNativeDriver: true }).start();
    ctl.requestPlay().then((res) => {
      if (!res) {
        // Put the cover back so the customer can try again.
        cleared.current.clear();
        wantClear.current = false;
        fading.current = false;
        coverOpacity.setValue(1);
        coverTextOpacity.setValue(1);
        bump();
        return;
      }
      maybeFinish();
    });
  }, [ctl, messageId, coverOpacity, coverTextOpacity, maybeFinish]);

  const clearAll = useCallback(() => {
    if (getIamGameState(messageId).phase === 'revealed') return;
    wantClear.current = true;
    begin();
    maybeFinish();
  }, [messageId, begin, maybeFinish]);

  const brushShare = cfg.brushSize ? BRUSH_SHARE[cfg.brushSize] : undefined;
  const scratch = useCallback(
    (x: number, y: number) => {
      const { w: cw, h: ch } = dims.current;
      const from = last.current ?? { x, y };
      last.current = { x, y };
      const brush = brushShare ? Math.min(cw, ch) * brushShare : Math.max(cw / SCRATCH_COLS, ch / SCRATCH_ROWS) * 0.85;
      const hits = tilesUnderStroke(from.x, from.y, x, y, cw, ch, brush);
      let changed = false;
      for (const t of hits) {
        if (!cleared.current.has(t)) {
          cleared.current.add(t);
          changed = true;
        }
      }
      if (!changed) return;
      bump();
      let counted = 0;
      cleared.current.forEach((t) => {
        if (countable.has(t)) counted++;
      });
      if (counted / total >= threshold) {
        wantClear.current = true;
        maybeFinish();
      }
    },
    [threshold, total, countable, brushShare, maybeFinish]
  );

  const handlers = useRef({ begin, scratch, clearAll });
  handlers.current = { begin, scratch, clearAll };
  const doneRef = useRef(done);
  doneRef.current = done;

  useEffect(() => registerIamGameStarter(messageId, () => handlers.current.clearAll()), [messageId]);

  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !doneRef.current,
        onStartShouldSetPanResponderCapture: () => !doneRef.current,
        onMoveShouldSetPanResponder: () => !doneRef.current,
        onMoveShouldSetPanResponderCapture: () => !doneRef.current,
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
        onPanResponderGrant: (e) => {
          last.current = null;
          handlers.current.begin();
          handlers.current.scratch(e.nativeEvent.locationX, e.nativeEvent.locationY);
        },
        onPanResponderMove: (e) => {
          handlers.current.scratch(e.nativeEvent.locationX, e.nativeEvent.locationY);
        },
        onPanResponderRelease: () => {
          last.current = null;
        },
        onPanResponderTerminate: () => {
          last.current = null;
        },
      }),
    []
  );

  const revealText = fillGameTokens(cfg.revealText || '[[game.prize]]', state.result);
  const revealSubtext = cfg.revealSubtext ? fillGameTokens(cfg.revealSubtext, state.result).trim() : '';
  const revealColor = cfg.revealTextColor || '#111827';
  const revealBg = cfg.revealBackground || '#FFFFFF';
  const revealImage = nonEmpty(cfg.revealImage);
  const code = cfg.showCode === true ? state.result?.code ?? null : null;
  const tw = w / SCRATCH_COLS;
  const th = h / SCRATCH_ROWS;
  const coverColor = cfg.coverColor || '#9CA3AF';
  const coverColor2 = cfg.coverColor2 || mixHexColors(coverColor, '#000000', 0.25);
  const coverImage = nonEmpty(cfg.coverImage);
  const pattern = cfg.coverPattern;
  const coverTextColor = cfg.coverTextColor || '#FFFFFF';
  const coverTextSize = hasNum(cfg.coverTextSize) ? clampNumber(cfg.coverTextSize, 12, 40, 16) : null;
  const coverIcon = Array.from(nonEmpty(cfg.coverIcon)).slice(0, 4).join('');
  const coverSubtext = nonEmpty(cfg.coverSubtext);
  const borderW = hasNum(cfg.borderWidth) ? clampNumber(cfg.borderWidth, 0, 8, 0) : 0;
  const shadow = shadowStyle(cfg.shadow);
  const short = Math.min(tw, th);

  const tiles: ReactNode[] = [];
  if (!done) {
    for (let i = 0; i < SCRATCH_COLS * SCRATCH_ROWS; i++) {
      if (cleared.current.has(i)) continue;
      const c = i % SCRATCH_COLS;
      const r = Math.floor(i / SCRATCH_COLS);
      const left = c * tw;
      const top = r * th;
      // Deterministic sparkle placement so the pattern doesn't jump between renders.
      const sparkle = pattern === 'sparkle' && (i * 37 + 11) % 6 === 0;
      tiles.push(
        <View
          key={i}
          style={{
            position: 'absolute',
            left,
            top,
            // Slight overlap hides hairline seams between tiles.
            width: tw + 0.6,
            height: th + 0.6,
            backgroundColor: scratchTileColor(cfg, coverColor, coverColor2, c, r),
            overflow: 'hidden',
          }}
        >
          {coverImage ? (
            <Image source={{ uri: coverImage }} style={{ position: 'absolute', left: -left, top: -top, width: w, height: h }} resizeMode="cover" />
          ) : null}
          {pattern === 'dots' ? (
            <View
              style={{
                position: 'absolute',
                left: tw / 2 - short * 0.1,
                top: th / 2 - short * 0.1,
                width: short * 0.2,
                height: short * 0.2,
                borderRadius: short * 0.1,
                backgroundColor: 'rgba(255,255,255,0.3)',
              }}
            />
          ) : pattern === 'stripes' ? (
            <View style={{ position: 'absolute', left: 0, right: 0, top: th * 0.3, height: th * 0.25, backgroundColor: 'rgba(255,255,255,0.16)' }} />
          ) : sparkle ? (
            <Text
              allowFontScaling={false}
              style={{
                position: 'absolute',
                left: ((i * 13) % 5) * (tw / 8),
                top: ((i * 7) % 3) * (th / 6),
                fontSize: short * 0.55,
                lineHeight: short * 0.7,
                color: 'rgba(255,255,255,0.75)',
              }}
            >
              {'✦'}
            </Text>
          ) : null}
        </View>
      );
    }
  }

  let hintNode: ReactNode = null;
  if (hintOn && hint === 'shine') {
    hintNode = (
      <Animated.View
        style={{
          position: 'absolute',
          top: -h * 0.5,
          left: 0,
          width: Math.max(24, w * 0.18),
          height: h * 2,
          backgroundColor: 'rgba(255,255,255,0.32)',
          transform: [
            { translateX: hintAnim.interpolate({ inputRange: [0, 1], outputRange: [-w * 0.3, w * 1.1] }) },
            { rotate: '20deg' },
          ],
        }}
      />
    );
  } else if (hintOn && hint === 'swipe') {
    hintNode = (
      <Animated.Text
        allowFontScaling={false}
        style={{
          position: 'absolute',
          left: w / 2 - 14,
          top: h * 0.62,
          fontSize: 26,
          opacity: hintAnim.interpolate({ inputRange: [0, 0.15, 0.85, 1], outputRange: [0, 1, 1, 0] }),
          transform: [
            { translateX: hintAnim.interpolate({ inputRange: [0, 0.5, 1], outputRange: [-w * 0.22, w * 0.22, -w * 0.12] }) },
            { translateY: hintAnim.interpolate({ inputRange: [0, 0.25, 0.5, 0.75, 1], outputRange: [0, -6, 0, -6, 0] }) },
          ],
        }}
      >
        {'\u{1F446}'}
      </Animated.Text>
    );
  }

  return (
    <View style={[styles.gameWrap, { alignItems: alignFor(cfg.alignment), padding: pad }]} onLayout={onLayout}>
      <View style={[{ width: w, height: h, borderRadius: radius }, shadow ? { backgroundColor: revealBg } : null, shadow]}>
        <View style={{ width: w, height: h, borderRadius: radius, overflow: 'hidden' }}>
          <View
            style={[StyleSheet.absoluteFill, styles.scratchReveal, { backgroundColor: revealBg }]}
            accessibilityLiveRegion={done ? 'polite' : 'none'}
          >
            {revealImage ? <Image source={{ uri: revealImage }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : null}
            <Text
              style={[styles.scratchRevealText, { color: revealColor }, hasNum(cfg.revealTextSize) ? { fontSize: clampNumber(cfg.revealTextSize, 12, 48, 20) } : null]}
              numberOfLines={3}
            >
              {revealText}
            </Text>
            {revealSubtext ? (
              <Text style={[styles.scratchRevealSubtext, { color: revealColor }]} numberOfLines={2}>
                {revealSubtext}
              </Text>
            ) : null}
            {code ? <CodeChip code={code} color={revealColor} /> : null}
          </View>
          {!done ? (
            <Animated.View
              {...pan.panHandlers}
              style={[StyleSheet.absoluteFill, { opacity: coverOpacity }]}
              accessible
              accessibilityRole="button"
              accessibilityLabel={`${cfg.coverText || 'Scratch here'}. Scratch card`}
              accessibilityHint="Double tap to reveal your prize"
              accessibilityActions={[{ name: 'activate' }, { name: 'reveal', label: 'Reveal' }]}
              onAccessibilityAction={(e) => {
                if (e.nativeEvent.actionName === 'activate' || e.nativeEvent.actionName === 'reveal') {
                  handlers.current.clearAll();
                }
              }}
            >
              <View pointerEvents="none" style={[StyleSheet.absoluteFill, { overflow: 'hidden' }]}>
                {tiles}
                {hintNode}
                <Animated.View style={[StyleSheet.absoluteFill, styles.scratchCoverTextWrap, { opacity: coverTextOpacity }]}>
                  {coverIcon ? (
                    <Text style={{ fontSize: (coverTextSize ?? 16) * 1.5, marginBottom: 2 }}>{coverIcon}</Text>
                  ) : null}
                  <Text
                    style={[styles.scratchCoverText, { color: coverTextColor }, coverTextSize ? { fontSize: coverTextSize } : null]}
                    numberOfLines={2}
                  >
                    {cfg.coverText ?? 'Scratch here'}
                  </Text>
                  {coverSubtext ? (
                    <Text
                      style={[styles.scratchCoverSubtext, { color: coverTextColor, fontSize: Math.max(11, (coverTextSize ?? 16) * 0.7) }]}
                      numberOfLines={2}
                    >
                      {coverSubtext}
                    </Text>
                  ) : null}
                </Animated.View>
              </View>
            </Animated.View>
          ) : null}
          {borderW > 0 ? (
            <View
              pointerEvents="none"
              style={[
                StyleSheet.absoluteFill,
                {
                  borderRadius: radius,
                  borderWidth: borderW,
                  borderColor: cfg.borderColor || '#FFFFFF',
                  borderStyle: cfg.borderStyle === 'dashed' ? 'dashed' : 'solid',
                },
              ]}
            />
          ) : null}
        </View>
      </View>
      {!done && screenReader ? (
        <TouchableOpacity
          accessibilityRole="button"
          onPress={() => handlers.current.clearAll()}
          style={styles.revealLink}
        >
          <Text style={styles.revealLinkText}>Reveal</Text>
        </TouchableOpacity>
      ) : null}
      <GameError text={state.error} />
      {confetti}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Gift boxes
// ---------------------------------------------------------------------------

export function GiftBoxBlock({ block, textColor }: { block: Block; textColor?: string }) {
  const ctl = useIamGame();
  if (!ctl || !ctl.game || ctl.gameBlockId !== block.id) return null;
  return <GiftBoxGame block={block} ctl={ctl} textColor={textColor} />;
}

function GiftBadge({
  label,
  code,
  background,
  color,
  width,
  opacity,
}: {
  label: string;
  code: string | null;
  background: string;
  color: string;
  width: number;
  opacity: Animated.AnimatedInterpolation<number>;
}) {
  const [copied, copy] = useCopy(code);
  return (
    <Animated.View accessibilityLiveRegion="polite" style={[styles.giftBadge, { backgroundColor: background, maxWidth: width, opacity }]}>
      <Text style={[styles.giftBadgeLabel, { color }]} numberOfLines={2}>
        {label}
      </Text>
      {code ? (
        <Pressable accessibilityRole="button" accessibilityLabel={copied ? 'Copied' : `Code ${code}. Copy`} onPress={copy}>
          <Text style={[styles.giftBadgeCode, { color }]} numberOfLines={1}>
            {copied ? 'Copied' : code}
          </Text>
        </Pressable>
      ) : null}
    </Animated.View>
  );
}

function GiftBoxGame({ block, ctl, textColor }: { block: Block; ctl: IamGameController; textColor?: string }) {
  const cfg: GiftBoxBlockConfig = ((block.config as any).giftbox || {}) as GiftBoxBlockConfig;
  const { state, messageId } = ctl;
  const count = Math.round(clampNumber(cfg.count, 2, 6, 3));
  const pad = clampNumber(cfg.padding, 0, 64, 8);
  const [avail, onLayout] = useAvailableWidth();
  const gap = hasNum(cfg.gap) ? clampNumber(cfg.gap, 4, 40, 12) : 12;
  const want = clampNumber(cfg.size, 56, 140, 84);
  // Shrink boxes so the row fits on one line when it can.
  const fit = avail > 0 ? (avail - pad * 2 - gap * (count - 1)) / count : want;
  const size = Math.max(44, Math.min(want, fit));
  const boxColor = cfg.boxColor || '#DC2626';
  const boxColors = colorList(cfg.boxColors);
  const ribbon = cfg.ribbonColor || '#FBBF24';
  const badge = cfg.revealStyle === 'badge';
  const labelColor = cfg.revealTextColor || textColor || '#111827';
  const badgeText = cfg.revealTextColor || '#FFFFFF';
  const badgeBg = cfg.revealBackground || '#111827';
  const mark = cfg.boxMark === 'question' || cfg.boxMark === 'number' ? cfg.boxMark : null;
  const markColor = cfg.markColor || '#FFFFFF';
  const dimOthers = cfg.dimOthers !== false;
  const shadow = shadowStyle(cfg.shadow);
  const reduced = useReduceMotion();
  useFinishOnUnmount(ctl);
  const confetti = useConfetti(ctl, cfg, reduced);

  // A prize that came with the message has no picked box: show the middle one open.
  const opened =
    state.openedIndex != null ? state.openedIndex : state.result && state.phase === 'revealed' ? Math.floor((count - 1) / 2) : null;
  const anims = useRef(Array.from({ length: 6 }, (_, i) => new Animated.Value(opened === i && state.phase === 'revealed' ? 1 : 0))).current;

  // Idle animation, staggered per box, until a box is picked.
  const idleAnim = cfg.idleAnimation === 'wiggle' || cfg.idleAnimation === 'float' || cfg.idleAnimation === 'pulse' ? cfg.idleAnimation : null;
  const idles = useRef(Array.from({ length: 6 }, () => new Animated.Value(0))).current;
  const idleOn = !!idleAnim && state.phase === 'idle' && !reduced.current;
  useEffect(() => {
    if (!idleOn) return;
    const up = idleAnim === 'wiggle' ? 700 : idleAnim === 'float' ? 900 : 500;
    const pause = idleAnim === 'wiggle' ? 1400 : idleAnim === 'float' ? 0 : 700;
    const loops = idles.slice(0, count).map((v, i) => {
      v.setValue(0);
      const cycle =
        idleAnim === 'wiggle'
          ? Animated.sequence([
              Animated.timing(v, { toValue: 1, duration: up, easing: Easing.linear, useNativeDriver: true }),
              Animated.timing(v, { toValue: 0, duration: 0, useNativeDriver: true }),
              Animated.delay(pause),
            ])
          : Animated.sequence([
              Animated.timing(v, { toValue: 1, duration: up, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
              Animated.timing(v, { toValue: 0, duration: up, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
              Animated.delay(pause),
            ]);
      return Animated.sequence([Animated.delay(i * 180), Animated.loop(cycle)]);
    });
    const all = Animated.parallel(loops);
    all.start();
    return () => {
      all.stop();
      idles.forEach((v) => v.setValue(0));
    };
  }, [idleOn, idleAnim, count, idles]);

  const open = useCallback(
    async (i: number) => {
      if (getIamGameState(messageId).phase !== 'idle') return;
      setIamGameState(messageId, { openedIndex: i });
      const res = await ctl.requestPlay();
      if (!res) return; // store resets openedIndex and records the error
      Animated.timing(anims[i], {
        toValue: 1,
        duration: reduced.current ? 200 : 550,
        easing: Easing.out(Easing.back(1.4)),
        useNativeDriver: true,
      }).start(() => ctl.finishReveal());
    },
    [ctl, messageId, anims, reduced]
  );

  const openRef = useRef(open);
  openRef.current = open;
  useEffect(
    () => registerIamGameStarter(messageId, () => openRef.current(Math.floor(Math.random() * count))),
    [messageId, count]
  );

  const idle = state.phase === 'idle';
  const revealed = state.phase === 'revealed' ? state.result : null;

  const bodyW = size * 0.86;
  const bodyH = size * 0.62;
  const lidW = size;
  const lidH = size * 0.2;
  const band = size * 0.14;
  const headroom = size * 0.55;

  const idleTransform = (v: Animated.Value) => {
    if (!idleOn) return undefined;
    if (idleAnim === 'wiggle') {
      return [{ rotate: v.interpolate({ inputRange: [0, 0.25, 0.5, 0.75, 1], outputRange: ['0deg', '-6deg', '0deg', '6deg', '0deg'] }) }];
    }
    if (idleAnim === 'float') return [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [0, -Math.max(3, size * 0.06)] }) }];
    return [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [1, 1.06] }) }];
  };

  return (
    <View style={[styles.gameWrap, { alignItems: alignFor(cfg.alignment), padding: pad }]} onLayout={onLayout}>
      <View style={[styles.giftRow, { gap }]}>
        {Array.from({ length: count }, (_, i) => {
          const isOpen = opened === i;
          const dim = dimOthers && opened !== null && !isOpen;
          const a = anims[i];
          const color = boxColors.length ? boxColors[i % boxColors.length] : boxColor;
          const lidStyle = {
            transform: [
              { translateY: a.interpolate({ inputRange: [0, 1], outputRange: [0, -headroom] }) },
              { rotate: a.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '-16deg'] }) },
            ],
          };
          const labelOpacity = a.interpolate({ inputRange: [0, 0.6, 1], outputRange: [0, 0, 1] });
          return (
            <View key={i} style={{ width: size, alignItems: 'center', opacity: dim ? 0.4 : 1 }}>
              <Animated.View style={idleOn ? { transform: idleTransform(idles[i]) as any } : undefined}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    isOpen && revealed ? `Gift box ${i + 1}: ${revealed.label}` : `Gift box ${i + 1} of ${count}. Open`
                  }
                  accessibilityState={{ disabled: !idle, selected: isOpen }}
                  disabled={!idle}
                  onPress={() => openRef.current(i)}
                  style={{ width: size, height: headroom + lidH + bodyH, justifyContent: 'flex-end', alignItems: 'center' }}
                >
                  <View style={[{ width: bodyW, height: bodyH, backgroundColor: color, borderBottomLeftRadius: 4, borderBottomRightRadius: 4, alignItems: 'center' }, shadow]}>
                    <View style={{ width: band, height: '100%', backgroundColor: ribbon }} />
                    {mark ? (
                      <Text
                        allowFontScaling={false}
                        numberOfLines={1}
                        style={[styles.giftMark, { color: markColor, fontSize: bodyH * 0.5, lineHeight: bodyH, height: bodyH, width: bodyW }]}
                      >
                        {mark === 'question' ? '?' : String(i + 1)}
                      </Text>
                    ) : null}
                  </View>
                  <Animated.View
                    style={[
                      {
                        position: 'absolute',
                        bottom: bodyH - 1,
                        width: lidW,
                        height: lidH,
                        alignItems: 'center',
                      },
                      lidStyle,
                    ]}
                  >
                    <View
                      style={{
                        position: 'absolute',
                        top: -size * 0.1,
                        width: size * 0.3,
                        height: size * 0.13,
                        borderRadius: size * 0.07,
                        borderWidth: Math.max(2, size * 0.04),
                        borderColor: ribbon,
                      }}
                    />
                    <View style={[{ width: lidW, height: lidH, backgroundColor: color, borderRadius: 3, alignItems: 'center', borderBottomWidth: 1, borderBottomColor: 'rgba(0,0,0,0.18)' }, shadow]}>
                      <View style={{ width: band, height: '100%', backgroundColor: ribbon }} />
                    </View>
                  </Animated.View>
                </Pressable>
              </Animated.View>
              {isOpen && revealed ? (
                badge ? (
                  <GiftBadge
                    label={revealed.label}
                    code={cfg.showCode === true ? revealed.code : null}
                    background={badgeBg}
                    color={badgeText}
                    width={size + gap}
                    opacity={labelOpacity}
                  />
                ) : (
                  <Animated.Text
                    accessibilityLiveRegion="polite"
                    numberOfLines={2}
                    style={[styles.giftLabel, { color: labelColor, width: size + gap, opacity: labelOpacity }]}
                  >
                    {revealed.label}
                  </Animated.Text>
                )
              ) : null}
            </View>
          );
        })}
      </View>
      {revealed?.message ? <Text style={[styles.resultMessage, { color: badge ? cfg.revealTextColor || textColor || '#4B5563' : labelColor }]}>{revealed.message}</Text> : null}
      <GameError text={state.error} />
      {confetti}
    </View>
  );
}

const styles = StyleSheet.create({
  gameWrap: {
    width: '100%',
    marginVertical: 4,
  },
  wheelLayer: {
    position: 'absolute',
    left: 0,
    top: 0,
  },
  wheelResult: {
    marginTop: 10,
    alignItems: 'center',
  },
  resultLabel: {
    fontSize: 16,
    fontWeight: '700',
    color: '#111827',
    textAlign: 'center',
  },
  resultMessage: {
    marginTop: 4,
    fontSize: 13,
    color: '#4B5563',
    textAlign: 'center',
  },
  error: {
    marginTop: 8,
    fontSize: 13,
    color: '#DC2626',
    textAlign: 'center',
  },
  scratchReveal: {
    alignItems: 'center',
    justifyContent: 'center',
    padding: 12,
  },
  scratchRevealText: {
    fontSize: 20,
    fontWeight: '700',
    textAlign: 'center',
  },
  scratchRevealSubtext: {
    marginTop: 4,
    fontSize: 13,
    opacity: 0.8,
    textAlign: 'center',
  },
  scratchCoverTextWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    padding: 12,
  },
  scratchCoverText: {
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'center',
  },
  scratchCoverSubtext: {
    marginTop: 4,
    opacity: 0.85,
    textAlign: 'center',
  },
  codeChip: {
    marginTop: 8,
    paddingVertical: 4,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    borderStyle: 'dashed',
  },
  codeChipText: {
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 1,
  },
  revealLink: {
    marginTop: 8,
    paddingVertical: 6,
    paddingHorizontal: 12,
  },
  revealLinkText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#2563EB',
  },
  giftRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
  },
  giftLabel: {
    marginTop: 6,
    fontSize: 13,
    fontWeight: '700',
    textAlign: 'center',
  },
  giftMark: {
    position: 'absolute',
    left: 0,
    top: 0,
    fontWeight: '800',
    textAlign: 'center',
    textShadowColor: 'rgba(0,0,0,0.25)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
  giftBadge: {
    marginTop: 6,
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: 10,
    alignItems: 'center',
  },
  giftBadgeLabel: {
    fontSize: 13,
    fontWeight: '700',
    textAlign: 'center',
  },
  giftBadgeCode: {
    marginTop: 2,
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 1,
    textAlign: 'center',
  },
  confettiLayer: {
    position: 'absolute',
    left: '50%',
    top: '40%',
    width: 0,
    height: 0,
    overflow: 'visible',
  },
});
