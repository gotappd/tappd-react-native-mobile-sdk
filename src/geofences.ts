/**
 * Geofence helpers. The SDK fetches which geofences to watch (getGeofences) and reports
 * crossings (reportGeofenceEvent); the app, or a location library it already uses, does
 * the actual region monitoring on the device.
 */

export type GeofenceTrigger = 'enter' | 'exit' | 'dwell';

export interface TappdGeofence {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  /** Metres. */
  radius: number;
  /** Which crossings to report; reports for others are ignored by Tappd. */
  triggers: { enter: boolean; exit: boolean; dwell: boolean };
  /** For dwell: how long someone must stay inside before reporting. */
  dwellSeconds: number;
  /** Distance from the position you passed, when you passed one. */
  distanceMeters?: number;
}

export interface TappdGeofenceList {
  geofences: TappdGeofence[];
  /** Phones can only watch a few regions (iOS: 20 per app); the list never exceeds this. */
  maxRegions: number;
  /** Fetch again after moving this far from where you fetched; null without a position. */
  resyncAfterMeters: number | null;
}

export interface LatLng {
  latitude: number;
  longitude: number;
}

/** Great-circle distance in metres. */
export function distanceMeters(a: LatLng, b: LatLng): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** True when the device has moved far enough from the last fetch to need a new list. */
export function shouldRefreshGeofences(fetchedAt: LatLng | null, current: LatLng, resyncAfterMeters: number | null): boolean {
  if (!fetchedAt) return true;
  if (resyncAfterMeters == null) return false;
  return distanceMeters(fetchedAt, current) >= resyncAfterMeters;
}

/** The regions-on-device side of geofencing, for the location library your app uses. */
export interface TappdGeofenceMonitor {
  /**
   * Watch exactly `regions`, replacing any watched before; an empty list means watch
   * nothing. Watch both entries and exits of every region, whatever its `triggers`: the SDK
   * needs both to know when a new visit starts, and sends only what the geofence records.
   * Use `g.id` as the region ID, and pass crossings to `tappd.geofencing.handleEvent`.
   */
  setRegions(regions: TappdGeofence[]): Promise<void>;
  /** Where the device is now, so the nearest geofences are fetched. Null if unknown. */
  currentPosition?(): Promise<LatLng | null>;
}

/** Key/value storage, AsyncStorage-shaped. */
export interface GeofenceStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export interface TappdGeofencingOptions {
  storage: GeofenceStorage;
  fetch: (position?: LatLng) => Promise<TappdGeofenceList>;
  report: (geofenceId: string, trigger: GeofenceTrigger, position: LatLng | undefined, at: Date) => Promise<void>;
  now?: () => number;
  log?: (...args: any[]) => void;
  /** Fetch the list again after this long even without moving. Default 12 hours. */
  refreshAfterMs?: number;
  /** How often the foreground app checks for dwells reached. Default 1 minute. */
  checkIntervalMs?: number;
}

export const GEOFENCE_STATE_KEY = '_tappd_geofences';
const KEEP_INSIDE_MS = 7 * 24 * 3600 * 1000;

interface InsideEntry {
  since: number;
  dwellReported?: boolean;
}

interface GeofenceState {
  regions: TappdGeofence[];
  fetchedAt: LatLng | null;
  fetchedTime: number | null;
  resyncAfterMeters: number | null;
  inside: Record<string, InsideEntry>;
}

function emptyState(): GeofenceState {
  return { regions: [], fetchedAt: null, fetchedTime: null, resyncAfterMeters: null, inside: {} };
}

function validPosition(p?: LatLng | null): p is LatLng {
  return Boolean(
    p && Number.isFinite(p.latitude) && Number.isFinite(p.longitude) && Math.abs(p.latitude) <= 90 && Math.abs(p.longitude) <= 180,
  );
}

/**
 * Geofencing for this app, reached as `tappd.geofencing`. Give it a monitor for your
 * location library and it keeps the nearest geofences watched (a phone can watch only
 * about 20), fetches again after the device moves far enough or every 12 hours, and
 * works out dwell itself, so the monitor only reports entries and exits. A dwell is sent
 * when its time is up while the app runs, otherwise at the exit or the next time the SDK
 * runs, with the time it was reached.
 */
export class TappdGeofencing {
  private readonly opts: Required<Omit<TappdGeofencingOptions, 'log'>> & { log: (...args: any[]) => void };
  private monitor: TappdGeofenceMonitor | null = null;
  private state: GeofenceState = emptyState();
  private chain: Promise<void> = Promise.resolve();
  private ticker: ReturnType<typeof setInterval> | null = null;
  private dwellTimer: ReturnType<typeof setTimeout> | null = null;
  private foreground = true;

  constructor(options: TappdGeofencingOptions) {
    this.opts = {
      now: () => Date.now(),
      log: () => {},
      refreshAfterMs: 12 * 3600 * 1000,
      checkIntervalMs: 60 * 1000,
      ...options,
    } as any;
  }

  /** True after start() and before stop(). */
  get isStarted(): boolean {
    return this.monitor != null;
  }

  /** The regions being watched. */
  get regions(): TappdGeofence[] {
    return this.state.regions.slice();
  }

  /** IDs of geofences the device is inside, as far as the SDK knows. */
  get insideIds(): string[] {
    return Object.keys(this.state.inside);
  }

  /**
   * Starts geofencing: fetches the nearest geofences and passes them to `monitor`. Ask for
   * location permission ("Always", for crossings while the app is closed) first. Call it
   * on every app start.
   */
  async start(monitor: TappdGeofenceMonitor, position?: LatLng): Promise<void> {
    this.monitor = monitor;
    await this.serial(async () => {
      await this.load();
      await this.sendDueDwells();
    });
    let where = position;
    if (!validPosition(where) && monitor.currentPosition) {
      try {
        where = (await monitor.currentPosition()) || undefined;
      } catch (e) {
        this.opts.log('[Tappd SDK] Geofencing: no current position', e);
      }
    }
    await this.refresh(where);
    this.startTimers();
  }

  /** Stops watching all regions and forgets the geofencing state. */
  async stop(): Promise<void> {
    const monitor = this.monitor;
    this.monitor = null;
    this.stopTimers();
    await this.serial(async () => {
      this.state = emptyState();
      await this.opts.storage.removeItem(GEOFENCE_STATE_KEY);
    });
    if (monitor) {
      try {
        await monitor.setRegions([]);
      } catch (e) {
        this.opts.log('[Tappd SDK] Geofencing: could not clear regions', e);
      }
    }
  }

  /** Fetches the geofences again and updates the watched regions. Keeps them if the fetch fails. */
  async refresh(position?: LatLng): Promise<void> {
    const where = validPosition(position) ? position : undefined;
    let list: TappdGeofenceList;
    try {
      list = await this.opts.fetch(where);
    } catch (e) {
      this.opts.log('[Tappd SDK] Geofencing: fetch failed', e);
      return;
    }
    await this.serial(async () => {
      await this.load();
      const max = list.maxRegions || 20;
      this.state.regions = (list.geofences || []).slice(0, max);
      this.state.fetchedAt = where || null;
      this.state.fetchedTime = this.opts.now();
      this.state.resyncAfterMeters = list.resyncAfterMeters ?? null;
      // No exit will come from geofences that are no longer watched.
      const ids = this.state.regions.map((g) => g.id);
      Object.keys(this.state.inside).forEach((id) => {
        if (ids.indexOf(id) === -1) delete this.state.inside[id];
      });
      await this.save();
    });
    if (this.monitor) {
      try {
        await this.monitor.setRegions(this.regions);
      } catch (e) {
        this.opts.log('[Tappd SDK] Geofencing: could not set regions', e);
      }
    }
    this.scheduleDwellTimer();
    this.opts.log('[Tappd SDK] Geofencing: watching', this.state.regions.length, 'geofences');
  }

  /**
   * Tell the SDK where the device is, for example on significant location changes. Fetches
   * again once it has moved far enough from where the list was fetched, or the list is old.
   */
  async updatePosition(position: LatLng): Promise<void> {
    if (!validPosition(position)) return;
    await this.serial(() => this.load());
    if (this.needsRefresh(position)) await this.refresh(position);
    await this.checkDwell();
  }

  /**
   * Reports a crossing your monitor detected, by region ID (the geofence `id`). Entries
   * start dwell timing and exits end it; only the crossings the geofence records are sent.
   */
  async handleEvent(geofenceId: string, trigger: GeofenceTrigger, position?: LatLng, at?: Date): Promise<void> {
    const when = at ? at.getTime() : this.opts.now();
    await this.serial(async () => {
      await this.load();
      const g = this.region(geofenceId);
      const sends: Array<[GeofenceTrigger, number]> = [];
      if (trigger === 'enter') {
        const already = this.state.inside[geofenceId];
        // A repeated entry (some phones report one on registration) keeps the original time.
        if (!already) {
          this.state.inside[geofenceId] = { since: when };
          if (!g || g.triggers.enter) sends.push(['enter', when]);
        }
      } else if (trigger === 'exit') {
        const inside = this.state.inside[geofenceId];
        delete this.state.inside[geofenceId];
        if (g && g.triggers.dwell && inside && !inside.dwellReported) {
          const reached = inside.since + (g.dwellSeconds || 300) * 1000;
          if (reached <= when) sends.push(['dwell', reached]);
        }
        // Only leaving counts: phones also report "outside" for every region when watching starts.
        if (inside && (!g || g.triggers.exit)) sends.push(['exit', when]);
      } else if (trigger === 'dwell') {
        // From libraries that detect dwell themselves (Android).
        const inside = this.state.inside[geofenceId] || (this.state.inside[geofenceId] = { since: when });
        if (!inside.dwellReported && (!g || g.triggers.dwell)) {
          inside.dwellReported = true;
          sends.push(['dwell', when]);
        }
      }
      await this.save();
      for (const [t, time] of sends) await this.send(geofenceId, t, position, time);
      await this.sendDueDwells();
    });
    this.scheduleDwellTimer();
  }

  /** Sends dwells whose time is up. Runs on start, on crossings and while the app is open. */
  checkDwell(): Promise<void> {
    return this.serial(async () => {
      await this.load();
      await this.sendDueDwells();
    });
  }

  /** The app came to the foreground: catch up on dwells and fetch again if the list is old. */
  onForeground(): void {
    this.foreground = true;
    if (!this.isStarted) return;
    this.startTimers();
    (async () => {
      await this.checkDwell();
      if (this.needsRefresh(null)) {
        let where: LatLng | null | undefined;
        try {
          where = this.monitor?.currentPosition ? await this.monitor.currentPosition() : null;
        } catch {
          where = null;
        }
        await this.refresh(where || this.state.fetchedAt || undefined);
      }
    })().catch((e) => this.opts.log('[Tappd SDK] Geofencing error', e));
  }

  /** The app went to the background: stop the timers. Crossings still reach the monitor. */
  onBackground(): void {
    this.foreground = false;
    this.stopTimers();
  }

  /** Stops the timers. Watched regions stay registered. */
  dispose(): void {
    this.monitor = null;
    this.stopTimers();
  }

  // ---------------------------------------------------------------------------

  private region(id: string): TappdGeofence | undefined {
    for (const g of this.state.regions) if (g.id === id) return g;
    return undefined;
  }

  private needsRefresh(position: LatLng | null): boolean {
    const fetched = this.state.fetchedTime;
    if (fetched == null) return true;
    if (this.opts.now() - fetched >= this.opts.refreshAfterMs) return true;
    if (!position) return false;
    return shouldRefreshGeofences(this.state.fetchedAt, position, this.state.resyncAfterMeters);
  }

  private async sendDueDwells(): Promise<void> {
    const now = this.opts.now();
    const sends: Array<[string, number]> = [];
    Object.keys(this.state.inside).forEach((id) => {
      const inside = this.state.inside[id];
      if (now - inside.since > KEEP_INSIDE_MS) {
        delete this.state.inside[id];
        return;
      }
      const g = this.region(id);
      if (!g || !g.triggers.dwell || inside.dwellReported) return;
      const reached = inside.since + (g.dwellSeconds || 300) * 1000;
      if (reached <= now) {
        inside.dwellReported = true;
        sends.push([id, reached]);
      }
    });
    if (!sends.length) return;
    await this.save();
    for (const [id, at] of sends) await this.send(id, 'dwell', undefined, at);
  }

  private async send(id: string, trigger: GeofenceTrigger, position: LatLng | undefined, at: number): Promise<void> {
    try {
      await this.opts.report(id, trigger, position, new Date(at));
    } catch (e) {
      this.opts.log('[Tappd SDK] Geofencing: report failed', e);
    }
  }

  private startTimers(): void {
    if (!this.foreground || !this.isStarted) return;
    if (!this.ticker) {
      this.ticker = setInterval(() => {
        this.checkDwell().catch(() => {});
      }, this.opts.checkIntervalMs);
    }
    this.scheduleDwellTimer();
  }

  private scheduleDwellTimer(): void {
    if (this.dwellTimer) clearTimeout(this.dwellTimer);
    this.dwellTimer = null;
    if (!this.foreground || !this.isStarted) return;
    let next: number | null = null;
    Object.keys(this.state.inside).forEach((id) => {
      const inside = this.state.inside[id];
      const g = this.region(id);
      if (!g || !g.triggers.dwell || inside.dwellReported) return;
      const due = inside.since + (g.dwellSeconds || 300) * 1000;
      if (next == null || due < next) next = due;
    });
    if (next == null) return;
    const wait = Math.max(0, (next as number) - this.opts.now()) + 50;
    this.dwellTimer = setTimeout(() => {
      this.checkDwell()
        .then(() => this.scheduleDwellTimer())
        .catch(() => {});
    }, wait);
  }

  private stopTimers(): void {
    if (this.ticker) clearInterval(this.ticker);
    if (this.dwellTimer) clearTimeout(this.dwellTimer);
    this.ticker = null;
    this.dwellTimer = null;
  }

  /** Runs tasks one after another, so crossings are handled in order. */
  private serial(task: () => Promise<void>): Promise<void> {
    const next = this.chain.then(task).catch((e) => this.opts.log('[Tappd SDK] Geofencing error', e));
    this.chain = next;
    return next;
  }

  private async load(): Promise<void> {
    try {
      const raw = await this.opts.storage.getItem(GEOFENCE_STATE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      this.state = parsed && typeof parsed === 'object' ? { ...emptyState(), ...parsed } : emptyState();
      if (!Array.isArray(this.state.regions)) this.state.regions = [];
      if (!this.state.inside || typeof this.state.inside !== 'object') this.state.inside = {};
    } catch {
      this.state = emptyState();
    }
  }

  private save(): Promise<void> {
    return this.opts.storage.setItem(GEOFENCE_STATE_KEY, JSON.stringify(this.state));
  }
}

// -----------------------------------------------------------------------------
// expo-location
// -----------------------------------------------------------------------------

/** The parts of `expo-location` the monitor uses. Pass the module: `import * as Location from 'expo-location'`. */
export interface ExpoLocationModule {
  startGeofencingAsync(taskName: string, regions: any[]): Promise<void>;
  stopGeofencingAsync(taskName: string): Promise<void>;
  hasStartedGeofencingAsync(taskName: string): Promise<boolean>;
  getLastKnownPositionAsync?(options?: any): Promise<{ coords: { latitude: number; longitude: number } } | null>;
  getCurrentPositionAsync?(options?: any): Promise<{ coords: { latitude: number; longitude: number } }>;
  GeofencingEventType?: { Enter: number; Exit: number };
}

/** The part of `expo-task-manager` used: `import * as TaskManager from 'expo-task-manager'`. */
export interface ExpoTaskManagerModule {
  defineTask(taskName: string, task: (body: { data?: any; error?: any }) => Promise<any> | any): void;
}

export const EXPO_GEOFENCE_TASK = 'tappd-geofences';
const POSITION_TIMEOUT_MS = 15 * 1000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * A monitor backed by expo-location (Expo and bare React Native with expo-modules). Pair it
 * with `defineExpoGeofenceTask` at the top level of your entry file.
 */
export function createExpoGeofenceMonitor(Location: ExpoLocationModule, taskName: string = EXPO_GEOFENCE_TASK): TappdGeofenceMonitor {
  return {
    async setRegions(regions) {
      if (!regions.length) {
        if (await Location.hasStartedGeofencingAsync(taskName).catch(() => false)) {
          await Location.stopGeofencingAsync(taskName);
        }
        return;
      }
      await Location.startGeofencingAsync(
        taskName,
        regions.map((g) => ({
          identifier: g.id,
          latitude: g.latitude,
          longitude: g.longitude,
          radius: g.radius,
          notifyOnEnter: true,
          notifyOnExit: true,
        })),
      );
    },
    async currentPosition() {
      try {
        const last = Location.getLastKnownPositionAsync ? await Location.getLastKnownPositionAsync({ maxAge: 10 * 60 * 1000 }) : null;
        // A new fix can take minutes indoors: give up after a while and fetch without a position.
        const pos = last || (Location.getCurrentPositionAsync ? await withTimeout(Location.getCurrentPositionAsync({}), POSITION_TIMEOUT_MS) : null);
        return pos ? { latitude: pos.coords.latitude, longitude: pos.coords.longitude } : null;
      } catch {
        return null;
      }
    },
  };
}

type GeofencingHost = { geofencing: Pick<TappdGeofencing, 'handleEvent'> };

/**
 * Defines the background task that passes expo-location crossings to Tappd. Call it at the
 * top level of your entry file (not in a component), so it exists when the OS wakes the app.
 * `getTappd` returns your SDK instance. It may be async, for apps that create the SDK later
 * than at module load: the phone can start the app for a crossing without showing any screen.
 */
export function defineExpoGeofenceTask(
  TaskManager: ExpoTaskManagerModule,
  Location: ExpoLocationModule,
  getTappd: () => GeofencingHost | null | undefined | Promise<GeofencingHost | null | undefined>,
  taskName: string = EXPO_GEOFENCE_TASK,
): void {
  const enter = Location.GeofencingEventType?.Enter ?? 1;
  const exit = Location.GeofencingEventType?.Exit ?? 2;
  TaskManager.defineTask(taskName, async ({ data, error }) => {
    if (error || !data?.region?.identifier) return;
    const trigger: GeofenceTrigger | null = data.eventType === enter ? 'enter' : data.eventType === exit ? 'exit' : null;
    if (!trigger) return;
    const tappd = await getTappd();
    if (!tappd) return;
    await tappd.geofencing.handleEvent(String(data.region.identifier), trigger);
  });
}
