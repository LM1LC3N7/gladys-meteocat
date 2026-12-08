// -----------------------------------------------------------------------------
// Test material: an API key made at run time (never a real one), Meteocat
// answers shaped after the official documentation (apidocs.meteocat.gencat.cat,
// synthetic values, nothing captured from the real service), a fake fetch, a
// memory /data and a logger that keeps every line.
// -----------------------------------------------------------------------------

import { setFetch } from '../../src/http.js';

/** A key of the usual length (40), built at run time (never a literal). */
export const makeKey = (seed) => [seed, 'Qx7', 'mP2'].join('').repeat(8).slice(0, 40);
export const KEY = makeKey('a1F0');
export const KEY_2 = makeKey('d2E7');

export const CONFIG = { api_key: KEY };

// A house in Barcelona.
export const HOME = { id: 1, name: 'Home', selector: 'home', latitude: 41.3851, longitude: 2.1734 };
export const REQUEST = { latitude: 41.3851, longitude: 2.1734, language: 'fr', units: 'metric' };
// A house in Paris: far from Catalonia.
export const PARIS = { latitude: 48.8566, longitude: 2.3522, language: 'fr', units: 'metric' };

export const MUNICIPALITIES = [
  { codi: '250019', nom: 'Abella de la Conca', lat: 42.1624, lon: 1.0929 },
  { codi: '080193', nom: 'Barcelona', lat: 41.3874, lon: 2.1686 },
  { codi: '081017', nom: "L'Hospitalet de Llobregat", lat: 41.3597, lon: 2.0997 },
];
export const STATIONS = [
  { codi: 'CC', nom: 'Orís', lat: 42.0751, lon: 2.2098, alt: 626 },
  { codi: 'X4', nom: 'Barcelona - el Raval', lat: 41.3839, lon: 2.1679, alt: 33 },
  { codi: 'D5', nom: 'Barcelona - Observatori Fabra', lat: 41.4184, lon: 2.1239, alt: 411 },
];

export const municipalitiesBody = () =>
  MUNICIPALITIES.map((m) => ({
    codi: m.codi,
    nom: m.nom,
    coordenades: { latitud: m.lat, longitud: m.lon },
    comarca: { codi: 13, nom: 'Barcelonès' },
  }));

export const stationsBody = () =>
  STATIONS.map((s) => ({
    codi: s.codi,
    nom: s.nom,
    tipus: 'A',
    coordenades: { latitud: s.lat, longitud: s.lon },
    emplacament: 'x',
    altitud: s.alt,
    municipi: { codi: '080193', nom: 'Barcelona' },
    comarca: { codi: 13, nom: 'Barcelonès' },
    provincia: { codi: 8, nom: 'Barcelona' },
    xarxa: { codi: 1, nom: 'XEMA' },
    estats: [{ codi: 2, dataInici: '1995-11-15T10:00Z', dataFi: null }],
  }));

export const symbolsBody = () => [
  {
    nom: 'cel',
    descripcio: 'estat del cel',
    valors: [
      { codi: '1', nom: 'Cel ser&egrave;', categoria: 'nuvolositat' },
      { codi: '3', nom: 'Mig ennuvolat' },
      { codi: '20', nom: 'Cobert' },
      { codi: '6', nom: 'Pluja' },
      { codi: '9', nom: 'Tempesta' },
      { codi: '11', nom: 'Neu' },
      { codi: '30', nom: 'Boira' },
      { codi: '99', nom: 'Fenomen desconegut' },
    ],
  },
  { nom: 'acumulacio de neu', valors: [{ codi: '1', nom: 'Inapreciable' }] },
];

const iso = (ms) => new Date(ms).toISOString().slice(0, 16) + 'Z';

/**
 * The readings of station X4 for the day of `nowMs` - 1 h: every 30 minutes
 * up to the last full period before `nowMs` (synthetic values).
 */
export function observedBody(nowMs, { patch, lastAgo = 30 * 60_000 } = {}) {
  const dayStart = Date.parse(new Date(nowMs - 3600_000).toISOString().slice(0, 10));
  const last = Math.floor((nowMs - lastAgo) / 1800_000) * 1800_000 - 1800_000;
  const times = [];
  for (let t = dayStart; t <= last && t < dayStart + 86_400_000; t += 1800_000) times.push(t);
  const reading = (t, valor, extra = {}) => ({
    data: iso(t),
    valor,
    estat: 'V',
    baseHoraria: 'SH',
    ...extra,
  });
  const variables = [
    { codi: 32, lectures: times.map((t, i) => reading(t, 14 + i / 100)) },
    { codi: 33, lectures: times.map((t) => reading(t, 71)) },
    { codi: 34, lectures: times.map((t) => reading(t, 1016.2)) },
    { codi: 30, lectures: times.map((t) => reading(t, 3.4)) },
    { codi: 31, lectures: times.map((t) => reading(t, 225)) },
    { codi: 50, lectures: times.map((t) => reading(t, 7.9, { dataExtrem: iso(t + 600_000) })) },
    { codi: 35, lectures: times.map((t) => reading(t, 0)) },
  ];
  const body = [{ codi: 'X4', variables }];
  return patch ? patch(body) : body;
}

/** The hourly forecast: 72 hours from the start of the day of `nowMs` (UTC). */
export function hourlyBody(nowMs) {
  const dayStart = Date.parse(new Date(nowMs).toISOString().slice(0, 10));
  const dies = [0, 1, 2].map((d) => {
    const hours = Array.from({ length: 24 }, (_, h) => dayStart + (d * 24 + h) * 3600_000);
    const series = (fn) => hours.map((t, i) => ({ valor: fn(d * 24 + i), data: iso(t) }));
    return {
      data: `${iso(dayStart + d * 86_400_000).slice(0, 10)}Z`,
      variables: {
        estatCel: { valors: series((i) => (i % 2 ? 3 : 6)) },
        temp: { unitat: '°C', valors: series((i) => String(12 + (i % 24) / 2)) },
        tempXafogor: { unitat: '°C', valors: series((i) => String(11 + (i % 24) / 2)) },
        precipitacio: { unitat: 'mm', valor: series((i) => String(i / 10)) },
        humitat: { unitat: '%', valors: series(() => '80') },
        velVent: { unitat: 'km/h', valors: series(() => '18.0') },
        dirVent: { unitat: 'graus', valors: series(() => '270') },
      },
    };
  });
  return { codiMunicipi: '080193', dies };
}

/** The 8-day forecast from the day of `nowMs`. */
export function dailyBody(nowMs) {
  const dayStart = Date.parse(new Date(nowMs).toISOString().slice(0, 10));
  return {
    codiMunicipi: '080193',
    dies: Array.from({ length: 8 }, (_, i) => ({
      data: `${iso(dayStart + i * 86_400_000).slice(0, 10)}Z`,
      variables: {
        tmax: { unitat: '°C', valor: 18.565 + i },
        tmin: { unitat: '°C', valor: 9.619 },
        precipitacio: { unitat: '%', valor: 9.575 },
        estatCel: { valor: i === 1 ? 9 : 1 },
      },
    })),
  };
}

export function quotasBody({ xema = 750, prediccio = 100, referencia = 1000, used = 0 } = {}) {
  const plan = (nom, max) =>
    max === null
      ? null
      : {
          nom,
          periode: 'Mensual',
          maxConsultes: max,
          consultesRestants: max - used,
          consultesRealitzades: used,
        };
  return {
    client: { nom: 'Client de prova', apiKey: 'xx...xxx' },
    plans: [
      { nom: 'Quotes' },
      plan('XEMA Bàsic', xema),
      plan('Predicció Bàsic', prediccio),
      plan('Referencia Bàsic', referencia),
    ].filter(Boolean),
  };
}

export const json = (body, { status = 200, headers = {} } = {}) => ({
  status,
  body: typeof body === 'string' ? body : JSON.stringify(body),
  headers: { 'content-type': 'application/json', ...headers },
});

/** The documented error envelope of Meteocat. */
export const apiError = (status, message = 'Forbidden') => json({ message }, { status });

/** The name of a request, from its URL. */
export function routeOf(url) {
  const p = url.pathname;
  if (p === '/quotes/v1/consum-actual') return 'quotas';
  if (p === '/referencia/v1/municipis') return 'municipalities';
  if (p === '/referencia/v1/simbols') return 'symbols';
  if (p === '/xema/v1/estacions/metadades') return 'stations';
  if (p.startsWith('/xema/v1/estacions/mesurades/')) return 'observed';
  if (p.startsWith('/pronostic/v1/municipalHoraria/')) return 'hourly';
  if (p.startsWith('/pronostic/v1/municipal/')) return 'daily';
  return 'unknown';
}

/** The default fake Meteocat: everything answers. `call.nowMs` is the server time. */
export function meteocat(call) {
  switch (routeOf(call.url)) {
    case 'quotas':
      return json(quotasBody());
    case 'municipalities':
      return json(municipalitiesBody());
    case 'stations':
      return json(stationsBody());
    case 'symbols':
      return json(symbolsBody());
    case 'observed':
      return json(observedBody(call.nowMs));
    case 'hourly':
      return json(hourlyBody(call.nowMs));
    case 'daily':
      return json(dailyBody(call.nowMs));
    default:
      return apiError(403, 'Missing Authentication Token');
  }
}

/**
 * Replace fetch: `handler(call)` returns `{ status, body, headers }`, throws,
 * or never resolves (the request then ends on its AbortSignal). The Date
 * header is the time of `clock` unless the handler sets one.
 */
export function installFetch(handler, clock) {
  const calls = [];
  const previous = setFetch(async (url, init) => {
    const nowMs = clock ? clock.now() : Date.now();
    const call = { url: new URL(url), init, at: clock?.monotonic(), nowMs };
    calls.push(call);
    const result = await Promise.race([
      handler(call),
      new Promise((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal.reason), { once: true });
      }),
    ]);
    const status = result.status ?? 200;
    return new Response(status === 204 ? null : (result.body ?? ''), {
      status,
      headers: { date: new Date(nowMs).toUTCString(), ...(result.headers ?? {}) },
    });
  });
  return { calls, restore: () => setFetch(previous) };
}

/**
 * A /data in memory; `broken`/`slow` make reads fail or hang; `failWrites`
 * makes writes fail; `hold` (a function returning a promise) delays each write.
 */
export function memoryFs(initial) {
  const files = new Map(initial ? [['/data/state.json', JSON.stringify(initial)]] : []);
  const fs = {
    files,
    reads: 0,
    writes: [],
    broken: false,
    slow: false,
    failWrites: false,
    hold: null,
    writeStarts: 0,
    async stat(path) {
      if (fs.slow) return new Promise(() => {});
      if (fs.broken) return { size: 0, isDirectory: () => false };
      if (!files.has(path)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return { size: files.get(path).length, isDirectory: () => false };
    },
    async readFile(path) {
      fs.reads += 1;
      if (fs.slow) return new Promise(() => {});
      if (fs.broken) throw Object.assign(new Error('EIO'), { code: 'EIO' });
      if (!files.has(path)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return files.get(path);
    },
    async writeFile(path, text) {
      fs.writeStarts += 1;
      if (fs.hold) await fs.hold();
      if (fs.failWrites) throw Object.assign(new Error('EROFS'), { code: 'EROFS' });
      fs.writes.push(text);
      files.set(path, text);
    },
    async rename(from, to) {
      files.set(to, files.get(from));
      files.delete(from);
    },
    state: () => JSON.parse(files.get('/data/state.json') ?? '{}'),
  };
  return fs;
}

export function memoryLogger() {
  const lines = [];
  const log =
    (level) =>
    (...args) =>
      lines.push(
        `${level} ${args.map((a) => (a instanceof Error ? a.stack : String(a))).join(' ')}`,
      );
  return { lines, info: log('info'), warn: log('warn'), error: log('error'), debug: log('debug') };
}
