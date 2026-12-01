/**
 * In-app message games (wheel, scratch, gift box): shared logic with no React in it.
 *
 * The server draws the prize (POST /in-app-messages/:id/play); the device only animates
 * to it. Contract: docs/IAM_GAMES_PLAN.md.
 *
 * Game state lives here, keyed by message id, so it survives page navigation and
 * remounts of the renderer.
 */

export type IamGameBlockType = 'wheel' | 'scratch' | 'giftbox';

export const IAM_GAME_BLOCK_TYPES: IamGameBlockType[] = ['wheel', 'scratch', 'giftbox'];

export interface IamGameResult {
  prizeIndex: number;
  label: string;
  code: string | null;
  message: string | null;
  alreadyPlayed?: boolean;
}

/** `config.game` as delivered to the SDK (odds and discount ids are stripped server side). */
export interface IamDeliveredGame {
  /** `win`: "Counts as a win" (styling v2). Unset = a win when the result has a code. */
  prizes: Array<{ label: string; message?: string; win?: boolean }>;
  revealPageIndex?: number;
  autoAdvanceMs?: number;
  result?: IamGameResult | null;
}

export type IamGamePhase =
  /** Not played yet. */
  | 'idle'
  /** /play request in flight. */
  | 'playing'
  /** Prize known, animation still running. Tokens stay blank. */
  | 'revealing'
  /** Prize shown. Tokens are filled. */
  | 'revealed';

export interface IamGameState {
  phase: IamGamePhase;
  result: IamGameResult | null;
  error: string | null;
  /** Gift box the customer picked (client side only). */
  openedIndex: number | null;
  /** True when the result came with the message (played before): no animation, no auto-advance. */
  fromServer: boolean;
}

export const IAM_GAME_ERROR_TEXT = "Couldn't play right now. Please try again.";

// ---------------------------------------------------------------------------
// Delivered config helpers
// ---------------------------------------------------------------------------

function toResult(raw: any): IamGameResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const prizeIndex = Number(raw.prizeIndex);
  if (!Number.isInteger(prizeIndex) || prizeIndex < 0) return null;
  return {
    prizeIndex,
    label: raw.label != null ? String(raw.label) : '',
    code: raw.code != null && raw.code !== '' ? String(raw.code) : null,
    message: raw.message != null && raw.message !== '' ? String(raw.message) : null,
    alreadyPlayed: raw.alreadyPlayed === true,
  };
}

/** Normalises `config.game`; null when the message has no usable game. */
export function readIamGame(config: any): IamDeliveredGame | null {
  const g = config?.game;
  if (!g || typeof g !== 'object' || !Array.isArray(g.prizes) || g.prizes.length === 0) return null;
  const prizes = g.prizes
    .filter((p: any) => p && typeof p === 'object')
    .map((p: any) => ({
      label: String(p.label ?? ''),
      message: p.message != null ? String(p.message) : undefined,
      win: typeof p.win === 'boolean' ? p.win : undefined,
    }));
  if (!prizes.length) return null;
  const rpi = Number(g.revealPageIndex);
  const ms = Number(g.autoAdvanceMs);
  return {
    prizes,
    revealPageIndex: Number.isInteger(rpi) && rpi >= 0 ? rpi : undefined,
    autoAdvanceMs: Number.isFinite(ms) && ms >= 0 ? ms : undefined,
    result: toResult(g.result),
  };
}

/** Parses the /play response body. Throws when it isn't a success. */
export function parsePlayResponse(json: any): IamGameResult {
  if (!json || json.success === false) {
    throw new Error(json?.message || json?.error || 'Play failed');
  }
  const result = toResult(json.data ?? json);
  if (!result) throw new Error('Play response had no prize');
  return result;
}

/** First game block in the message (pages in order, then legacy root blocks; rows searched). */
export function findFirstGameBlock(config: any): { id: string; type: IamGameBlockType } | null {
  const walk = (blocks: any[] | undefined): { id: string; type: IamGameBlockType } | null => {
    if (!Array.isArray(blocks)) return null;
    const sorted = [...blocks].sort((a, b) => (a?.order ?? 0) - (b?.order ?? 0));
    for (const b of sorted) {
      if (!b) continue;
      if (IAM_GAME_BLOCK_TYPES.includes(b.type)) return { id: String(b.id), type: b.type };
      if (b.type === 'row' && Array.isArray(b.config?.row?.cells)) {
        for (const cell of b.config.row.cells) {
          const hit = walk(cell);
          if (hit) return hit;
        }
      }
    }
    return null;
  };
  if (Array.isArray(config?.pages)) {
    for (const page of config.pages) {
      const hit = walk(page?.blocks);
      if (hit) return hit;
    }
  }
  return walk(config?.blocks);
}

/**
 * Confetti only celebrates a win: `prize.win === true`, or `win` unset and the result
 * carries a code.
 */
export function isIamGameWin(game: IamDeliveredGame | null | undefined, result: IamGameResult | null | undefined): boolean {
  if (!result) return false;
  const win = game?.prizes?.[result.prizeIndex]?.win;
  if (win === true) return true;
  if (win === false) return false;
  return !!result.code;
}

// ---------------------------------------------------------------------------
// Styling v2 (shared by wheel, scratch and giftbox). Every field is optional; a missing
// field keeps the v1 look.
// ---------------------------------------------------------------------------

export type IamGameShadow = 'none' | 'soft' | 'lifted';

export interface IamGameStyleConfig {
  /** Burst on reveal, only when the prize is a win. v1 default false. */
  confetti?: boolean;
  /** 1..6 hex colors. */
  confettiColors?: string[];
  /** v1 default 'none' in this SDK. */
  shadow?: IamGameShadow;
}

export const DEFAULT_CONFETTI_COLORS = ['#F43F5E', '#F59E0B', '#10B981', '#3B82F6', '#A855F7'];

/** Parses #rgb / #rrggbb; null for anything else. */
export function parseHexColor(hex: unknown): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** Linear mix of two hex colors (t = 0 → a, 1 → b). Falls back to `a` when either isn't hex. */
export function mixHexColors(a: string, b: string, t: number): string {
  const ca = parseHexColor(a);
  const cb = parseHexColor(b);
  if (!ca || !cb) return a;
  const k = Math.max(0, Math.min(1, t));
  const ch = (i: number) => Math.round(ca[i] + (cb[i] - ca[i]) * k).toString(16);
  const pad = (x: string) => (x.length < 2 ? `0${x}` : x);
  return `#${pad(ch(0))}${pad(ch(1))}${pad(ch(2))}`;
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

const TOKEN_RE = /\[\[\s*game\.(prize|code|message)\s*\]\]/g;

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Replaces `[[game.prize]]`, `[[game.code]]` and `[[game.message]]`. With no result the
 * tokens become empty strings.
 */
export function fillGameTokens(text: string, result: IamGameResult | null, html = false): string {
  if (typeof text !== 'string' || text.indexOf('[[') === -1) return text;
  const values: Record<string, string> = {
    prize: result?.label ?? '',
    code: result?.code ?? '',
    message: result?.message ?? '',
  };
  return text.replace(TOKEN_RE, (_m, key: string) => (html ? escapeHtml(values[key]) : values[key]));
}

// ---------------------------------------------------------------------------
// Wheel geometry (ported from packages/web-sdk/src/forms/wheel.ts)
// Angles are degrees clockwise from 12 o'clock, where the pointer sits.
// ---------------------------------------------------------------------------

export interface WheelBlockConfig extends IamGameStyleConfig {
  size?: number;
  colors?: string[];
  textColor?: string;
  borderColor?: string;
  pointerColor?: string;
  alignment?: 'left' | 'center' | 'right';
  padding?: number;
  /** Styling v2. Rim width, 2..14 units of a 200-unit wheel (v1: 3). Slice radius = 100 - rimWidth. */
  rimWidth?: number;
  /** Bulbs on the rim; they chase while spinning. */
  rimLights?: boolean;
  /** Default '#FDE68A'. */
  lightColor?: string;
  /** Up to 6 chars, e.g. 'SPIN'. Hub radius grows from 12 to 22 with text or an image. */
  hubText?: string;
  /** Default borderColor. */
  hubColor?: string;
  /** Default pointerColor. */
  hubTextColor?: string;
  /** Logo URL; replaces hubText. */
  hubImage?: string;
  /** 2..10, default 4.5. */
  spinSeconds?: number;
}

export const DEFAULT_WHEEL_COLORS = ['#111827', '#F3F4F6'];
export const WHEEL_SPIN_MS = 4500;
export const WHEEL_REDUCED_SPIN_MS = 600;

export interface WheelSlice {
  label: string;
  fill: string;
  textColor: string;
  startAngle: number;
  sweep: number;
  centerAngle: number;
}

/** Black or white, whichever reads better on the fill. */
export function contrastText(hex: string): string {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(String(hex || '').trim());
  if (!m) return '#111827';
  const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  const [r, g, b] = [0, 2, 4]
    .map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.4 ? '#111827' : '#FFFFFF';
}

export function wheelSlices(labels: string[], cfg: WheelBlockConfig = {}): WheelSlice[] {
  const n = labels.length;
  if (n === 0) return [];
  const colors = (cfg.colors && cfg.colors.length ? cfg.colors : DEFAULT_WHEEL_COLORS).filter(Boolean);
  const palette = colors.length ? colors : DEFAULT_WHEEL_COLORS;
  const seg = 360 / n;
  return labels.map((label, i) => {
    let fill = palette[i % palette.length];
    // The last slice touches the first; with 3+ colors swap in one that matches neither neighbour.
    if (i === n - 1 && n > 1 && palette.length > 2 && n % palette.length === 1) fill = palette[1];
    const auto = !cfg.textColor || cfg.textColor === 'auto';
    const start = i * seg;
    return {
      label,
      fill,
      textColor: auto ? contrastText(fill) : cfg.textColor!,
      startAngle: start,
      sweep: seg,
      centerAngle: start + seg / 2,
    };
  });
}

/**
 * Rotation (degrees, clockwise) that brings slice `index` under the top pointer after
 * `turns` full turns. `jitter` (-1..1) moves the stop within the slice, clear of the edges.
 */
export function targetRotation(index: number, count: number, turns = 6, jitter = 0): number {
  const seg = 360 / count;
  const centre = (index + 0.5) * seg;
  const offset = Math.max(-1, Math.min(1, jitter)) * seg * 0.35;
  return turns * 360 + (360 - centre) + offset;
}

/**
 * Labels run from the rim towards the hub (sizes in a 200-unit wheel). The font shrinks so
 * the label fits in about 60 units; past 6 it is cut short instead.
 */
export function fitLabel(label: string, count: number): { text: string; fontSize: number } {
  const base = count > 8 ? 8 : count > 5 ? 9.5 : 11;
  const room = 60;
  const perChar = 0.6;
  let text = String(label || '').trim();
  let fontSize = Math.min(base, room / (perChar * Math.max(1, text.length)));
  if (fontSize < 6) {
    fontSize = 6;
    const max = Math.floor(room / (perChar * 6));
    text = `${text.slice(0, max - 1)}…`;
  }
  return { text, fontSize: Math.round(fontSize * 10) / 10 };
}

// ---------------------------------------------------------------------------
// Scratch grid
// ---------------------------------------------------------------------------

export const SCRATCH_COLS = 12;
export const SCRATCH_ROWS = 8;

/**
 * Tiles (index = row * cols + col) whose centre lies within `radius` of the segment
 * from (x0,y0) to (x1,y1). Coordinates are in the card's own space.
 */
export function tilesUnderStroke(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  width: number,
  height: number,
  radius: number,
  cols = SCRATCH_COLS,
  rows = SCRATCH_ROWS
): number[] {
  const tw = width / cols;
  const th = height / rows;
  const out: number[] = [];
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy;
  const r2 = radius * radius;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cx = (c + 0.5) * tw;
      const cy = (r + 0.5) * th;
      let t = len2 > 0 ? ((cx - x0) * dx + (cy - y0) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const px = x0 + t * dx - cx;
      const py = y0 + t * dy - cy;
      if (px * px + py * py <= r2) out.push(r * cols + c);
    }
  }
  return out;
}

export function clampNumber(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n) || v === null || v === '') return fallback;
  return Math.max(min, Math.min(max, n));
}

// ---------------------------------------------------------------------------
// Client registry: the SDK instance registers how to call /play and track events.
// ---------------------------------------------------------------------------

export interface IamGameClient {
  play(messageId: string, gameType: IamGameBlockType | null): Promise<IamGameResult>;
  track?(messageId: string, eventType: string, metadata: Record<string, any>): Promise<void> | void;
}

let gameClient: IamGameClient | null = null;

/** Called by TappdSDK on construction. Renderers use it unless `onPlayGame` is passed. */
export function registerIamGameClient(client: IamGameClient | null): void {
  gameClient = client;
}

export function getIamGameClient(): IamGameClient | null {
  return gameClient;
}

export type IamClipboardWriter = (text: string) => void | Promise<void>;

let clipboardWriter: IamClipboardWriter | null = null;

/**
 * Lets the host plug in a clipboard (e.g. `@react-native-clipboard/clipboard`) for the
 * `copy_code` button. Without one the SDK opens the share sheet with the code.
 *
 *   import Clipboard from '@react-native-clipboard/clipboard';
 *   setIamClipboard((text) => Clipboard.setString(text));
 */
export function setIamClipboard(writer: IamClipboardWriter | null): void {
  clipboardWriter = writer;
}

export function getIamClipboard(): IamClipboardWriter | null {
  return clipboardWriter;
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

const states = new Map<string, IamGameState>();
const listeners = new Map<string, Set<() => void>>();
const starters = new Map<string, () => void>();
const inflight = new Map<string, Promise<IamGameResult | null>>();

function initialState(game: IamDeliveredGame | null | undefined): IamGameState {
  const result = game?.result ?? null;
  return {
    phase: result ? 'revealed' : 'idle',
    result,
    error: null,
    openedIndex: null,
    fromServer: !!result,
  };
}

export function getIamGameState(messageId: string, game?: IamDeliveredGame | null): IamGameState {
  let s = states.get(messageId);
  if (!s) {
    s = initialState(game);
    states.set(messageId, s);
  } else if (s.phase === 'idle' && game?.result) {
    // A refreshed message says it was played (e.g. on another device): show that.
    s = initialState(game);
    states.set(messageId, s);
  }
  return s;
}

export function setIamGameState(messageId: string, patch: Partial<IamGameState>): IamGameState {
  const next = { ...getIamGameState(messageId), ...patch };
  states.set(messageId, next);
  listeners.get(messageId)?.forEach((fn) => {
    try {
      fn();
    } catch {
      // listener errors must not break the game
    }
  });
  return next;
}

export function subscribeIamGame(messageId: string, fn: () => void): () => void {
  let set = listeners.get(messageId);
  if (!set) {
    set = new Set();
    listeners.set(messageId, set);
  }
  set.add(fn);
  return () => {
    set!.delete(fn);
  };
}

/** The mounted game block registers how `play_game` starts it. */
export function registerIamGameStarter(messageId: string, start: () => void): () => void {
  starters.set(messageId, start);
  return () => {
    if (starters.get(messageId) === start) starters.delete(messageId);
  };
}

export function getIamGameStarter(messageId: string): (() => void) | null {
  return starters.get(messageId) ?? null;
}

/**
 * Asks the server for the prize once. Double taps share the same request; a finished game
 * returns its result. Resolves null (and records the error) on failure.
 */
export function requestIamGamePlay(
  messageId: string,
  play: (messageId: string) => Promise<IamGameResult>
): Promise<IamGameResult | null> {
  const current = getIamGameState(messageId);
  if (current.result) return Promise.resolve(current.result);
  const pending = inflight.get(messageId);
  if (pending) return pending;

  setIamGameState(messageId, { phase: 'playing', error: null });
  const p = (async () => {
    try {
      const result = await play(messageId);
      setIamGameState(messageId, { phase: 'revealing', result, error: null });
      return result;
    } catch {
      setIamGameState(messageId, { phase: 'idle', result: null, error: IAM_GAME_ERROR_TEXT, openedIndex: null });
      return null;
    } finally {
      inflight.delete(messageId);
    }
  })();
  inflight.set(messageId, p);
  return p;
}

/** Test helper: forget all game state. */
export function resetIamGameStore(): void {
  states.clear();
  listeners.clear();
  starters.clear();
  inflight.clear();
}
