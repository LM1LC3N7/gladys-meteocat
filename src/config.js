// -----------------------------------------------------------------------------
// The configuration screen, normalized. An invalid field is named, its value
// never repeated (the API key above all).
// -----------------------------------------------------------------------------

import { createHash } from 'node:crypto';
import {
  BUDGET_DEFAULTS,
  BUDGET_MAX,
  BUDGET_MIN,
  REFRESH_DEFAULT_MIN,
  REFRESH_MAX_MIN,
  REFRESH_MIN_MIN,
} from './constants.js';

// Defaults: they MUST match the `default` values of the manifest
// (test/manifest.test.js checks it).
export const DEFAULTS = {
  refresh_minutes: REFRESH_DEFAULT_MIN,
  hourly: true,
  xema_budget: BUDGET_DEFAULTS.xema,
  prediccio_budget: BUDGET_DEFAULTS.prediccio,
};

function integer(value, { min, max, fallback }) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || !Number.isInteger(n)) return undefined;
  if (n < min || n > max) return undefined;
  return n;
}

function flag(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return undefined;
}

/** An optional code: '' = automatic (null), a match = the code, else undefined (invalid). */
function code(value, pattern, transform = (s) => s) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const text = transform(String(value).trim());
  if (text === '') return null;
  return pattern.test(text) ? text : undefined;
}

/**
 * Returns `{ configured, errors, value }`. `configured` is false while the key
 * is empty (fresh install); `errors` lists the invalid keys.
 *
 * The key is an alphanumeric code (an API Gateway key of Amazon Web Services,
 * 40 characters in practice): letters and digits from 20 to 128 are accepted.
 * Anything else (a space, a line break) would change the HTTP header.
 */
export function normalizeConfig(raw = {}) {
  const config = raw && typeof raw === 'object' ? raw : {};
  const errors = [];
  const apiKey = typeof config.api_key === 'string' ? config.api_key.trim() : '';
  const configured = apiKey.length > 0;
  if (!/^[A-Za-z0-9]{20,128}$/.test(apiKey)) errors.push('api_key');

  // INE code of a Catalan municipality: 6 digits, 08/17/25/43 (the provinces).
  const municipality = code(config.municipality, /^(08|17|25|43)\d{4}$/);
  if (municipality === undefined) errors.push('municipality');
  // XEMA station code: 2 letters or digits (e.g. "X4", "UG", "D5").
  const station = code(config.station, /^[A-Z0-9]{2}$/, (s) => s.toUpperCase());
  if (station === undefined) errors.push('station');

  const refreshMinutes = integer(config.refresh_minutes, {
    min: REFRESH_MIN_MIN,
    max: REFRESH_MAX_MIN,
    fallback: DEFAULTS.refresh_minutes,
  });
  if (refreshMinutes === undefined) errors.push('refresh_minutes');
  const hourly = flag(config.hourly, DEFAULTS.hourly);
  if (hourly === undefined) errors.push('hourly');
  const budgets = {};
  for (const plan of ['xema', 'prediccio']) {
    const field = `${plan}_budget`;
    budgets[plan] = integer(config[field], {
      min: BUDGET_MIN,
      max: BUDGET_MAX,
      fallback: DEFAULTS[field],
    });
    if (budgets[plan] === undefined) errors.push(field);
  }

  if (errors.length > 0) return { configured, errors, value: null };
  return {
    configured,
    errors,
    value: {
      apiKey,
      // The full hash stays in memory only: it tells a key changed while
      // running from the refused one, whatever the marks of /data say.
      keyId: createHash('sha256').update(apiKey).digest('hex'),
      municipality,
      station,
      refreshMs: refreshMinutes * 60_000,
      hourly,
      budgets,
    },
  };
}
