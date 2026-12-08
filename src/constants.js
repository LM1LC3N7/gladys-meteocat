// -----------------------------------------------------------------------------
// Endpoints, plans, pacing and limits. Every delay is in milliseconds.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';

/** The version of this integration, from package.json (copied in the image). */
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export const VERSION = pkg.version;
export const REPO_URL = 'https://github.com/LM1LC3N7/gladys-meteocat';
export const USER_AGENT = `gladys-meteocat/${VERSION} (+${REPO_URL})`;

/** The official API of the Servei Meteorològic de Catalunya (apidocs.meteocat.gencat.cat). */
export const API_BASE = 'https://api.meteo.cat';

// The data sets, in the order they are asked for. `observed` (XEMA station,
// the current conditions) first: Gladys needs it. `daily` and `hourly` are
// the municipal forecasts (Predicció plan). The reference lists (Referència
// plan, XEMA plan for the stations) are read once a month at most.
export const DATASETS = ['observed', 'hourly', 'daily'];
export const METAS = ['municipalities', 'stations', 'symbols'];

// The plan of each request: Meteocat counts a monthly quota per plan.
export const PLAN_OF = {
  observed: 'xema',
  hourly: 'prediccio',
  daily: 'prediccio',
  municipalities: 'referencia',
  stations: 'xema',
  symbols: 'referencia',
};
export const PLANS = ['xema', 'prediccio', 'referencia'];

// An answer is a few KB; the reference lists (947 municipalities, about 200
// stations) a few hundred KB: cut before this is read.
export const MAX_BODY_BYTES = 1_000_000;
export const MAX_META_BYTES = 4_000_000;
// One call; Gladys waits 15 s for the whole weather.
export const HTTP_TIMEOUT = 5_000;
// Everything of one weather request (waiting for /data, the spacing, the
// calls) ends within this, under the 15 s of Gladys.
export const ANSWER_BUDGET = 13_000;
// A call with less time than this left does not leave.
export const MIN_CALL_TIME = 1_500;
// One call at a time, two calls never closer than this.
export const CALL_GAP = 1_100;

// The observations (half-hourly at the XEMA stations) are read at most once
// per refresh interval (minutes, user option). The hourly forecast is updated
// twice a day (about 5:00 and 17:00), the 8-day forecast once a day (from
// 8:00): read at most every 6 and 12 hours, never faster than the interval.
export const REFRESH_DEFAULT_MIN = 60;
export const REFRESH_MIN_MIN = 30;
export const REFRESH_MAX_MIN = 360;
export const HOURLY_MIN = 6 * 3600_000;
export const DAILY_MIN = 12 * 3600_000;
// The reference lists: read again after 30 days.
export const META_MAX_AGE = 30 * 86_400_000;
// The quotas left (/quotes/v1/consum-actual, its own plan): read at most every
// 6 hours (and after a 429), never twice within 10 minutes.
export const QUOTA_EVERY = 6 * 3600_000;
export const QUOTA_GAP = 10 * 60_000;
// The quota reads are counted in no plan (assumed, not verified without a real
// key): at most this many in 24 hours, the test button included.
export const QUOTA_READS_MAX = 24;
export const QUOTA_READS_WINDOW = 24 * 3600_000;

// The Date header of a 2xx answer sets the server time when it is within a
// day of the time expected (the last server time run on, else the wall
// clock). A Date further off is followed only once a second 2xx answer, at
// least 10 minutes later, agrees with it within 5 minutes: one odd Date (a
// proxy, a cache) never moves the month (review r1, I2).
export const DATE_TOLERANCE = 86_400_000;
export const DATE_CONFIRM = 10 * 60_000;
export const DATE_AGREE = 5 * 60_000;

// An observation older than this is never served as the current conditions;
// a kept forecast older than this is not served either.
export const STALE = {
  observed: 2 * 3600_000,
  hourly: 18 * 3600_000,
  daily: 36 * 3600_000,
};

// Monthly budgets per plan (user options, counted by this integration; the
// quotas read from Meteocat lower them, never raise them). The reference
// plan has a fixed budget: its lists are read once a month.
export const BUDGET_DEFAULTS = { xema: 800, prediccio: 200 };
export const BUDGET_MIN = 20;
export const BUDGET_MAX = 100_000;
export const REFERENCE_BUDGET = 30;
// Calls kept back from the quota read from Meteocat (it lags a few minutes).
export const QUOTA_MARGIN = 3;
// The monthly quota is spread over the month: at any time, at most the share
// of the month elapsed plus this many calls (so a start, or the 1st of the
// month, is not held back).
export const PACE_BURST = 4;
// Calls left in a plan whose count of the month could not be read.
export const RESERVE = 2;

// Gladys keeps 24 hours and 8 days.
export const MAX_HOURS = 24;
export const MAX_DAYS = 8;

// A municipality or a station farther than this from the requested point is
// not used (the point is outside Catalonia).
export const MAX_MUNICIPALITY_KM = 25;
export const MAX_STATION_KM = 30;
// The station pressure is sea-level pressure only near the sea: above this
// altitude the pressure is not given.
export const PRESSURE_MAX_ALTITUDE = 100;

// Pauses after an error, per plan: 429 follows Retry-After (else 15 min
// doubled) within 60 s - 6 h, the others double from 60 s up to 1 h.
export const PAUSE_MIN = 60_000;
export const PAUSE_429_BASE = 15 * 60_000;
export const PAUSE_MAX_429 = 6 * 3600_000;
export const PAUSE_MAX_ERROR = 3600_000;
// A plan refused for this key (HTTP 403 "Forbidden" while the key is
// accepted, or a plan missing from the quotas): not asked for this long.
export const NOT_IN_PLAN_HOLD = 24 * 3600_000;

// /data: read within 2 s, else re-read every 10 s (one read at a time).
export const STATE_READ_TIMEOUT = 2_000;
export const STATE_RETRY = 10_000;
// /data/state.json readable but not a JSON object (or too large) this many
// times in a row: it will not mend itself. Started again from an unknown
// count (a reserve of 2 calls per plan until Meteocat tells the quotas),
// never zero, never blocked for good (review r1, M5).
export const STATE_CORRUPT_TRIES = 3;
// A weather request waits at most this long for /data.
export const STATE_WAIT = 2_000;
// The longest wait for the write of a call count (else: the reserve), and
// for the pending writes of /data in stop().
export const SAVE_WAIT = 1_000;
export const STOP_WAIT = 1_000;
// The write reserve (a count that could not be written): calls per window.
export const WRITE_RESERVE_WINDOW = 25 * 3600_000;
// getConfig() failing: retried from 5 s, doubling, up to 5 minutes.
export const CONFIG_RETRY_MIN = 5_000;
export const CONFIG_RETRY_MAX = 5 * 60_000;
// The test button: one call per 30 s at most.
export const TEST_SPACING = 30_000;

// At most this many places kept (memory and /data).
export const MAX_CACHE_ENTRIES = 8;
// At most this many entries kept from a reference list.
export const MAX_MUNICIPALITIES = 2_000;
export const MAX_STATIONS = 1_000;
export const MAX_SYMBOLS = 200;

// The time zone of Catalonia: the forecast days are dated at its local noon.
export const TIMEZONE = 'Europe/Madrid';

export const ACTIONS = { TEST: 'test_connection' };
