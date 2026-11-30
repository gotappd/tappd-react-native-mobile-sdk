/**
 * In-app message game blocks (React Native): spin the wheel, scratch & reveal, pick a gift.
 *
 * No SVG or canvas dependency: the wheel is built from rotated, clipped half-discs, the
 * scratch cover is a grid of tiles, and gift boxes are plain Views.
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
import type { Block, InAppMessage } from '../types/inAppMessage';
import {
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
  type IamGameState,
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

function useReduceMotion(): React.MutableRefObject<boolean> {
  const ref = useRef(false);
  useEffect(() => {
    let active = true;
    AccessibilityInfo.isReduceMotionEnabled?.()
      .then((v) => {
        if (active) ref.current = !!v;
      })
      .catch(() => {});
    const sub: any = (AccessibilityInfo as any).addEventListener?.('reduceMotionChanged', (v: boolean) => {
      ref.current = !!v;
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

  const { state, messageId } = ctl;
  const rotation = useRef(
    new Animated.Value(state.result && state.phase === 'revealed' ? targetRotation(state.result.prizeIndex, n, 0, 0) : 0)
  ).current;

  const spin = useCallback(async () => {
    if (getIamGameState(messageId).phase !== 'idle') return;
    const res = await ctl.requestPlay();
    if (!res) return;
    if (res.prizeIndex < 0 || res.prizeIndex >= n) {
      ctl.finishReveal();
      return;
    }
    const fast = reduced.current;
    Animated.timing(rotation, {
      toValue: targetRotation(res.prizeIndex, n, fast ? 1 : 6, Math.random() * 2 - 1),
      duration: fast ? WHEEL_REDUCED_SPIN_MS : WHEEL_SPIN_MS,
      easing: Easing.bezier(0.15, 0.85, 0.2, 1),
      useNativeDriver: true,
    }).start(() => ctl.finishReveal());
  }, [ctl, messageId, n, rotation, reduced]);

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
        <Animated.View style={[styles.wheelLayer, { width: size, height: size, borderRadius: size / 2, overflow: 'hidden', transform: [{ rotate }] }]}>
          {slices.map((s, i) => (
            <WheelWedge key={`w${i}`} size={size} start={s.startAngle} sweep={s.sweep} color={s.fill} />
          ))}
          {n > 1
            ? slices.map((s, i) => (
                <View
                  key={`d${i}`}
                  style={[styles.wheelLayer, { width: size, height: size, transform: [{ rotate: `${s.startAngle}deg` }] }]}
                >
                  <View style={{ position: 'absolute', left: size / 2 - 0.5 * k, top: 0, width: Math.max(1, k), height: size / 2, backgroundColor: border }} />
                </View>
              ))
            : null}
          {slices.map((s, i) => {
            const fitted = fitLabel(s.label, n);
            const font = fitted.fontSize * k;
            return (
              <View
                key={`t${i}`}
                style={[styles.wheelLayer, { width: size, height: size, transform: [{ rotate: `${s.centerAngle - 90}deg` }] }]}
              >
                <Text
                  numberOfLines={1}
                  allowFontScaling={false}
                  style={{
                    position: 'absolute',
                    left: 112 * k,
                    top: size / 2 - font * 0.75,
                    width: 64 * k,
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
        <View
          pointerEvents="none"
          style={[styles.wheelLayer, { width: size, height: size, borderRadius: size / 2, borderWidth: 3 * k, borderColor: border }]}
        />
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            left: size / 2 - 12 * k,
            top: size / 2 - 12 * k,
            width: 24 * k,
            height: 24 * k,
            borderRadius: 12 * k,
            backgroundColor: border,
            borderWidth: 2 * k,
            borderColor: pointer,
          }}
        />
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
    </View>
  );
}

// ---------------------------------------------------------------------------
// Scratch card
// ---------------------------------------------------------------------------

interface ScratchBlockConfig {
  width?: number;
  height?: number;
  coverColor?: string;
  coverImage?: string;
  coverText?: string;
  coverTextColor?: string;
  revealBackground?: string;
  revealTextColor?: string;
  revealText?: string;
  threshold?: number;
  borderRadius?: number;
  alignment?: 'left' | 'center' | 'right';
  padding?: number;
}

export function ScratchBlock({ block }: { block: Block }) {
  const ctl = useIamGame();
  if (!ctl || !ctl.game || ctl.gameBlockId !== block.id) return null;
  return <ScratchGame block={block} ctl={ctl} />;
}

function ScratchGame({ block, ctl }: { block: Block; ctl: IamGameController }) {
  const cfg: ScratchBlockConfig = ((block.config as any).scratch || {}) as ScratchBlockConfig;
  const { state, messageId } = ctl;
  const [avail, onLayout] = useAvailableWidth();
  const pad = clampNumber(cfg.padding, 0, 64, 8);
  const baseW = clampNumber(cfg.width, 160, 480, 300);
  const baseH = clampNumber(cfg.height, 100, 320, 160);
  const room = avail > 0 ? avail - pad * 2 : baseW;
  const w = Math.max(100, Math.min(baseW, room));
  const h = baseH * (w / baseW);
  const threshold = clampNumber(cfg.threshold, 0.2, 0.9, 0.5);
  const radius = clampNumber(cfg.borderRadius, 0, 64, 12);
  const total = SCRATCH_COLS * SCRATCH_ROWS;
  const screenReader = useScreenReader();
  const reduced = useReduceMotion();
  useFinishOnUnmount(ctl);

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

  const scratch = useCallback(
    (x: number, y: number) => {
      const { w: cw, h: ch } = dims.current;
      const from = last.current ?? { x, y };
      last.current = { x, y };
      const brush = Math.max(cw / SCRATCH_COLS, ch / SCRATCH_ROWS) * 0.85;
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
      if (cleared.current.size / total >= threshold) {
        wantClear.current = true;
        maybeFinish();
      }
    },
    [threshold, total, maybeFinish]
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
  const tw = w / SCRATCH_COLS;
  const th = h / SCRATCH_ROWS;
  const coverColor = cfg.coverColor || '#9CA3AF';
  const coverImage = typeof cfg.coverImage === 'string' && cfg.coverImage.trim() ? cfg.coverImage.trim() : '';

  const tiles: ReactNode[] = [];
  if (!done) {
    for (let i = 0; i < total; i++) {
      if (cleared.current.has(i)) continue;
      const c = i % SCRATCH_COLS;
      const r = Math.floor(i / SCRATCH_COLS);
      const left = c * tw;
      const top = r * th;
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
            backgroundColor: coverColor,
            overflow: 'hidden',
          }}
        >
          {coverImage ? (
            <Image source={{ uri: coverImage }} style={{ position: 'absolute', left: -left, top: -top, width: w, height: h }} resizeMode="cover" />
          ) : null}
        </View>
      );
    }
  }

  return (
    <View style={[styles.gameWrap, { alignItems: alignFor(cfg.alignment), padding: pad }]} onLayout={onLayout}>
      <View style={{ width: w, height: h, borderRadius: radius, overflow: 'hidden' }}>
        <View
          style={[StyleSheet.absoluteFill, styles.scratchReveal, { backgroundColor: cfg.revealBackground || '#FFFFFF' }]}
          accessibilityLiveRegion={done ? 'polite' : 'none'}
        >
          <Text style={[styles.scratchRevealText, { color: cfg.revealTextColor || '#111827' }]} numberOfLines={3}>
            {revealText}
          </Text>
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
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              {tiles}
              <Animated.View style={[StyleSheet.absoluteFill, styles.scratchCoverTextWrap, { opacity: coverTextOpacity }]}>
                <Text style={[styles.scratchCoverText, { color: cfg.coverTextColor || '#FFFFFF' }]} numberOfLines={2}>
                  {cfg.coverText ?? 'Scratch here'}
                </Text>
              </Animated.View>
            </View>
          </Animated.View>
        ) : null}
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
    </View>
  );
}

// ---------------------------------------------------------------------------
// Gift boxes
// ---------------------------------------------------------------------------

interface GiftBoxBlockConfig {
  count?: number;
  size?: number;
  boxColor?: string;
  ribbonColor?: string;
  revealTextColor?: string;
  alignment?: 'left' | 'center' | 'right';
  padding?: number;
}

export function GiftBoxBlock({ block, textColor }: { block: Block; textColor?: string }) {
  const ctl = useIamGame();
  if (!ctl || !ctl.game || ctl.gameBlockId !== block.id) return null;
  return <GiftBoxGame block={block} ctl={ctl} textColor={textColor} />;
}

function GiftBoxGame({ block, ctl, textColor }: { block: Block; ctl: IamGameController; textColor?: string }) {
  const cfg: GiftBoxBlockConfig = ((block.config as any).giftbox || {}) as GiftBoxBlockConfig;
  const { state, messageId } = ctl;
  const count = Math.round(clampNumber(cfg.count, 2, 6, 3));
  const pad = clampNumber(cfg.padding, 0, 64, 8);
  const [avail, onLayout] = useAvailableWidth();
  const gap = 12;
  const want = clampNumber(cfg.size, 56, 140, 84);
  // Shrink boxes so the row fits on one line when it can.
  const fit = avail > 0 ? (avail - pad * 2 - gap * (count - 1)) / count : want;
  const size = Math.max(44, Math.min(want, fit));
  const boxColor = cfg.boxColor || '#DC2626';
  const ribbon = cfg.ribbonColor || '#FBBF24';
  const labelColor = cfg.revealTextColor || textColor || '#111827';
  const reduced = useReduceMotion();
  useFinishOnUnmount(ctl);

  // A prize that came with the message has no picked box: show the middle one open.
  const opened =
    state.openedIndex != null ? state.openedIndex : state.result && state.phase === 'revealed' ? Math.floor((count - 1) / 2) : null;
  const anims = useRef(Array.from({ length: 6 }, (_, i) => new Animated.Value(opened === i && state.phase === 'revealed' ? 1 : 0))).current;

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

  return (
    <View style={[styles.gameWrap, { alignItems: alignFor(cfg.alignment), padding: pad }]} onLayout={onLayout}>
      <View style={[styles.giftRow, { gap }]}>
        {Array.from({ length: count }, (_, i) => {
          const isOpen = opened === i;
          const dim = opened !== null && !isOpen;
          const a = anims[i];
          const lidStyle = {
            transform: [
              { translateY: a.interpolate({ inputRange: [0, 1], outputRange: [0, -headroom] }) },
              { rotate: a.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '-16deg'] }) },
            ],
          };
          return (
            <View key={i} style={{ width: size, alignItems: 'center', opacity: dim ? 0.4 : 1 }}>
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
                <View style={{ width: bodyW, height: bodyH, backgroundColor: boxColor, borderBottomLeftRadius: 4, borderBottomRightRadius: 4, alignItems: 'center' }}>
                  <View style={{ width: band, height: '100%', backgroundColor: ribbon }} />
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
                  <View style={{ width: lidW, height: lidH, backgroundColor: boxColor, borderRadius: 3, alignItems: 'center', borderBottomWidth: 1, borderBottomColor: 'rgba(0,0,0,0.18)' }}>
                    <View style={{ width: band, height: '100%', backgroundColor: ribbon }} />
                  </View>
                </Animated.View>
              </Pressable>
              {isOpen && revealed ? (
                <Animated.Text
                  accessibilityLiveRegion="polite"
                  numberOfLines={2}
                  style={[
                    styles.giftLabel,
                    { color: labelColor, width: size + gap, opacity: a.interpolate({ inputRange: [0, 0.6, 1], outputRange: [0, 0, 1] }) },
                  ]}
                >
                  {revealed.label}
                </Animated.Text>
              ) : null}
            </View>
          );
        })}
      </View>
      {revealed?.message ? <Text style={[styles.resultMessage, { color: labelColor }]}>{revealed.message}</Text> : null}
      <GameError text={state.error} />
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
});
