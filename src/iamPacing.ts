/**
 * In-app message pacing: how many messages one session may show.
 *
 * The workspace picks the mode (Settings → General → Sending) and the API sends it with the
 * messages as `inAppPacing`:
 * - sequential: closing a message shows the next one (how the SDK always worked);
 * - one_per_session: one scheduled message per session, plus messages triggered by something the
 *   person did (one per event, MAX_EVENT_MESSAGES in total). Critical messages skip the limits.
 *
 * A session ends after `gapMs` without activity. The state is saved on the device, so page loads
 * and app restarts continue the same session.
 *
 * Pure functions, no storage. Same file in web-sdk and react-native-mobile-sdk; the Flutter port
 * is lib/src/iam/iam_pacing.dart. Keep the three in step.
 */

export type IamPacingMode = 'one_per_session' | 'sequential';

/** Messages triggered by an event that one session may show, one per event name. */
export const MAX_EVENT_MESSAGES = 2;
/** An event-started journey message counts as a reaction to the event for this long. */
export const EVENT_FRESH_MS = 60 * 60 * 1000;
const MAX_HELD = 100;

export interface IamPacingState {
  mode: IamPacingMode;
  /** Last activity (ms). 0 = no session yet. */
  lastAt: number;
  /** This session already showed its scheduled message. */
  scheduledShown: boolean;
  /** Events this session already showed a message for. */
  events: string[];
  /** Messages that lost their turn: each waits until its event happens again after `at`. */
  held: Record<string, { event: string; at: number }>;
}

export function emptyPacingState(mode: IamPacingMode = 'sequential'): IamPacingState {
  return { mode, lastAt: 0, scheduledShown: false, events: [], held: {} };
}

export function normalizePacingMode(raw: unknown): IamPacingMode {
  return raw === 'one_per_session' ? 'one_per_session' : 'sequential';
}

/** Reads saved state; anything unusable becomes an empty state. */
export function parsePacingState(raw: string | null | undefined): IamPacingState {
  try {
    const s = JSON.parse(raw || 'null');
    if (!s || typeof s !== 'object') return emptyPacingState();
    const held: IamPacingState['held'] = {};
    for (const [id, h] of Object.entries((s.held || {}) as Record<string, any>)) {
      if (h && typeof h.event === 'string' && Number.isFinite(h.at)) held[id] = { event: h.event, at: h.at };
    }
    return {
      mode: normalizePacingMode(s.mode),
      lastAt: Number.isFinite(s.lastAt) ? s.lastAt : 0,
      scheduledShown: s.scheduledShown === true,
      events: Array.isArray(s.events) ? s.events.filter((e: unknown) => typeof e === 'string') : [],
      held,
    };
  } catch {
    return emptyPacingState();
  }
}

/** Records activity. After `gapMs` without any, a new session starts with nothing shown. */
export function touchPacing(state: IamPacingState, now: number, gapMs: number): IamPacingState {
  // A last activity in the future means the device clock was moved back: start over.
  const expired = now - state.lastAt > gapMs || state.lastAt > now + gapMs;
  return expired ? { ...state, lastAt: now, scheduledShown: false, events: [] } : { ...state, lastAt: now };
}

/** The event a message reacts to, or null when it is a scheduled message. */
export function pacingEventOf(message: any, now: number): string | null {
  const trigger = message?.triggerConfig || message?.config?.triggerConfig;
  if (trigger?.type === 'event') return trigger.eventName || null;
  if (!message?.pacingEvent) return null;
  // Cached on the device for a while: no longer a reaction, so it takes the scheduled turn.
  const createdAt = new Date(message.createdAt).getTime();
  return Number.isFinite(createdAt) && now - createdAt <= EVENT_FRESH_MS ? String(message.pacingEvent) : null;
}

function isCritical(message: any): boolean {
  return String(message?.displayPriority || '').toLowerCase().trim() === 'critical';
}

function hold(state: IamPacingState, id: string, event: string, at: number): IamPacingState {
  const { [id]: _previous, ...rest } = state.held;
  const entries = Object.entries({ ...rest, [id]: { event, at } });
  return { ...state, held: Object.fromEntries(entries.slice(-MAX_HELD)) };
}

/**
 * Picks the message to show from `sorted` (eligible messages, highest priority first), or null.
 * Returns the state too: event messages that lose their turn are held until the event repeats.
 */
export function pickPacedMessage(
  sorted: any[],
  state: IamPacingState,
  now: number,
  lastEventAt: (eventName: string) => number | undefined,
): { message: any | null; state: IamPacingState } {
  if (state.mode !== 'one_per_session') return { message: sorted[0] || null, state };
  let next = state;
  for (const message of sorted) {
    const id = String(message._id);
    if (isCritical(message)) return { message, state: next };
    const held = next.held[id];
    if (held && !((lastEventAt(held.event) ?? 0) > held.at)) continue;
    const event = held ? held.event : pacingEventOf(message, now);
    if (event) {
      if (next.events.includes(event) || next.events.length >= MAX_EVENT_MESSAGES) {
        next = hold(next, id, event, now);
        continue;
      }
      return { message, state: next };
    }
    if (!next.scheduledShown) return { message, state: next };
  }
  return { message: null, state: next };
}

/**
 * Records that `message` was shown, and holds the other waiting messages for the same event.
 * `waiting` is every message the device knows about.
 */
export function recordPacedMessage(
  state: IamPacingState,
  message: any,
  now: number,
  waiting: any[],
): IamPacingState {
  const id = String(message?._id);
  const event = state.held[id]?.event || pacingEventOf(message, now);
  const { [id]: _shown, ...held } = state.held;
  let next: IamPacingState = { ...state, held };
  if (!event) return { ...next, scheduledShown: true };
  if (!next.events.includes(event)) next = { ...next, events: [...next.events, event] };
  if (state.mode !== 'one_per_session') return next;
  for (const other of waiting) {
    if (!other?._id || String(other._id) === id || other.isTest === true || isCritical(other)) continue;
    if (pacingEventOf(other, now) === event) next = hold(next, String(other._id), event, now);
  }
  return next;
}
