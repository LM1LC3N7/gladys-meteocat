// -----------------------------------------------------------------------------
// The only place that talks to the network: one GET with a timeout, no
// redirect (the key, in the x-api-key header, would follow it), the body cut
// at a size limit before it is read whole. The tests replace fetch with
// `setFetch()`.
// -----------------------------------------------------------------------------

import { HTTP_TIMEOUT, MAX_BODY_BYTES, USER_AGENT } from './constants.js';

let fetchImpl = (...args) => globalThis.fetch(...args);

/** Replace the fetch implementation (tests only). Returns the previous one. */
export function setFetch(impl) {
  const previous = fetchImpl;
  fetchImpl = impl;
  return previous;
}

/** A network failure: no answer, timeout, body too large. Never a refusal. */
export class NetworkError extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'NetworkError';
  }
}

async function readCapped(response, limit) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel().catch(() => {});
    throw new NetworkError('answer too large');
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw new NetworkError('answer too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** A timeout AbortSignal.timeout() accepts: a whole number of ms, 1 to HTTP_TIMEOUT. */
export function timeoutMs(ms) {
  if (!Number.isFinite(ms)) return HTTP_TIMEOUT;
  return Math.min(HTTP_TIMEOUT, Math.max(1, Math.floor(ms)));
}

/**
 * GET `url` with the key in the `x-api-key` header (the only way Meteocat
 * takes it). Resolves `{ status, text, date, retryAfter }` for any HTTP
 * status; rejects with a NetworkError when no complete answer arrived.
 * Neither the key nor the URL (it holds the municipality or the station)
 * appear in the error. Any other error (thrown before fetch is called)
 * means nothing left.
 */
export async function get(url, { apiKey, timeout = HTTP_TIMEOUT, limit = MAX_BODY_BYTES } = {}) {
  // AbortSignal.timeout() takes an integer only: the time left read from
  // performance.now() is fractional (review r1, I1).
  const signal = AbortSignal.timeout(timeoutMs(timeout));
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT, 'x-api-key': apiKey },
      redirect: 'manual',
      signal,
    });
  } catch (err) {
    throw new NetworkError(err?.name === 'TimeoutError' ? 'timeout' : 'no answer');
  }
  let text;
  try {
    text = await readCapped(response, limit);
  } catch (err) {
    if (err instanceof NetworkError) throw err;
    throw new NetworkError(err?.name === 'TimeoutError' ? 'timeout' : 'answer cut');
  }
  return {
    status: response.status,
    text,
    date: response.headers.get('date'),
    retryAfter: response.headers.get('retry-after'),
  };
}
