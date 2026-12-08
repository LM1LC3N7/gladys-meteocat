// -----------------------------------------------------------------------------
// The calls of one plan in the current calendar month (UTC), as Meteocat
// counts its quotas: they come back on the 1st of each month at 00:00 UTC
// (pure).
//
// The month is read from the server time (the Date header of the last answer,
// moved on by the monotonic clock), the wall clock only before any answer.
// `lastMs` is the latest server time this count has seen. The count moves to
// the next month cleanly (zero) only when that time runs on smoothly: the
// next month, less than a day after `lastMs`. Any other move (a month jumped
// over, a Date or a wall clock far ahead, a long stop across the 1st) gives
// the new month a count that cannot be known: a reserve of 2 calls until
// Meteocat tells the calls of the month (consum-actual), never zero
// (review r1, I2). A month earlier than the counted one by more than a day
// (a clock or a /data from the future) moves the month back but keeps the
// count (never lowered); a small step back (a clock corrected near the 1st)
// changes nothing. A count that cannot be read from /data is never taken as
// zero either: the same reserve.
//
// -----------------------------------------------------------------------------

import { PACE_BURST, QUOTA_MARGIN, RESERVE } from './constants.js';

const DAY = 86_400_000;

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** The month of a time in ms, "YYYY-MM" (UTC). */
export const monthOf = (ms) => new Date(ms).toISOString().slice(0, 7);

/** The start of the next month (UTC) after `ms`. */
export function nextMonthStart(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

export class MonthlyCount {
  constructor() {
    this.month = null; // "YYYY-MM" of the count
    this.n = 0;
    this.suspect = false; // the count of this month could not be read
    this.sinceSuspect = 0;
    this.remote = null; // { left, max, nAtRead } told by Meteocat this month
    this.lastMs = null; // the latest server time seen, in `month`
  }

  /** Follow the month of `serverMs` (see the top of this file). */
  roll(serverMs) {
    const month = monthOf(serverMs);
    // The first month seen: an unreadable count stays a reserve for it.
    if (this.month === null) {
      this.month = month;
      this.lastMs = serverMs;
      return;
    }
    if (month > this.month) {
      const smooth =
        this.lastMs !== null &&
        serverMs >= this.lastMs &&
        serverMs - this.lastMs <= DAY &&
        month === monthOf(nextMonthStart(this.lastMs));
      this.month = month;
      this.n = 0;
      this.remote = null;
      if (smooth) {
        this.suspect = false;
        this.sinceSuspect = 0;
      } else if (!this.suspect) {
        // A reserve already running goes on (never a new one by jumping).
        this.suspect = true;
        this.sinceSuspect = 0;
      }
      this.lastMs = serverMs;
      return;
    }
    if (month < this.month) {
      // Far back: the counted month was in the future. The count stays.
      if (this.lastMs === null || this.lastMs - serverMs > DAY) {
        this.month = month;
        this.lastMs = serverMs;
      }
      return;
    }
    if (this.lastMs === null || serverMs > this.lastMs || this.lastMs - serverMs > DAY) {
      this.lastMs = serverMs;
    }
  }

  /** Calls still allowed this month under `budget` (never below 0). */
  left(serverMs, budget) {
    this.roll(serverMs);
    let left = budget - this.n;
    if (this.remote) {
      left = Math.min(left, this.remote.left - QUOTA_MARGIN - (this.n - this.remote.nAtRead));
    }
    if (this.suspect) left = Math.min(left, RESERVE - this.sinceSuspect);
    return Math.max(0, left);
  }

  /** May one more call leave? */
  allows(serverMs, budget) {
    return this.left(serverMs, budget) > 0;
  }

  /**
   * The quota spread over the month: by `serverMs`, at most the share of the
   * month elapsed plus PACE_BURST calls. Returns 0 when a call may leave,
   * else how long until it may (ms).
   */
  paceWait(serverMs, budget) {
    this.roll(serverMs);
    const remoteMax = this.remote?.max;
    const limit = Math.min(
      budget,
      Number.isSafeInteger(remoteMax) ? remoteMax - QUOTA_MARGIN : Infinity,
    );
    const d = new Date(serverMs);
    const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    const end = nextMonthStart(serverMs);
    const length = end - start;
    if (limit <= 0) return end - serverMs;
    const allowance = Math.floor((limit * (serverMs - start)) / length) + PACE_BURST;
    if (this.n < allowance) return 0;
    const at = start + Math.ceil(((this.n + 1 - PACE_BURST) / limit) * length);
    return Math.max(1_000, Math.min(at, end) - serverMs);
  }

  /** Count one call. */
  add(serverMs) {
    this.roll(serverMs);
    this.n += 1;
    if (this.suspect) this.sinceSuspect += 1;
  }

  /** Take back the last call counted (it did not leave). */
  remove() {
    if (this.n > 0) this.n -= 1;
    if (this.suspect && this.sinceSuspect > 0) this.sinceSuspect -= 1;
  }

  /**
   * Meteocat told the quota of this plan (consum-actual): `max` per month,
   * `left`, `done` (may be undefined). Our count never goes down.
   */
  told(serverMs, { max, left, done }) {
    this.roll(serverMs);
    if (this.suspect) {
      // Our own count was lost: the calls of the whole key this month (all
      // its applications) stand for it, never less than what we counted.
      const all = Number.isSafeInteger(done)
        ? done
        : Number.isSafeInteger(max) && Number.isSafeInteger(left)
          ? max - left
          : undefined;
      if (all === undefined) return;
      if (all > this.n) this.n = all;
    }
    this.suspect = false;
    this.sinceSuspect = 0;
    // An answer without the calls left keeps the limit read before: the
    // quota only goes down within a month (review r1, M3).
    if (Number.isSafeInteger(left)) {
      this.remote = {
        left,
        max: Number.isSafeInteger(max) ? max : this.remote?.max,
        nAtRead: this.n,
      };
    }
  }

  toJSON() {
    return {
      month: this.month,
      n: this.n,
      suspect: this.suspect,
      sinceSuspect: this.sinceSuspect,
      remote: this.remote,
      lastMs: this.lastMs,
    };
  }

  /**
   * From /data. `undefined` = a new /data (zero); anything unreadable = the
   * reserve (never zero calls).
   */
  static from(raw) {
    const count = new MonthlyCount();
    if (raw === undefined) return count;
    const ok =
      raw &&
      typeof raw === 'object' &&
      typeof raw.month === 'string' &&
      MONTH.test(raw.month) &&
      Number.isSafeInteger(raw.n) &&
      raw.n >= 0;
    if (!ok) {
      count.suspect = true;
      return count;
    }
    count.month = raw.month;
    count.n = raw.n;
    // The latest time seen, only inside the month counted.
    if (
      Number.isFinite(raw.lastMs) &&
      Math.abs(raw.lastMs) < 8.64e15 &&
      monthOf(raw.lastMs) === raw.month
    ) {
      count.lastMs = raw.lastMs;
    }
    if (raw.suspect === true) {
      count.suspect = true;
      count.sinceSuspect = Number.isSafeInteger(raw.sinceSuspect)
        ? Math.min(Math.max(0, raw.sinceSuspect), RESERVE)
        : RESERVE;
    }
    const r = raw.remote;
    if (
      r &&
      Number.isSafeInteger(r.left) &&
      Number.isSafeInteger(r.nAtRead) &&
      r.nAtRead >= 0 &&
      r.nAtRead <= count.n
    ) {
      count.remote = {
        left: r.left,
        max: Number.isSafeInteger(r.max) ? r.max : undefined,
        nAtRead: r.nAtRead,
      };
    }
    return count;
  }
}
