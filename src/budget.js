// -----------------------------------------------------------------------------
// The calls of one plan in the current calendar month (UTC), as Meteocat
// counts its quotas: they come back on the 1st of each month at 00:00 UTC
// (pure).
//
// The month is read from the server time (the Date header of the last answer,
// moved on by the monotonic clock), the wall clock only before any answer. A
// month earlier than the counted one (a clock set back) never resets the
// count. A count that cannot be read from /data is never taken as zero: only
// a reserve of 2 calls is left until Meteocat tells the calls of the month
// (consum-actual) or the month changes.
//
// `n` counts the calls of this integration (the user budget). The quota read
// from Meteocat lowers the limit, never raises it: the calls made since that
// read are taken from what it said was left, minus a margin (its count lags
// a few minutes). A count told by Meteocat never lowers ours; after an
// unreadable count it replaces it (the whole key, an upper bound).
// -----------------------------------------------------------------------------

import { PACE_BURST, QUOTA_MARGIN, RESERVE } from './constants.js';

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
  }

  /** Move to the month of `serverMs` (a later month only). */
  roll(serverMs) {
    const month = monthOf(serverMs);
    // The first month seen: an unreadable count stays a reserve for it.
    if (this.month === null) {
      this.month = month;
      return;
    }
    if (month > this.month) {
      this.month = month;
      this.n = 0;
      this.suspect = false;
      this.sinceSuspect = 0;
      this.remote = null;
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
    this.remote = Number.isSafeInteger(left) ? { left, max, nAtRead: this.n } : null;
  }

  toJSON() {
    return {
      month: this.month,
      n: this.n,
      suspect: this.suspect,
      sinceSuspect: this.sinceSuspect,
      remote: this.remote,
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
