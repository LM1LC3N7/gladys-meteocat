// -----------------------------------------------------------------------------
// MeteocatApp: the weather provider. Answers Gladys from kept copies of the
// observations of the nearest XEMA station and of the municipal forecasts
// (hourly, 8 days), each read at most once per its interval, one call at a
// time and never two within 1.1 s, under a monthly budget per plan (the
// quotas of Meteocat), spread over the month. A 429 pauses its plan only; a
// failed data set waits alone; the key is stopped only when Meteocat refuses
// it on the quotas and on the data. All of it is kept in /data across
// restarts.
//
// Clocks: `monotonic` decides (copy ages, pauses, spacing, holds); the month
// of the quotas follows the server time (Date header + monotonic); `now`
// (wall) only dates /data and drops the past hours and days of a copy.
// -----------------------------------------------------------------------------

import { createHash, randomBytes } from 'node:crypto';
import { logger as sdkLogger } from '@gladysassistant/integration-sdk';
import { MonthlyCount, nextMonthStart } from './budget.js';
import {
  ANSWER_BUDGET,
  CALL_GAP,
  CONFIG_RETRY_MAX,
  CONFIG_RETRY_MIN,
  DAILY_MIN,
  DATE_AGREE,
  DATE_CONFIRM,
  DATE_TOLERANCE,
  HOURLY_MIN,
  HTTP_TIMEOUT,
  MAX_BODY_BYTES,
  MAX_CACHE_ENTRIES,
  MAX_META_BYTES,
  MAX_MUNICIPALITIES,
  MAX_MUNICIPALITY_KM,
  MAX_STATIONS,
  MAX_STATION_KM,
  MAX_SYMBOLS,
  META_MAX_AGE,
  METAS,
  MIN_CALL_TIME,
  NOT_IN_PLAN_HOLD,
  PAUSE_429_BASE,
  PAUSE_MAX_429,
  PAUSE_MAX_ERROR,
  PAUSE_MIN,
  PLANS,
  PLAN_OF,
  QUOTA_EVERY,
  QUOTA_GAP,
  QUOTA_READS_MAX,
  QUOTA_READS_WINDOW,
  REFERENCE_BUDGET,
  RESERVE,
  SAVE_WAIT,
  STALE,
  STATE_CORRUPT_TRIES,
  STATE_READ_TIMEOUT,
  STATE_RETRY,
  STATE_WAIT,
  STOP_WAIT,
  TEST_SPACING,
  WRITE_RESERVE_WINDOW,
} from './constants.js';
import { normalizeConfig } from './config.js';
import { nearest } from './geo.js';
import { NetworkError, get } from './http.js';
import { T, en } from './i18n.js';
import { deniedKind, parseQuotas, requestUrl, retryAfterMs } from './meteocat.js';
import {
  AnswerError,
  parseDaily,
  parseHourly,
  parseMunicipalities,
  parseObserved,
  parseStations,
  parseSymbols,
  toPivot,
} from './pivot.js';
import { Store } from './store.js';

/**
 * An error whose text exists in English and French. `scope`: 'global'
 * (nothing else may leave now: refusal, no time, stopping, /data), 'plan'
 * (nothing else of this plan now: pause, budget, pacing, not in the plan) or
 * 'item' (only this data set of this place failed).
 */
export class TextError extends Error {
  constructor(text, { scope = 'global', plan, failed = false, reason } = {}) {
    super(en(text));
    this.name = 'TextError';
    this.text = text;
    this.scope = scope;
    this.plan = plan;
    // `failed`: no answer, a 5xx or a redirect (the item waits, doubling).
    this.failed = failed;
    this.reason = reason;
  }
}

const HEX64 = /^[0-9a-f]{64}$/;
const MARK = /^[0-9a-f]{2}$/;
const sha = (...parts) => createHash('sha256').update(parts.join('\n')).digest('hex');
const round3 = (v) => Math.round(v * 1000) / 1000;

/**
 * The marks of a refused key kept in /data: two bytes of salted hashes with
 * different labels. A new key matches both by chance once in 65,536 (only
 * after a restart: while running, the full hash in memory decides).
 */
export const refusalMarks = (salt, keyId) => ({
  a: sha(salt, 'refused-a', keyId).slice(0, 2),
  b: sha(salt, 'refused-b', keyId).slice(0, 2),
});

const META_PARSERS = {
  municipalities: (text) => parseMunicipalities(text, MAX_MUNICIPALITIES),
  stations: (text) => parseStations(text, MAX_STATIONS),
  symbols: (text) => parseSymbols(text, MAX_SYMBOLS),
};

export class MeteocatApp {
  constructor({
    gladys,
    logger = sdkLogger,
    now = () => Date.now(),
    monotonic = () => performance.now(),
    timers = globalThis,
    store = new Store(),
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.now = now;
    this.monotonic = monotonic;
    this.timers = timers;
    this.store = store;
    this.closed = false;
    this.gen = 0; // configuration generation
    this.connGen = 0; // connection generation (getConfig retries)
    this.config = normalizeConfig({});
    this.state = null; // null while /data is not read
    this.rawRead = null; // the pending read of /data (one at a time)
    this.stateWaiters = [];
    this.stateTimer = null;
    this.stateBroken = false;
    this.configTimer = null;
    this.configDelay = CONFIG_RETRY_MIN;
    this.cache = new Map(); // place key -> { observed } or { hourly, daily }
    this.meta = {}; // name -> { data, fetchedMono, fetchedWall }
    this.inflight = new Map();
    this.held = new Map(); // item key -> { until, text, step }
    this.holds = {}; // plan -> monotonic end of "not in the plan"
    this.pauses = {}; // plan -> { reason, untilMono, untilWall, step }
    this.server = null; // { ms, mono }: the server time of the last answer
    this.dateCandidate = null; // { ms, mono }: a Date far off, waiting for a second one
    this.corruptReads = 0; // reads of /data in a row that found a bad content
    this.reads = new Map(); // the reads in flight, shared (quotas, a list, a data set)
    this.quotaReads = []; // monotonic times of the quota reads (24 hours)
    this.unlisted = []; // plans the last quota answer did not name
    this.lastQuota = -Infinity; // monotonic time of the last quota read
    this.quotaDue = false; // a 403 or 429 asks for a quota read
    this.forbidden = { quotas: false, data: false }; // since the last 200
    this.lane = Promise.resolve(); // one call at a time
    this.lastSent = -Infinity;
    this.sleepers = new Set();
    this.lastTest = -Infinity;
    this.lastStatus = null;
    this.lastAsOf = null;
    this.saveFailed = false;
    this.saveSeq = 0; // number of the last write asked
    this.written = false; // a write of /data succeeded in this process
    this.writeReserve = null; // { untilMono, calls, seq } while /data cannot be written
    this.stopping = null;
    this.refusedId = null; // full hash of the key refused in THIS process
    this.lastKeyId = null;
  }

  // --- lifecycle ---------------------------------------------------------------

  /** Gladys (re)connected: read the configuration, retried without end. */
  async onConnected() {
    this.cancelConfigRetry();
    const gen = ++this.connGen;
    let config;
    try {
      config = await this.gladys.getConfig();
    } catch (err) {
      if (gen !== this.connGen || this.closed) return;
      const delay = this.configDelay;
      this.configDelay = Math.min(delay * 2, CONFIG_RETRY_MAX);
      this.logger.warn(`getConfig failed (${err?.message}): new try in ${delay / 1000} s`);
      this.lastStatus = null;
      this.setStatus(false, T.configUnread(delay));
      this.configTimer = this.timers.setTimeout(() => {
        this.configTimer = null;
        this.onConnected();
      }, delay);
      return;
    }
    if (gen !== this.connGen || this.closed) return;
    this.configDelay = CONFIG_RETRY_MIN;
    await this.start(config);
  }

  onDisconnected() {
    this.connGen += 1;
    this.cancelConfigRetry();
  }

  cancelConfigRetry() {
    if (this.configTimer) this.timers.clearTimeout(this.configTimer);
    this.configTimer = null;
  }

  /** (Re)start with a configuration. Pauses, refusals, counts and copies stay. */
  async start(config) {
    if (this.closed) return;
    const gen = ++this.gen;
    this.config = normalizeConfig(config);
    this.lastStatus = null;
    const keyId = this.config.value?.keyId ?? null;
    // Another key: the plans of the old one no longer tell anything.
    if (keyId && this.lastKeyId && keyId !== this.lastKeyId) {
      this.holds = {};
      this.held.clear();
      this.forbidden = { quotas: false, data: false };
      this.quotaDue = true;
      this.lastQuota = -Infinity;
    }
    if (keyId) this.lastKeyId = keyId;
    this.loadState();
    await this.waitState(STATE_WAIT);
    if (gen !== this.gen || this.closed) return;
    // A key changed while running is always tried: the refusal of the old one
    // never holds the new one back, whatever the marks of /data say.
    if (this.state?.refused && keyId && !this.isRefused(this.config)) {
      this.state.refused = null;
      this.refusedId = null;
      this.persist();
    }
    this.publishStatus();
  }

  /** Stop: nothing leaves after it; waits for /data at most STOP_WAIT (never hangs). */
  stop() {
    this.stopping ??= this.shutdown();
    return this.stopping;
  }

  async shutdown() {
    this.closed = true;
    this.gen += 1;
    this.connGen += 1;
    this.cancelConfigRetry();
    if (this.stateTimer) this.timers.clearTimeout(this.stateTimer);
    this.stateTimer = null;
    for (const resolve of this.stateWaiters.splice(0)) resolve();
    // A wait for the spacing ends now: nothing leaves after stop().
    for (const wake of [...this.sleepers]) wake();
    let timer;
    await Promise.race([
      this.store.flush(),
      new Promise((resolve) => {
        timer = this.timers.setTimeout(resolve, STOP_WAIT);
      }),
    ]);
    this.timers.clearTimeout(timer);
  }

  // --- clocks ------------------------------------------------------------------

  /** The server time: the Date of the last answer moved on by the monotonic clock. */
  serverNow() {
    return this.server ? this.server.ms + (this.monotonic() - this.server.mono) : this.now();
  }

  /**
   * The Date of an answer. Only a 2xx of Meteocat counts (an error page may
   * come from a proxy); a Date within a day of the time expected is taken; a
   * Date further off only once a second 2xx, 10 minutes later at least,
   * agrees with it (one odd Date never moves the month: review r1, I2).
   */
  noteServerDate(date, status) {
    if (!(status >= 200 && status < 300)) return;
    const ms = Date.parse(date ?? '');
    // 2001-2100 only: an absurd Date is never followed.
    if (!(Number.isFinite(ms) && ms > 978_307_200_000 && ms < 4_102_444_800_000)) return;
    const mono = this.monotonic();
    if (Math.abs(ms - this.serverNow()) <= DATE_TOLERANCE) {
      this.server = { ms, mono };
      this.dateCandidate = null;
      return;
    }
    const c = this.dateCandidate;
    const agrees = c && Math.abs(ms - (c.ms + (mono - c.mono))) <= DATE_AGREE;
    if (agrees && mono - c.mono >= DATE_CONFIRM) {
      this.logger.warn(
        'The time of Meteocat is more than a day off the clock: followed (two answers agree)',
      );
      this.server = { ms, mono };
      this.dateCandidate = null;
      return;
    }
    if (!agrees) this.dateCandidate = { ms, mono };
  }

  // --- /data -------------------------------------------------------------------

  /** Start a read of /data unless one is pending or the state is known. */
  loadState() {
    if (this.state || this.rawRead || this.closed) return;
    const read = this.store.read();
    this.rawRead = read;
    let timer;
    const timeout = new Promise((resolve) => {
      timer = this.timers.setTimeout(() => resolve('timeout'), STATE_READ_TIMEOUT);
    });
    const settle = read.then(
      (raw) => ({ raw }),
      (err) => ({ err }),
    );
    settle.then(() => {
      if (this.rawRead === read) this.rawRead = null;
    });
    Promise.race([settle, timeout]).then((outcome) => {
      this.timers.clearTimeout(timer);
      if (this.closed || this.state) return;
      if (outcome !== 'timeout' && !outcome.err) {
        this.corruptReads = 0;
        this.applyState(outcome.raw);
        this.stateBroken = false;
        for (const resolve of this.stateWaiters.splice(0)) resolve();
        return;
      }
      // A content that is not a state does not mend itself: after a few reads,
      // start again from unknown counts (a reserve, never zero) and write a
      // good file over it.
      this.corruptReads = outcome !== 'timeout' && outcome.err?.corrupt ? this.corruptReads + 1 : 0;
      if (this.corruptReads >= STATE_CORRUPT_TRIES) {
        this.logger.warn(
          `/data/state.json is corrupt (${outcome.err.message}): started again, 2 requests per plan until Meteocat tells the quotas`,
        );
        this.corruptReads = 0;
        this.applyState({});
        this.stateBroken = false;
        for (const resolve of this.stateWaiters.splice(0)) resolve();
        this.lastStatus = null;
        this.publishStatus();
        return;
      }
      this.logger.warn(
        `/data/state.json not read (${outcome === 'timeout' ? 'slow' : outcome.err.message}): again in 10 s`,
      );
      this.stateBroken = true;
      this.setStatus(false, T.stateUnreadable);
      // The waiters learn now that it failed (they never wait for nothing).
      for (const resolve of this.stateWaiters.splice(0)) resolve();
      if (!this.stateTimer) {
        this.stateTimer = this.timers.setTimeout(() => {
          this.stateTimer = null;
          if (this.rawRead) {
            // The previous read still hangs: never two at a time.
            settle.then(() => this.loadState());
          } else {
            this.loadState();
          }
        }, STATE_RETRY);
      }
    });
  }

  /** Resolves when the state is known or after `ms` (bounded, never hangs). */
  waitState(ms) {
    if (this.state || this.closed) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = this.timers.setTimeout(done, ms);
      const waiters = this.stateWaiters;
      function done() {
        const i = waiters.indexOf(done);
        if (i >= 0) waiters.splice(i, 1);
        resolve();
      }
      waiters.push(() => {
        this.timers.clearTimeout(timer);
        done();
      });
    });
  }

  /** `raw`: the object of /data, or null when there is no file yet. */
  applyState(raw) {
    const wall = this.now();
    const mono = this.monotonic();
    // Only a missing file is a new /data: a `{}` or a file without a readable
    // count never resets a count (reserve of 2 calls per plan).
    const fresh = raw === null;
    raw ??= {};
    const saltOk = typeof raw.salt === 'string' && /^[0-9a-f]{32}$/.test(raw.salt);
    const marks = raw.refused;
    const counts = {};
    for (const plan of PLANS) {
      counts[plan] = MonthlyCount.from(fresh ? undefined : (raw.counts?.[plan] ?? false));
    }
    const state = {
      salt: saltOk ? raw.salt : randomBytes(16).toString('hex'),
      refused:
        marks && MARK.test(marks.a ?? '') && MARK.test(marks.b ?? '')
          ? { a: marks.a, b: marks.b }
          : null,
      counts,
    };
    // A pause runs on after a restart, from its wall-clock end; an end
    // further than the longest pause is invalid (clock jump, edited file).
    for (const plan of PLANS) {
      const p = raw.pauses?.[plan];
      const left = p?.untilWall - wall;
      if (Number.isFinite(left) && left > 0 && left <= PAUSE_MAX_429) {
        this.pauses[plan] = {
          reason: 'HTTP 429',
          untilMono: mono + left,
          untilWall: p.untilWall,
          step: Number.isFinite(p.step) ? Math.min(Math.max(0, p.step), PAUSE_MAX_429) : 0,
        };
      }
      const h = raw.holds?.[plan] - wall;
      if (Number.isFinite(h) && h > 0 && h <= NOT_IN_PLAN_HOLD) this.holds[plan] = mono + h;
    }
    const q = wall - raw.lastQuotaWall;
    if (Number.isFinite(q) && q >= 0) this.lastQuota = mono - q;
    // The quota reads of the last 24 hours (a restart never adds some).
    if (Array.isArray(raw.quotaReadsWall)) {
      for (const at of raw.quotaReadsWall.slice(-QUOTA_READS_MAX)) {
        const age = wall - at;
        if (Number.isFinite(age) && age >= 0 && age < QUOTA_READS_WINDOW) {
          this.quotaReads.push(mono - age);
        }
      }
    }
    // The reference lists: dated by the wall clock, never from the future.
    for (const name of METAS) {
      const slot = raw.meta?.[name];
      const age = wall - slot?.fetchedWall;
      if (!Number.isFinite(age) || age < 0 || !validMeta(name, slot.data)) continue;
      this.meta[name] = { data: slot.data, fetchedMono: mono - age, fetchedWall: slot.fetchedWall };
    }
    // The copies: never from the future, never older than their stale limit.
    for (const item of Array.isArray(raw.cache) ? raw.cache.slice(0, MAX_CACHE_ENTRIES) : []) {
      if (typeof item?.key !== 'string' || !HEX64.test(item.key)) continue;
      const entry = {};
      for (const dataset of ['observed', 'hourly', 'daily']) {
        const slot = item[dataset];
        const age = wall - slot?.fetchedWall;
        if (!Number.isFinite(age) || age < 0 || age > STALE[dataset]) continue;
        if (!validCopy(dataset, slot.data)) continue;
        entry[dataset] = {
          data: slot.data,
          fetchedMono: mono - age,
          fetchedWall: slot.fetchedWall,
        };
      }
      if (Object.keys(entry).length > 0) this.cache.set(item.key, entry);
    }
    this.state = state;
    if (!saltOk) this.persist();
  }

  /** Write the state; resolves true when written, false otherwise (logged). */
  async persist() {
    if (!this.state) return false;
    const seq = ++this.saveSeq;
    const wall = this.now();
    const mono = this.monotonic();
    const toWall = (m) => Math.round(wall + (m - mono));
    const holds = {};
    const pauses = {};
    for (const plan of PLANS) {
      if (this.holds[plan] > mono) holds[plan] = toWall(this.holds[plan]);
      const p = this.pauses[plan];
      if (p && p.untilMono > mono) pauses[plan] = { untilWall: p.untilWall, step: p.step };
    }
    const counts = {};
    for (const plan of PLANS) counts[plan] = this.state.counts[plan].toJSON();
    const slot = (s) => (s ? { fetchedWall: s.fetchedWall, data: s.data } : undefined);
    const value = {
      version: 1,
      salt: this.state.salt,
      refused: this.state.refused,
      counts,
      holds,
      pauses,
      lastQuotaWall: Number.isFinite(this.lastQuota) ? toWall(this.lastQuota) : null,
      quotaReadsWall: this.quotaReads.map(toWall),
      meta: Object.fromEntries(Object.entries(this.meta).map(([k, s]) => [k, slot(s)])),
      cache: [...this.cache.entries()].map(([key, entry]) => ({
        key,
        observed: slot(entry.observed),
        hourly: slot(entry.hourly),
        daily: slot(entry.daily),
      })),
    };
    try {
      await this.store.save(value);
      this.saveFailed = false;
      this.written = true;
      // Written after the last call of the reserve: every call is counted on disk.
      if (this.writeReserve && seq >= this.writeReserve.seq) this.writeReserve = null;
      return true;
    } catch (err) {
      if (!this.saveFailed) this.logger.warn(`/data/state.json not written: ${err?.code ?? err}`);
      this.saveFailed = true;
      return false;
    }
  }

  /** Persist, waiting at most `ms` (a slow /data never holds a request). */
  persistWithin(ms) {
    let timer;
    return Promise.race([
      this.persist(),
      new Promise((resolve) => {
        timer = this.timers.setTimeout(() => resolve(false), ms);
      }),
    ]).finally(() => this.timers.clearTimeout(timer));
  }

  // --- status ------------------------------------------------------------------

  setStatus(connected, message) {
    const key = JSON.stringify([connected, message]);
    if (key === this.lastStatus || this.closed) return;
    this.lastStatus = key;
    Promise.resolve()
      .then(() => this.gladys.setConnectionStatus(connected, message))
      .catch((err) => this.logger.warn(`setConnectionStatus failed: ${err?.message}`));
  }

  publishStatus() {
    const cfg = this.config;
    if (!cfg.value) {
      this.setStatus(false, cfg.configured ? T.invalid(cfg.errors) : T.notConfigured);
      return;
    }
    if (!this.state) {
      if (this.stateBroken) this.setStatus(false, T.stateUnreadable);
      return;
    }
    if (this.isRefused(cfg)) {
      this.setStatus(false, T.refused);
      return;
    }
    // The observations decide "connected": a plan stopped there is shown.
    const gate = this.planGate('xema', cfg) ?? this.writeBlock();
    if (gate) {
      this.setStatus(false, gate);
      return;
    }
    if (this.lastAsOf === null) {
      this.setStatus(true, T.ready);
      return;
    }
    this.setStatus(true, T.ok({ asOf: this.lastAsOf, notes: this.statusNotes(cfg) }));
  }

  /**
   * What stops the forecasts and the lists now (review r1, M1): a plan held,
   * paused, out of budget or on its reserve; a forecast waiting after an
   * error; a plan the quotas do not name (I4).
   */
  statusNotes(cfg) {
    const notes = [];
    for (const plan of ['prediccio', 'referencia']) {
      const gate = this.planGate(plan, cfg);
      if (gate) notes.push(gate);
    }
    const mono = this.monotonic();
    for (const [key, held] of this.held) {
      if (held.until > mono && /:(hourly|daily)$/.test(key)) {
        if (!notes.some((n) => n.en === held.text.en)) notes.push(held.text);
      }
    }
    if (this.unlisted.length > 0) notes.push(T.unlisted(this.unlisted));
    return notes;
  }

  // --- gates ---------------------------------------------------------------------

  /** Is the configured key the refused one? Exact while running, two marks after a restart. */
  isRefused(cfg) {
    if (!this.state?.refused) return false;
    if (this.refusedId !== null) return this.refusedId === cfg.value.keyId;
    const marks = refusalMarks(this.state.salt, cfg.value.keyId);
    return marks.a === this.state.refused.a && marks.b === this.state.refused.b;
  }

  budgetOf(plan, cfg) {
    return plan === 'referencia' ? REFERENCE_BUDGET : cfg.value.budgets[plan];
  }

  /**
   * Why no request of `plan` may leave now (a text), or null: not in the
   * plan, paused after a 429, monthly budget reached. `paced`: also the
   * quota spread over the month (the data sets; the reference lists are
   * read once a month and are not paced).
   */
  planGate(plan, cfg, { paced = false } = {}) {
    const mono = this.monotonic();
    if (this.holds[plan] > mono) return T.notInPlan(plan);
    const pause = this.pauses[plan];
    if (pause && pause.untilMono > mono) return T.paused429(plan, pause.untilMono - mono);
    const count = this.state.counts[plan];
    const server = this.serverNow();
    const budget = this.budgetOf(plan, cfg);
    if (!count.allows(server, budget)) {
      return count.suspect && count.left(server, Infinity) === 0
        ? T.reserve(plan)
        : T.budget(plan, nextMonthStart(server) - server);
    }
    if (paced) {
      const wait = count.paceWait(server, budget);
      if (wait > 0) return T.paced(plan, wait);
    }
    return null;
  }

  /**
   * The count of a call could not be written (save() failed or took more than
   * SAVE_WAIT): may it leave anyway? Never before a write succeeded in this
   * process (a restart on a /data that cannot be written sends nothing, so
   * restarts never add calls); after that, a reserve of RESERVE calls per 25
   * hours, lifted once a write covering them succeeds. Returns the refusal
   * text, or null (the call is taken from the reserve).
   */
  useWriteReserve() {
    if (!this.written) return T.notWritable;
    const mono = this.monotonic();
    let reserve = this.writeReserve;
    if (!reserve || mono >= reserve.untilMono) {
      reserve = { untilMono: mono + WRITE_RESERVE_WINDOW, calls: 0, seq: 0 };
      this.writeReserve = reserve;
      this.logger.warn(`/data/state.json not written: only ${RESERVE} calls in 25 hours`);
    }
    if (reserve.calls >= RESERVE) return T.reserveUsed(reserve.untilMono - mono);
    reserve.calls += 1;
    reserve.seq = this.saveSeq;
    return null;
  }

  /** The status while /data cannot be written (null when it can, or calls are left). */
  writeBlock() {
    if (!this.saveFailed) return null;
    if (!this.written) return T.notWritable;
    const r = this.writeReserve;
    const left = r ? r.untilMono - this.monotonic() : 0;
    return r && left > 0 && r.calls >= RESERVE ? T.reserveUsed(left) : null;
  }

  /** Pause a plan after a 429: Retry-After, else 15 min doubled, within 60 s - 6 h. */
  pausePlan(plan, asked) {
    const prev = this.pauses[plan]?.step ?? 0;
    const step = prev ? Math.min(prev * 2, PAUSE_MAX_429) : PAUSE_429_BASE;
    const duration = Math.min(Math.max(asked ?? step, PAUSE_MIN), PAUSE_MAX_429);
    this.pauses[plan] = {
      reason: 'HTTP 429',
      untilMono: this.monotonic() + duration,
      untilWall: this.now() + duration,
      step,
    };
    this.persist();
    return duration;
  }

  /** Hold one item (a data set of a place, a list) for `ms`, or doubled after a failure. */
  holdItem(key, text, { ms, failed = false, reason }) {
    const prev = this.held.get(key);
    let wait = ms;
    let step = 0;
    if (failed) {
      step = prev?.step ? Math.min(prev.step * 2, PAUSE_MAX_ERROR) : PAUSE_MIN;
      wait = step;
      // The text tells the real wait.
      if (reason !== undefined) text = T.failed(reason, wait);
    }
    this.held.delete(key);
    this.held.set(key, { until: this.monotonic() + wait, text, step });
    // Bounded: the oldest hold goes first.
    while (this.held.size > MAX_CACHE_ENTRIES * 4 + METAS.length) {
      this.held.delete(this.held.keys().next().value);
    }
    return wait;
  }

  // --- one call at a time ------------------------------------------------------------

  /** A wait that stop() cuts short. Resolves true when it ran its course. */
  sleep(ms) {
    return new Promise((resolve) => {
      const wake = () => {
        this.timers.clearTimeout(timer);
        this.sleepers.delete(wake);
        resolve(false);
      };
      const timer = this.timers.setTimeout(() => {
        this.sleepers.delete(wake);
        resolve(true);
      }, ms);
      this.sleepers.add(wake);
    });
  }

  /**
   * Run `fn` when the previous call ended and CALL_GAP passed since it left;
   * gives up (nothing sent) when that would leave less than MIN_CALL_TIME
   * before `deadline`. A caller that gives up still keeps its place until the
   * call before it ended: two calls never overlap.
   */
  async inLane(deadline, fn) {
    const previous = this.lane;
    let release;
    this.lane = new Promise((resolve) => {
      release = resolve;
    });
    try {
      let timer;
      const ended = await Promise.race([
        previous.then(() => true),
        new Promise((resolve) => {
          timer = this.timers.setTimeout(
            () => resolve(false),
            Math.max(0, deadline - this.monotonic() - MIN_CALL_TIME),
          );
        }),
      ]);
      this.timers.clearTimeout(timer);
      if (this.closed) throw new TextError(T.stopped);
      if (!ended) throw new TextError(T.noTime);
      const gap = this.lastSent + CALL_GAP - this.monotonic();
      if (gap > 0) {
        if (deadline - this.monotonic() - gap < MIN_CALL_TIME) throw new TextError(T.noTime);
        await this.sleep(gap);
      }
      if (this.closed) throw new TextError(T.stopped);
      if (deadline - this.monotonic() < MIN_CALL_TIME) throw new TextError(T.noTime);
      return await fn();
    } finally {
      previous.then(release);
    }
  }

  /**
   * One request. `name` is a data set, a list, or 'quotas'. A counted request
   * (every plan but the quotas) is on disk before it leaves. Resolves the
   * answer of a 200; throws a TextError otherwise.
   */
  async call(name, url, cfg, gen, { deadline, test = false, retried = false }) {
    const plan = name === 'quotas' ? 'quotas' : PLAN_OF[name];
    const counted = plan !== 'quotas';
    const res = await this.inLane(deadline, async () => {
      if (!test && !retried && this.isRefused(cfg)) throw new TextError(T.refused);
      let count;
      if (counted) {
        const gate = this.planGate(plan, cfg, { paced: !METAS.includes(name) });
        if (gate) throw new TextError(gate, { scope: 'plan', plan });
        count = this.state.counts[plan];
        count.add(this.serverNow());
        // The count is on disk before the first byte leaves (or the reserve).
        const written = await this.persistWithin(SAVE_WAIT);
        const unsent = (text) => {
          count.remove();
          return new TextError(text);
        };
        if (this.closed) throw unsent(T.stopped);
        // The write may have taken most of the time left: nothing leaves then.
        if (deadline - this.monotonic() < MIN_CALL_TIME) throw unsent(T.noTime);
        if (!written) {
          const refusal = this.useWriteReserve();
          if (refusal) {
            if (gen === this.gen) this.setStatus(false, refusal);
            throw unsent(refusal);
          }
        }
      } else {
        this.lastQuota = this.monotonic();
        this.quotaDue = false;
        this.quotaReads.push(this.lastQuota);
        this.persist();
      }
      // The spacing counts from the instant the request leaves.
      this.lastSent = this.monotonic();
      try {
        return await get(url, {
          apiKey: cfg.value.apiKey,
          limit: METAS.includes(name) ? MAX_META_BYTES : MAX_BODY_BYTES,
          timeout: Math.min(HTTP_TIMEOUT, Math.max(1, deadline - this.monotonic())),
        });
      } catch (err) {
        if (!(err instanceof NetworkError)) {
          // Thrown before fetch: nothing left, the call is taken back (I1).
          this.logger.warn(`Request not sent: ${err?.message ?? err}`);
          if (count) {
            count.remove();
            this.persist();
          }
          throw new TextError(T.notSent, { scope: 'item' });
        }
        const reason = err.message;
        throw new TextError(T.failed(reason, PAUSE_MIN), { scope: 'item', failed: true, reason });
      }
    });
    this.noteServerDate(res.date, res.status);
    if (res.status === 200) {
      this.forbidden = { quotas: false, data: false };
      if (counted && this.pauses[plan]) {
        delete this.pauses[plan];
        this.persist();
      }
      // A success with this very key (or from the test) lifts its refusal.
      if (this.state.refused !== null && (test || this.isRefused(cfg))) {
        this.state.refused = null;
        this.refusedId = null;
        this.persist();
      }
      return res;
    }
    const denied = deniedKind(res.status, res.text);
    if (denied === 'forbidden') {
      if (name === 'quotas') {
        if (!retried) return this.call(name, url, cfg, gen, { deadline, test, retried: true });
        this.forbidden.quotas = true;
        this.logger.warn(`Meteocat: HTTP ${res.status} "Forbidden" on the quotas (twice)`);
      } else {
        this.forbidden.data = true;
      }
      // Refused only when the quotas (twice in a row) AND the data say so,
      // with no success between: a plan the key lacks is not a refusal.
      if (this.forbidden.quotas && this.forbidden.data) {
        this.state.refused = refusalMarks(this.state.salt, cfg.value.keyId);
        this.refusedId = cfg.value.keyId;
        this.persist();
        this.logger.warn('Meteocat refused the API key (quotas and data)');
        if (gen === this.gen) this.publishStatus();
        throw new TextError(T.refused);
      }
      if (name === 'quotas') {
        throw new TextError(T.testForbidden, { scope: 'item', plan: 'quotas' });
      }
      this.holds[plan] = this.monotonic() + NOT_IN_PLAN_HOLD;
      this.quotaDue = true;
      this.persist();
      this.logger.info(`Meteocat: plan ${plan} not allowed for this key (HTTP ${res.status})`);
      if (gen === this.gen) this.publishStatus();
      throw new TextError(T.notInPlan(plan), { scope: 'plan', plan });
    }
    if (res.status === 429) {
      this.quotaDue = true;
      if (name === 'quotas') {
        throw new TextError(T.failed('HTTP 429', QUOTA_GAP), { scope: 'item' });
      }
      const ms = this.pausePlan(plan, retryAfterMs(res.retryAfter, res.date));
      if (gen === this.gen) this.publishStatus();
      throw new TextError(T.paused429(plan, ms), { scope: 'plan', plan });
    }
    const reason = `HTTP ${res.status}`;
    if (denied === 'missing' || (res.status >= 400 && res.status < 500) || res.status === 204) {
      // No data here (204, 400, 404, a resource that does not exist): this
      // item waits one interval, nothing else.
      throw new TextError(T.notServed(reason), { scope: 'item' });
    }
    // 5xx (Meteocat also answers 500 when the data is not available yet),
    // 3xx: this item waits, doubling from 60 s; nothing else is paused.
    throw new TextError(T.failed(reason, PAUSE_MIN), { scope: 'item', failed: true, reason });
  }

  // --- the reference lists and the quotas ---------------------------------------------

  /** Read the quotas when due (never within QUOTA_GAP); a failure never stops the data. */
  async refreshQuotas(cfg, gen, deadline, { test = false } = {}) {
    const since = this.monotonic() - this.lastQuota;
    if (!test && !(since >= QUOTA_EVERY || (this.quotaDue && since >= QUOTA_GAP))) return null;
    // Counted in no plan (assumed): capped per 24 hours all the same (M2).
    const mono = this.monotonic();
    this.quotaReads = this.quotaReads.filter((at) => mono - at < QUOTA_READS_WINDOW);
    if (this.quotaReads.length >= QUOTA_READS_MAX) {
      if (!test) return null;
      const wait = this.quotaReads[0] + QUOTA_READS_WINDOW - mono;
      throw new TextError(T.quotaCap(wait), { scope: 'item' });
    }
    // Two weather requests at once read the quotas once (M4).
    return this.share('quotas', async () => {
      const res = await this.call('quotas', requestUrl('quotas'), cfg, gen, { deadline, test });
      const { plans } = parseQuotas(res.text);
      const server = this.serverNow();
      // The plan names are matched by their prefix, unverified without a real
      // key: a plan missing from the list is no proof that the key lacks it.
      // Only its own budget applies; a 403 "Forbidden" on its data decides (I4).
      this.unlisted = PLANS.filter((plan) => plan !== 'referencia' && !plans[plan]);
      for (const plan of PLANS) {
        if (plans[plan]) this.state.counts[plan].told(server, plans[plan]);
      }
      if (this.unlisted.length > 0) {
        this.logger.info(`Meteocat quotas: no known plan name for ${this.unlisted.join(', ')}`);
      }
      this.persist();
      if (gen === this.gen) this.publishStatus();
      return plans;
    });
  }

  /** Run `fn` once for `key`: a caller arriving while it runs shares its outcome. */
  share(key, fn) {
    let pending = this.reads.get(key);
    if (!pending) {
      pending = fn();
      this.reads.set(key, pending);
      pending
        .finally(() => {
          if (this.reads.get(key) === pending) this.reads.delete(key);
        })
        .catch(() => {});
    }
    return pending;
  }

  /** A reference list, read when missing or older than 30 days; an older copy serves meanwhile. */
  async ensureMeta(name, cfg, gen, deadline) {
    const slot = this.meta[name];
    if (slot && this.monotonic() - slot.fetchedMono < META_MAX_AGE) return slot.data;
    const key = `meta:${name}`;
    const held = this.held.get(key);
    if (held && this.monotonic() < held.until) {
      if (slot) return slot.data;
      throw new TextError(held.text, { scope: 'item' });
    }
    return this.share(key, () => this.readMeta(name, slot, cfg, gen, deadline));
  }

  async readMeta(name, slot, cfg, gen, deadline) {
    const key = `meta:${name}`;
    try {
      const url = requestUrl(name, { serverMs: this.serverNow() });
      const res = await this.call(name, url, cfg, gen, { deadline });
      const data = META_PARSERS[name](res.text);
      this.meta[name] = { data, fetchedMono: this.monotonic(), fetchedWall: this.now() };
      this.held.delete(key);
      this.persist();
      return data;
    } catch (err) {
      let text;
      if (err instanceof AnswerError) {
        text = T.unreadable(err.message);
        this.holdItem(key, text, { failed: true });
      } else if (err instanceof TextError) {
        if (err.scope === 'item') {
          this.holdItem(key, err.text, { ms: QUOTA_GAP, failed: err.failed, reason: err.reason });
        }
      } else {
        throw err;
      }
      // An older list serves meanwhile, whatever stopped the new one.
      if (slot) return slot.data;
      throw text ? new TextError(text, { scope: 'item' }) : err;
    }
  }

  // --- the weather -------------------------------------------------------------

  async ensureReady() {
    const cfg = this.config;
    if (!cfg.value) throw new TextError(cfg.configured ? T.invalid(cfg.errors) : T.notConfigured);
    if (!this.state) {
      this.loadState();
      await this.waitState(STATE_WAIT);
      if (!this.state) throw new TextError(T.stateUnreadable);
    }
    return cfg;
  }

  /** How often a data set is read. */
  interval(dataset, cfg) {
    if (dataset === 'hourly') return Math.max(cfg.value.refreshMs, HOURLY_MIN);
    if (dataset === 'daily') return Math.max(cfg.value.refreshMs, DAILY_MIN);
    return cfg.value.refreshMs;
  }

  /** The cache key of a station or a municipality (salted: no place in /data). */
  placeKey(kind, code) {
    return sha(this.state.salt, kind, code);
  }

  /**
   * The station and the municipality of a point: the configured codes, else
   * the nearest (reference lists). Throws a TextError when there is none.
   */
  async locate(point, cfg, gen, deadline) {
    const p = { lat: point.latitude, lon: point.longitude };
    let municipality = cfg.value.municipality;
    if (!municipality) {
      const list = await this.ensureMeta('municipalities', cfg, gen, deadline);
      municipality = nearest(list, p, MAX_MUNICIPALITY_KM)?.code;
      if (!municipality) throw new TextError(T.outside, { scope: 'item' });
    }
    let stations = null;
    try {
      stations = await this.ensureMeta('stations', cfg, gen, deadline);
    } catch (err) {
      // A configured station works without the list (no altitude: no pressure).
      if (!cfg.value.station || (err instanceof TextError && err.scope === 'global')) throw err;
    }
    let station;
    if (cfg.value.station) {
      station = stations?.find((s) => s.code === cfg.value.station) ?? {
        code: cfg.value.station,
      };
    } else {
      station = nearest(stations, p, MAX_STATION_KM);
      if (!station) throw new TextError(T.noStation, { scope: 'item' });
    }
    return { municipality, station };
  }

  /** The data sets due at a place (not held, older than their interval). */
  due(place, cfg) {
    const mono = this.monotonic();
    const wanted = ['observed', ...(cfg.value.hourly ? ['hourly'] : []), 'daily'];
    return wanted.filter((dataset) => {
      const key = this.slotKey(place, dataset);
      const held = this.held.get(`${key}:${dataset}`);
      if (held && mono < held.until) return false;
      const slot = this.cache.get(key)?.[dataset];
      return !slot || mono - slot.fetchedMono >= this.interval(dataset, cfg);
    });
  }

  slotKey(place, dataset) {
    return dataset === 'observed'
      ? this.placeKey('station', place.station.code)
      : this.placeKey('municipality', place.municipality);
  }

  /** onWeatherGet: answered from the copies, after the calls that are due (under 15 s). */
  async getWeather({ latitude, longitude, units } = {}) {
    const started = this.monotonic();
    const cfg = await this.ensureReady();
    if (
      typeof latitude !== 'number' ||
      typeof longitude !== 'number' ||
      !(Math.abs(latitude) <= 90) ||
      !(Math.abs(longitude) <= 180)
    ) {
      throw new TextError(T.badLocation);
    }
    const deadline = started + ANSWER_BUDGET;
    const point = { latitude: round3(latitude), longitude: round3(longitude) };
    const pointKey = sha(this.state.salt, point.latitude, point.longitude);
    let pending = this.inflight.get(pointKey);
    if (!pending) {
      pending = this.refresh(point, cfg, deadline);
      this.inflight.set(pointKey, pending);
      pending.finally(() => this.inflight.delete(pointKey)).catch(() => {});
    }
    const { place, failure } = await pending;
    return this.answer(place, cfg, units, failure);
  }

  /**
   * The quotas when due, the place, then its due data sets (observations
   * first). Resolves `{ place, failure }`: the error of the observations (or
   * of a global stop), or undefined; a failed forecast only keeps its copy.
   */
  async refresh(point, cfg, deadline) {
    const gen = this.gen;
    let failure;
    try {
      await this.refreshQuotas(cfg, gen, deadline);
    } catch (err) {
      // Quotas not read: the own budgets still hold; a global stop (refusal,
      // no time) stops the calls below too, the copies are still served.
      if (err instanceof TextError && err.scope === 'global') failure = err;
      else if (!(err instanceof TextError)) this.logger.warn(`Quotas not read: ${err?.message}`);
    }
    let place;
    try {
      place = await this.locate(point, cfg, gen, deadline);
    } catch (err) {
      if (!(err instanceof TextError)) throw err;
      return { place: null, failure: failure ?? err };
    }
    if (failure) return { place, failure };
    // The sky symbols (conditions): a failure leaves the conditions unknown.
    try {
      await this.ensureMeta('symbols', cfg, gen, deadline);
    } catch (err) {
      if (!(err instanceof TextError)) throw err;
      if (err.scope === 'global') return { place, failure: err };
    }
    const stoppedPlans = new Set();
    for (const dataset of this.due(place, cfg)) {
      const plan = PLAN_OF[dataset];
      if (stoppedPlans.has(plan)) continue;
      try {
        await this.fetchDataset(place, dataset, cfg, gen, deadline);
      } catch (err) {
        if (!(err instanceof TextError)) throw err;
        if (dataset === 'observed' || err.scope === 'global') failure ??= err;
        if (err.scope === 'global') break;
        if (err.scope === 'plan') stoppedPlans.add(plan);
      }
    }
    // A forecast stopped by its budget or a hold shows in the status (M1).
    if (gen === this.gen) this.publishStatus();
    return { place, failure };
  }

  /** Read a data set of a place; two weather requests at once read it once (M4). */
  fetchDataset(place, dataset, cfg, gen, deadline) {
    const holdKey = `${this.slotKey(place, dataset)}:${dataset}`;
    return this.share(holdKey, () => this.readDataset(place, dataset, cfg, gen, deadline));
  }

  async readDataset(place, dataset, cfg, gen, deadline) {
    const key = this.slotKey(place, dataset);
    const holdKey = `${key}:${dataset}`;
    const url = requestUrl(dataset, {
      station: place.station.code,
      municipality: place.municipality,
      serverMs: this.serverNow(),
    });
    let res;
    try {
      res = await this.call(dataset, url, cfg, gen, { deadline });
    } catch (err) {
      if (err instanceof TextError && err.scope === 'item') {
        this.holdItem(holdKey, err.text, {
          ms: this.interval(dataset, cfg),
          failed: err.failed,
          reason: err.reason,
        });
        throw new TextError(this.held.get(holdKey).text, { scope: 'item' });
      }
      throw err;
    }
    let data;
    try {
      data =
        dataset === 'observed'
          ? parseObserved(res.text, {
              nowMs: this.serverNow(),
              altitude: place.station.altitude,
            })
          : dataset === 'hourly'
            ? parseHourly(res.text)
            : parseDaily(res.text);
    } catch (err) {
      if (!(err instanceof AnswerError)) throw err;
      // An unreadable answer: this data set of this place waits (doubling).
      const text = T.unreadable(err.message);
      this.holdItem(holdKey, text, { failed: true });
      throw new TextError(text, { scope: 'item' });
    }
    this.held.delete(holdKey);
    const entry = this.cache.get(key) ?? {};
    entry[dataset] = { data, fetchedMono: this.monotonic(), fetchedWall: this.now() };
    this.cache.delete(key);
    this.cache.set(key, entry);
    while (this.cache.size > MAX_CACHE_ENTRIES) {
      this.cache.delete(this.cache.keys().next().value);
    }
    this.persist();
    if (dataset === 'observed') this.lastAsOf = data.asOf.slice(11, 16);
    if (gen === this.gen) this.publishStatus();
    return entry[dataset];
  }

  /** A copy still young enough to be served, or null. */
  fresh(slot, dataset) {
    return slot && this.monotonic() - slot.fetchedMono <= STALE[dataset] ? slot : null;
  }

  answer(place, cfg, units, failure) {
    if (!place) throw failure ?? new TextError(T.unreadable('no place'));
    const observedSlot = this.fresh(
      this.cache.get(this.slotKey(place, 'observed'))?.observed,
      'observed',
    );
    // The observation itself must be under 2 hours old (server time): a
    // station that stopped sending is never shown as the weather now.
    const age = observedSlot ? this.serverNow() - Date.parse(observedSlot.data.asOf) : Infinity;
    if (!observedSlot || !(age <= STALE.observed)) {
      const held = this.held.get(`${this.slotKey(place, 'observed')}:observed`);
      throw failure ?? new TextError(held?.text ?? T.noObservation);
    }
    const forecasts = this.cache.get(this.slotKey(place, 'daily'));
    return toPivot(
      {
        observed: observedSlot.data,
        hourly: cfg.value.hourly ? (this.fresh(forecasts?.hourly, 'hourly')?.data ?? null) : null,
        daily: this.fresh(forecasts?.daily, 'daily')?.data ?? null,
        symbols: this.meta.symbols?.data ?? null,
      },
      { units: units === 'us' ? 'us' : 'metric', nowMs: this.now() },
    );
  }

  // --- the test button -----------------------------------------------------------

  /** One read of the quotas (not counted in any plan); a success lifts a refusal. */
  async testConnection() {
    let cfg;
    try {
      cfg = await this.ensureReady();
    } catch (err) {
      return err.text ?? { en: err.message, fr: err.message };
    }
    const since = this.monotonic() - this.lastTest;
    if (since < TEST_SPACING) return T.testWait(TEST_SPACING - since);
    this.lastTest = this.monotonic();
    const gen = this.gen;
    try {
      const plans = await this.refreshQuotas(cfg, gen, this.monotonic() + ANSWER_BUDGET, {
        test: true,
      });
      if (gen === this.gen) {
        this.lastStatus = null;
        this.publishStatus();
      }
      return T.testOk(
        PLANS.filter((p) => plans[p]).map((p) => ({
          plan: p,
          left: plans[p].left,
          max: plans[p].max,
        })),
      );
    } catch (err) {
      if (err instanceof TextError) return err.text;
      return T.unreadable(err?.message ?? 'error');
    }
  }
}

/** A list read back from /data has the shape it needs. */
function validMeta(name, data) {
  if (name === 'symbols') {
    return (
      data &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      Object.values(data).every((v) => typeof v === 'string')
    );
  }
  return (
    Array.isArray(data) &&
    data.length > 0 &&
    data.every(
      (e) => typeof e?.code === 'string' && Number.isFinite(e.lat) && Number.isFinite(e.lon),
    )
  );
}

/** A copy read back from /data has the shape its data set needs. */
function validCopy(dataset, data) {
  if (dataset === 'observed') {
    return typeof data?.asOf === 'string' && typeof data?.temperature === 'number';
  }
  if (!Array.isArray(data)) return false;
  if (dataset === 'daily') return data.every((d) => typeof d?.noon === 'string');
  return data.every((h) => typeof h?.start === 'string' && typeof h?.temperature === 'number');
}
