// -----------------------------------------------------------------------------
// Meteocat answers -> trimmed snapshots (what the cache keeps) -> the pivot
// weather of Gladys in the requested unit system (pure).
//
// Units (apidocs): XEMA readings in °C, %, hPa, mm, m/s and degrees; the
// hourly forecast in °C, %, mm and km/h (wind); the 8-day forecast in °C and
// % (chance of precipitation). Times are UTC ("2026-12-08T10:30Z").
// -----------------------------------------------------------------------------

import { MAX_DAYS, MAX_HOURS, PRESSURE_MAX_ALTITUDE, TIMEZONE } from './constants.js';
import { conditionOfName, decodeEntities, toCondition } from './conditions.js';

// Strict numbers: JSON numbers, or decimal strings ("16.9"); '', null, text,
// NaN stay unknown (never 0).
const num = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string' && /^-?\d{1,6}(\.\d{1,6})?$/.test(v.trim())) return Number(v);
  return undefined;
};
const within = (lo, hi) => (v) => {
  const n = num(v);
  return n !== undefined && n >= lo && n <= hi ? n : undefined;
};
const celsius = within(-60, 60);
const percent = within(0, 100);
const degrees = within(0, 360);
const hpa = within(800, 1100);
const ms = within(0, 100);
const kmh = within(0, 360);
const latitude = within(-90, 90);
const longitude = within(-180, 180);
// "2026-12-08T10:30Z" (or with seconds): UTC, as an ISO string.
const utc = (v) => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/.test(v)) {
    return undefined;
  }
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
};
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]+/g;
const str = (v, max) =>
  typeof v === 'string'
    ? decodeEntities(v).replace(CONTROL, ' ').trim().slice(0, max) || undefined
    : undefined;
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const skyCode = (v) =>
  (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 10_000) ||
  (typeof v === 'string' && /^\d{1,4}$/.test(v))
    ? String(v)
    : undefined;

export class AnswerError extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'AnswerError';
  }
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new AnswerError('unreadable answer');
  }
}

// --- observations (XEMA) ---------------------------------------------------------

// The XEMA variables read (code -> field).
export const XEMA_VARIABLES = {
  32: 'temperature', // T, °C
  33: 'humidity', // HR, %
  34: 'pressure', // P, hPa (at the station)
  30: 'windSpeed', // VV10, m/s
  31: 'windDirection', // DV10, degrees
  50: 'windGust', // VVx10, m/s
};
const CHECKS = {
  temperature: celsius,
  humidity: percent,
  pressure: hpa,
  windSpeed: ms,
  windDirection: degrees,
  windGust: ms,
};
// The length of a reading period (baseHoraria).
const PERIOD = { SH: 30 * 60_000, HO: 3600_000, DM: 10 * 60_000, MI: 60_000 };

/**
 * The readings of a station for one day -> the current conditions: the last
 * reading of each variable that is not invalid (state "N"), dated at the end
 * of its period, not after `nowMs` + 10 min. A variable read more than one
 * hour before the temperature is left out (never an old value beside a new
 * one). Throws an AnswerError without a temperature.
 */
export function parseObserved(text, { nowMs, altitude } = {}) {
  const body = parseJson(text);
  const station = Array.isArray(body) ? obj(body[0]) : null;
  if (!station || !Array.isArray(station.variables)) {
    throw new AnswerError('not a XEMA answer');
  }
  const latest = {};
  for (const variable of station.variables.slice(0, 200)) {
    const field = XEMA_VARIABLES[obj(variable).codi];
    if (!field || !Array.isArray(variable.lectures)) continue;
    for (const raw of variable.lectures.slice(-400)) {
      const r = obj(raw);
      if (r.estat === 'N') continue; // invalid after the quality control
      const value = CHECKS[field](r.valor);
      const start = utc(r.data);
      if (value === undefined || start === undefined) continue;
      const end = Date.parse(start) + (PERIOD[r.baseHoraria] ?? 0);
      if (Number.isFinite(nowMs) && end > nowMs + 10 * 60_000) continue;
      if (!latest[field] || end > latest[field].end) latest[field] = { value, end };
    }
  }
  if (!latest.temperature) throw new AnswerError('answer without temperature');
  const at = latest.temperature.end;
  const pick = (field) =>
    latest[field] && Math.abs(latest[field].end - at) <= 3600_000 ? latest[field].value : undefined;
  return {
    asOf: new Date(at).toISOString(),
    temperature: latest.temperature.value,
    humidity: pick('humidity'),
    // The pressure of a station high up is far below the sea-level one the
    // widget expects: only near the sea, never converted.
    pressure:
      Number.isFinite(altitude) && altitude <= PRESSURE_MAX_ALTITUDE ? pick('pressure') : undefined,
    windSpeed: pick('windSpeed'),
    windDirection: pick('windDirection'),
    windGust: pick('windGust'),
  };
}

// --- forecasts -----------------------------------------------------------------------

function forecastDays(text) {
  const body = parseJson(text);
  if (!body || typeof body !== 'object' || !Array.isArray(body.dies)) {
    throw new AnswerError('not a forecast answer');
  }
  return body.dies.slice(0, 20).map(obj);
}

/** The values of one hourly variable: `valors`, or `valor` when it is a list. */
function series(variable) {
  const v = obj(variable);
  const list = Array.isArray(v.valors) ? v.valors : Array.isArray(v.valor) ? v.valor : [];
  return { unit: typeof v.unitat === 'string' ? v.unitat.trim() : undefined, list };
}

const isCelsius = (unit) => unit === undefined || /^[°º]C$/.test(unit);

/** /pronostic/v1/municipalHoraria -> hours, by start time; throws an AnswerError. */
export function parseHourly(text) {
  const hours = new Map();
  const put = (when, field, value) => {
    const start = utc(when);
    if (start === undefined || value === undefined) return;
    if (!hours.has(start) && hours.size >= 120) return;
    const h = hours.get(start) ?? { start };
    h[field] = value;
    hours.set(start, h);
  };
  for (const day of forecastDays(text)) {
    const vars = obj(day.variables);
    const each = (name, field, convert) => {
      const { unit, list } = series(vars[name]);
      for (const raw of list.slice(0, 100)) {
        const r = obj(raw);
        put(r.data, field, convert(r.valor, unit));
      }
    };
    each('temp', 'temperature', (v, u) => (isCelsius(u) ? celsius(v) : undefined));
    each('tempXafogor', 'apparent', (v, u) => (isCelsius(u) ? celsius(v) : undefined));
    each('humitat', 'humidity', (v, u) => (u === undefined || u === '%' ? percent(v) : undefined));
    each('velVent', 'windSpeed', (v, u) => {
      if (u === 'm/s') return ms(v);
      // km/h by the documentation; any other unit stays unknown.
      if (u !== undefined && u !== 'km/h') return undefined;
      const k = kmh(v);
      return k === undefined ? undefined : k / 3.6;
    });
    each('dirVent', 'windDirection', (v) => degrees(v));
    each('estatCel', 'sky', (v) => skyCode(v));
  }
  return [...hours.values()]
    .filter((h) => h.temperature !== undefined)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

/**
 * Noon of a calendar day in Catalonia, as an ISO string: the core matches
 * the days by calendar date, noon stays on the right date.
 */
export function localNoon(date) {
  const guess = Date.parse(`${date}T12:00:00Z`);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: TIMEZONE,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(new Date(guess))
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
  );
  return new Date(guess - (asUtc - guess)).toISOString();
}

/** /pronostic/v1/municipal -> days (local noon of each date); throws an AnswerError. */
export function parseDaily(text) {
  const seen = new Set();
  const days = [];
  for (const day of forecastDays(text)) {
    const m = typeof day.data === 'string' ? /^(\d{4}-\d{2}-\d{2})Z?$/.exec(day.data) : null;
    if (!m || !Number.isFinite(Date.parse(`${m[1]}T12:00:00Z`))) continue;
    const v = obj(day.variables);
    const unitOk = (x) =>
      isCelsius(typeof obj(x).unitat === 'string' ? x.unitat.trim() : undefined);
    const min = unitOk(v.tmin) ? celsius(obj(v.tmin).valor) : undefined;
    const max = unitOk(v.tmax) ? celsius(obj(v.tmax).valor) : undefined;
    const rainUnit = obj(v.precipitacio).unitat;
    const entry = {
      noon: localNoon(m[1]),
      min,
      max,
      precipitationChance:
        rainUnit === undefined || rainUnit === '%' ? percent(obj(v.precipitacio).valor) : undefined,
      sky: skyCode(obj(v.estatCel).valor),
    };
    if (min === undefined || max === undefined || min > max || seen.has(entry.noon)) continue;
    seen.add(entry.noon);
    days.push(entry);
  }
  return days;
}

// --- reference lists ------------------------------------------------------------------

function list(text, what) {
  const body = parseJson(text);
  if (!Array.isArray(body)) throw new AnswerError(`not a list of ${what}`);
  return body;
}

/** /referencia/v1/municipis -> [{ code, name, lat, lon }]. */
export function parseMunicipalities(text, max) {
  const out = [];
  for (const raw of list(text, 'municipalities').slice(0, max)) {
    const m = obj(raw);
    const c = obj(m.coordenades);
    const code = typeof m.codi === 'string' && /^\d{6}$/.test(m.codi) ? m.codi : undefined;
    const lat = latitude(c.latitud);
    const lon = longitude(c.longitud);
    if (code && lat !== undefined && lon !== undefined) {
      out.push({ code, name: str(m.nom, 60) ?? code, lat, lon });
    }
  }
  if (out.length === 0) throw new AnswerError('no municipality');
  return out;
}

/** /xema/v1/estacions/metadades -> [{ code, name, lat, lon, altitude }]. */
export function parseStations(text, max) {
  const out = [];
  for (const raw of list(text, 'stations').slice(0, max)) {
    const s = obj(raw);
    const c = obj(s.coordenades);
    const code = typeof s.codi === 'string' && /^[A-Z0-9]{2}$/.test(s.codi) ? s.codi : undefined;
    const lat = latitude(c.latitud);
    const lon = longitude(c.longitud);
    const altitude = within(-100, 4000)(s.altitud);
    if (code && lat !== undefined && lon !== undefined) {
      out.push({ code, name: str(s.nom, 60) ?? code, lat, lon, altitude });
    }
  }
  if (out.length === 0) throw new AnswerError('no station');
  return out;
}

/** /referencia/v1/simbols -> { code: condition } of the sky group ("cel"). */
export function parseSymbols(text, max) {
  const groups = list(text, 'symbols');
  const sky = groups.slice(0, 50).find((g) => /^cel$/i.test(str(obj(g).nom, 20) ?? ''));
  if (!sky || !Array.isArray(sky.valors)) throw new AnswerError('no sky symbols');
  const map = {};
  for (const raw of sky.valors.slice(0, max)) {
    const v = obj(raw);
    const code = skyCode(v.codi);
    if (code !== undefined) map[code] = conditionOfName(v.nom);
  }
  if (Object.keys(map).length === 0) throw new AnswerError('no sky symbols');
  return map;
}

// --- the pivot ----------------------------------------------------------------------

const round = (v, digits = 1) => (v === undefined ? undefined : Number(v.toFixed(digits)));

function converters(units) {
  if (units === 'us') {
    return {
      temp: (c) => (c === undefined ? undefined : round((c * 9) / 5 + 32)),
      speed: (v) => (v === undefined ? undefined : round(v * 2.2369363)),
    };
  }
  return { temp: (c) => round(c), speed: (v) => round(v) };
}

// Only the known fields: an unknown value is left out, never sent as 0.
const defined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

const dayEnd = (d) => Date.parse(d.noon) + 12 * 3600_000;

/**
 * The pivot weather from the kept data sets (`observed` is required, the
 * forecasts may be null). The condition of the current conditions is the sky
 * of the forecast hour that holds the observation (XEMA stations do not
 * observe the sky); `unknown` without it. `nowMs` (wall clock) drops the
 * past hours and days.
 */
export function toPivot({ observed: o, hourly, daily, symbols }, { units, nowMs }) {
  const u = converters(units);
  const asOf = Date.parse(o.asOf);
  const hourNow = hourly?.find((h) => {
    const start = Date.parse(h.start);
    return start <= asOf && asOf < start + 3600_000;
  });
  const pivot = defined({
    temperature: u.temp(o.temperature),
    weather: toCondition(hourNow?.sky, symbols),
    datetime: o.asOf,
    humidity: round(o.humidity, 0),
    pressure: round(o.pressure),
    wind_speed: u.speed(o.windSpeed),
    wind_gust: u.speed(o.windGust),
    wind_direction: round(o.windDirection, 0),
  });
  if (hourly) {
    pivot.hours = hourly
      .filter((h) => Date.parse(h.start) + 3600_000 > nowMs)
      .slice(0, MAX_HOURS)
      .map((h) =>
        defined({
          temperature: u.temp(h.temperature),
          weather: toCondition(h.sky, symbols),
          datetime: h.start,
          apparent_temperature: u.temp(h.apparent),
          humidity: round(h.humidity, 0),
          wind_speed: u.speed(h.windSpeed),
          wind_direction: round(h.windDirection, 0),
        }),
      );
  }
  if (daily) {
    pivot.days = daily
      .filter((d) => dayEnd(d) > nowMs)
      .slice(0, MAX_DAYS)
      .map((d) =>
        defined({
          temperature_min: u.temp(d.min),
          temperature_max: u.temp(d.max),
          datetime: d.noon,
          weather: toCondition(d.sky, symbols),
          precipitation_probability: round(d.precipitationChance, 0),
        }),
      );
  }
  return pivot;
}
