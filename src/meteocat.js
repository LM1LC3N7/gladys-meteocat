// -----------------------------------------------------------------------------
// The URLs and the error answers of the Meteocat API (pure), read only:
//
//   observed        GET /xema/v1/estacions/mesurades/{station}/{yyyy}/{mm}/{dd}
//   hourly          GET /pronostic/v1/municipalHoraria/{municipality}
//   daily           GET /pronostic/v1/municipal/{municipality}
//   municipalities  GET /referencia/v1/municipis
//   stations        GET /xema/v1/estacions/metadades?estat=ope&data={yyyy-mm-dd}Z
//   symbols         GET /referencia/v1/simbols
//   quotas          GET /quotes/v1/consum-actual
//
// The key travels in the `x-api-key` header (src/http.js), never in a URL.
// Errors (apidocs, "Errors"): a JSON body `{"message": "..."}`; 403
// "Forbidden" = no permission, 403 "Missing Authentication Token" = no such
// resource, 429 = quota of the month or requests per second, 500 = server
// error or data not available.
// -----------------------------------------------------------------------------

import { API_BASE } from './constants.js';

const STATION = /^[A-Z0-9]{2}$/;
const MUNICIPALITY = /^\d{6}$/;

/** The UTC date of a time in ms: { y, m, d } as zero-padded strings. */
export function utcDate(ms) {
  const iso = new Date(ms).toISOString();
  return { y: iso.slice(0, 4), m: iso.slice(5, 7), d: iso.slice(8, 10) };
}

/**
 * The URL of a data set or a reference list. `place` holds the station or the
 * municipality; `serverMs` dates the day asked (observations, stations).
 */
export function requestUrl(name, { station, municipality, serverMs } = {}) {
  switch (name) {
    case 'observed': {
      if (!STATION.test(station ?? '')) throw new Error('bad station');
      // The readings of the day one hour ago: just after midnight UTC, the
      // file of the new day is still empty.
      const { y, m, d } = utcDate(serverMs - 3600_000);
      return `${API_BASE}/xema/v1/estacions/mesurades/${station}/${y}/${m}/${d}`;
    }
    case 'hourly':
    case 'daily': {
      if (!MUNICIPALITY.test(municipality ?? '')) throw new Error('bad municipality');
      const path = name === 'hourly' ? 'municipalHoraria' : 'municipal';
      return `${API_BASE}/pronostic/v1/${path}/${municipality}`;
    }
    case 'municipalities':
      return `${API_BASE}/referencia/v1/municipis`;
    case 'stations': {
      const { y, m, d } = utcDate(serverMs);
      return `${API_BASE}/xema/v1/estacions/metadades?estat=ope&data=${y}-${m}-${d}Z`;
    }
    case 'symbols':
      return `${API_BASE}/referencia/v1/simbols`;
    case 'quotas':
      return `${API_BASE}/quotes/v1/consum-actual`;
    default:
      throw new Error('unknown request');
  }
}

/**
 * Retry-After in milliseconds: delta-seconds, or an HTTP date compared with
 * the server's own Date header (never with the local clock). Undefined when
 * unreadable.
 */
export function retryAfterMs(value, serverDate) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (/^\d{1,9}$/.test(text)) return Number(text) * 1000;
  const at = Date.parse(text);
  const now = typeof serverDate === 'string' ? Date.parse(serverDate) : NaN;
  if (!Number.isFinite(at) || !Number.isFinite(now)) return undefined;
  return Math.max(0, at - now);
}

/** The `message` of the Meteocat error envelope, or undefined (not that envelope). */
export function apiMessage(text) {
  try {
    const body = JSON.parse(text);
    return body &&
      typeof body === 'object' &&
      !Array.isArray(body) &&
      typeof body.message === 'string'
      ? body.message
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What a 401/403 means: 'forbidden' (no permission: the key, or a plan it
 * does not have), 'missing' (no such resource), or null (not the Meteocat
 * envelope: a proxy page, never about the key).
 */
export function deniedKind(status, text) {
  if (status !== 401 && status !== 403) return null;
  const message = apiMessage(text);
  if (message === undefined) return null;
  if (/missing authentication token/i.test(message)) return 'missing';
  return 'forbidden';
}

const fold = (s) =>
  s
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .toLowerCase()
    .trim();

/** The plan of a quota entry, from its name ("XEMA Bàsic", "Predicció ..."). */
export function planOfName(name) {
  if (typeof name !== 'string') return null;
  const n = fold(name);
  if (n.startsWith('xema')) return 'xema';
  if (n.startsWith('prediccio')) return 'prediccio';
  if (n.startsWith('referencia')) return 'referencia';
  if (n.startsWith('quotes')) return 'quotes';
  return null;
}

const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : undefined);

/**
 * /quotes/v1/consum-actual -> { plans: { xema?, prediccio?, referencia? } }
 * with `{ max, left, done }` per plan (undefined fields when unreadable).
 * The client name and the key echoed by Meteocat are never kept. Throws when
 * the answer is not the documented object.
 */
export function parseQuotas(text) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error('unreadable answer');
  }
  if (!body || typeof body !== 'object' || !Array.isArray(body.plans)) {
    throw new Error('not a quota answer');
  }
  const plans = {};
  for (const raw of body.plans.slice(0, 50)) {
    const plan = planOfName(raw?.nom);
    if (!plan || plan === 'quotes') continue;
    const entry = { max: count(raw.maxConsultes), left: count(raw.consultesRestants) };
    entry.done = count(raw.consultesRealitzades);
    const prev = plans[plan];
    // Two entries of the same plan: their quotas add up.
    plans[plan] = prev
      ? {
          max: prev.max !== undefined && entry.max !== undefined ? prev.max + entry.max : undefined,
          left:
            prev.left !== undefined && entry.left !== undefined
              ? prev.left + entry.left
              : undefined,
          done:
            prev.done !== undefined && entry.done !== undefined
              ? prev.done + entry.done
              : undefined,
        }
      : entry;
  }
  return { plans };
}
