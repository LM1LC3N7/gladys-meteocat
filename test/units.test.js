// -----------------------------------------------------------------------------
// The pure parts: configuration, monthly counts, URLs and errors, answers,
// conditions, the nearest place, /data.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WEATHER_CONDITIONS } from '@gladysassistant/integration-sdk';
import { MonthlyCount, monthOf, nextMonthStart } from '../src/budget.js';
import { normalizeConfig } from '../src/config.js';
import { conditionOfName, decodeEntities, toCondition } from '../src/conditions.js';
import { nearest } from '../src/geo.js';
import { HTTP_TIMEOUT } from '../src/constants.js';
import { get, setFetch, timeoutMs } from '../src/http.js';
import {
  apiMessage,
  deniedKind,
  parseQuotas,
  planOfName,
  requestUrl,
  retryAfterMs,
} from '../src/meteocat.js';
import {
  AnswerError,
  localNoon,
  parseDaily,
  parseHourly,
  parseMunicipalities,
  parseObserved,
  parseStations,
  parseSymbols,
  toPivot,
} from '../src/pivot.js';
import { Store, UnreadableStateError } from '../src/store.js';
import {
  KEY,
  dailyBody,
  hourlyBody,
  municipalitiesBody,
  observedBody,
  quotasBody,
  stationsBody,
  symbolsBody,
} from './helpers/fixtures.js';

const T0 = Date.parse('2026-11-11T10:00:00Z');
const DAY = 86_400_000;

test('config: defaults, codes, bounds; invalid fields named', () => {
  const ok = normalizeConfig({ api_key: ` ${KEY} ` });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.value.apiKey, KEY);
  assert.equal(ok.value.municipality, null);
  assert.equal(ok.value.station, null);
  assert.equal(ok.value.refreshMs, 3600_000);
  assert.equal(ok.value.hourly, true);
  assert.deepEqual(ok.value.budgets, { xema: 800, prediccio: 200 });
  const codes = normalizeConfig({ api_key: KEY, municipality: ' 080193 ', station: 'x4' });
  assert.equal(codes.value.municipality, '080193');
  assert.equal(codes.value.station, 'X4');
  assert.equal(normalizeConfig({}).configured, false);
  const bad = normalizeConfig({
    api_key: 'short',
    municipality: '990001',
    station: 'X4!',
    refresh_minutes: 29,
    hourly: 'yes',
    xema_budget: 19,
    prediccio_budget: 1.5,
  });
  assert.deepEqual(bad.errors, [
    'api_key',
    'municipality',
    'station',
    'refresh_minutes',
    'hourly',
    'xema_budget',
    'prediccio_budget',
  ]);
  assert.equal(bad.value, null);
  for (const key of [`${KEY}\r\nX: y`, `${KEY} `.repeat(2), 'é'.repeat(30)]) {
    assert.ok(normalizeConfig({ api_key: key }).errors.includes('api_key'));
  }
});

test('monthly count: never lowered by a clock set back; reset on the 1st', () => {
  assert.equal(monthOf(Date.parse('2026-12-31T23:59:59Z')), '2026-12');
  assert.equal(
    nextMonthStart(Date.parse('2026-12-31T23:59:59Z')),
    Date.parse('2027-01-01T00:00:00Z'),
  );
  const c = new MonthlyCount();
  const nov = Date.parse('2026-11-30T23:00:00Z');
  for (let i = 0; i < 20; i += 1) c.add(nov);
  assert.equal(c.allows(nov, 20), false);
  assert.equal(c.allows(nov, 21), true);
  // A small step back (a clock corrected near the 1st): nothing changes.
  assert.equal(c.allows(Date.parse('2026-11-30T22:00:00Z'), 20), false);
  assert.equal(c.month, '2026-11');
  // The 1st of the next month, 00:00 UTC, time running on: a clean zero.
  assert.equal(c.allows(Date.parse('2026-12-01T00:00:00Z'), 20), true);
  assert.equal(c.n, 0);
  assert.equal(c.suspect, false);
  // A clock set back far: the month follows, the count stays (never lowered).
  for (let i = 0; i < 20; i += 1) c.add(Date.parse('2026-12-01T00:00:00Z'));
  assert.equal(c.allows(Date.parse('2026-10-15T00:00:00Z'), 20), false);
  assert.equal(c.month, '2026-10');
  assert.equal(c.n, 20);
  c.add(Date.parse('2026-12-01T00:00:00Z'));
  c.remove();
  c.remove();
  assert.equal(c.n, 0);
});

test('monthly count: a month jumped to is a reserve, never zero (r1 I2)', () => {
  const dec28 = Date.parse('2026-12-28T10:00:00Z');
  const c = new MonthlyCount();
  for (let i = 0; i < 19; i += 1) c.add(dec28);
  // A time one month ahead (a Date, a wall clock): unknown count, reserve of 2.
  const jan29 = Date.parse('2027-01-29T10:00:00Z');
  assert.equal(c.left(jan29, 20), 2);
  assert.equal(c.suspect, true);
  c.add(jan29);
  c.add(jan29);
  assert.equal(c.allows(jan29, 20), false);
  // Jumping again never gives a new reserve.
  assert.equal(c.left(Date.parse('2027-03-02T10:00:00Z'), 20), 0);
  // Meteocat tells the calls of the month: the count follows it.
  c.told(Date.parse('2027-03-02T10:00:00Z'), { max: 750, left: 740, done: 10 });
  assert.equal(c.suspect, false);
  assert.equal(c.left(Date.parse('2027-03-02T10:00:00Z'), 20), 10);
  // A stop of more than a day across the 1st: a reserve too.
  const d = new MonthlyCount();
  d.add(Date.parse('2026-12-30T10:00:00Z'));
  assert.equal(d.left(Date.parse('2027-01-02T10:00:00Z'), 20), 2);
  // The latest time seen survives /data; one outside its month is dropped.
  const saved = MonthlyCount.from(JSON.parse(JSON.stringify(c.toJSON())));
  assert.equal(saved.lastMs, c.lastMs);
  assert.equal(MonthlyCount.from({ month: '2026-11', n: 1, lastMs: dec28 }).lastMs, null);
  assert.equal(MonthlyCount.from({ month: '2026-11', n: 1, lastMs: 9e15 }).lastMs, null);
  // A /data from the future (month 2099-01): the month comes back to now, the
  // count stays, the next month frees it (never blocked until 2099).
  const future = MonthlyCount.from({
    month: '2099-01',
    n: 20,
    lastMs: Date.parse('2099-01-05T00:00:00Z'),
  });
  assert.equal(future.allows(dec28, 20), false);
  assert.equal(future.month, '2026-12');
  const nearEnd = Date.parse('2026-12-31T23:00:00Z');
  assert.equal(future.allows(nearEnd, 20), false);
  assert.equal(future.allows(Date.parse('2027-01-01T00:10:00Z'), 20), true);
  assert.equal(future.suspect, false);
  // Without a time seen, a month in the future comes back too.
  const old = MonthlyCount.from({ month: '2099-01', n: 20 });
  old.left(dec28, 20);
  assert.equal(old.month, '2026-12');
});

test('monthly count: an answer without the calls left keeps the limit (r1 M3)', () => {
  const at = Date.parse('2026-11-10T00:00:00Z');
  const c = new MonthlyCount();
  c.told(at, { max: 750, left: 5, done: 745 });
  assert.equal(c.left(at, 800), 2);
  c.told(at, { max: 750, done: 745 });
  c.told(at, {});
  assert.equal(c.left(at, 800), 2);
  assert.equal(c.remote.max, 750);
  c.told(at, { left: 4 });
  assert.equal(c.remote.max, 750);
  assert.equal(c.left(at, 800), 1);
});

test('monthly count: the quota told lowers the limit; an unreadable count is a reserve', () => {
  const at = Date.parse('2026-11-10T00:00:00Z');
  const c = new MonthlyCount();
  for (let i = 0; i < 10; i += 1) c.add(at);
  c.told(at, { max: 100, left: 6, done: 94 });
  assert.equal(c.n, 10); // our own count, never replaced while readable
  assert.equal(c.left(at, 800), 3); // 6 - margin of 3
  c.add(at);
  c.add(at);
  c.add(at);
  assert.equal(c.allows(at, 800), false);
  const lost = MonthlyCount.from('garbage');
  assert.equal(lost.suspect, true);
  assert.equal(lost.left(at, 800), 2);
  lost.add(at);
  lost.add(at);
  assert.equal(lost.allows(at, 800), false);
  // The quota told replaces a lost count with the whole key (never lower).
  lost.told(at, { max: 750, left: 700, done: 50 });
  assert.equal(lost.suspect, false);
  assert.equal(lost.n, 50);
  const kept = MonthlyCount.from({ month: '2026-11', n: 5, suspect: true, sinceSuspect: 0 });
  kept.told(at, { max: 750, left: 749, done: 1 });
  assert.equal(kept.n, 5); // never lowered
  // A told answer without numbers keeps the reserve.
  const lost2 = MonthlyCount.from({ month: '2026-11', n: -1 });
  lost2.told(at, {});
  assert.equal(lost2.suspect, true);
  // Round trip; a reserve survives a restart; a remote count larger than ours is dropped.
  const saved = MonthlyCount.from(JSON.parse(JSON.stringify(c.toJSON())));
  assert.equal(saved.allows(at, 800), false);
  const r = MonthlyCount.from({ month: '2026-11', n: 2, suspect: true, sinceSuspect: 9 });
  assert.equal(r.sinceSuspect, 2);
  assert.equal(r.allows(at, 800), false);
  const odd = MonthlyCount.from({ month: '2026-11', n: 1, remote: { left: 5, nAtRead: 9 } });
  assert.equal(odd.remote, null);
  // A new /data starts at zero; a first month seen keeps the reserve.
  assert.equal(MonthlyCount.from(undefined).left(at, 5), 5);
  const first = MonthlyCount.from(false);
  first.add(at);
  assert.equal(first.left(at, 800), 1);
});

test('pacing: the share of the month elapsed plus 4', () => {
  const start = Date.parse('2026-11-01T00:00:00Z');
  const c = new MonthlyCount();
  for (let i = 0; i < 4; i += 1) {
    assert.equal(c.paceWait(start, 30), 0);
    c.add(start);
  }
  const wait = c.paceWait(start, 30);
  // 30 a month: one more after 1/30 of November (1 day).
  assert.ok(Math.abs(wait - DAY) < 1000, `wait ${wait}`);
  assert.equal(c.paceWait(start + DAY, 30), 0);
  // The quota told lowers the pace limit too.
  c.told(start, { max: 13, left: 9, done: 4 });
  assert.ok(c.paceWait(start + DAY, 30) > 0);
  // Nothing left: wait until the next month.
  const none = new MonthlyCount();
  none.told(start, { max: 2, left: 2 });
  assert.equal(none.paceWait(start, 30), nextMonthStart(start) - start);
});

test('URLs: the station day of one hour ago, codes checked, no key', () => {
  const at = Date.parse('2026-12-01T00:30:00Z');
  assert.equal(
    requestUrl('observed', { station: 'X4', serverMs: at }),
    'https://api.meteo.cat/xema/v1/estacions/mesurades/X4/2026/11/30',
  );
  assert.equal(
    requestUrl('hourly', { municipality: '080193' }),
    'https://api.meteo.cat/pronostic/v1/municipalHoraria/080193',
  );
  assert.equal(
    requestUrl('stations', { serverMs: at }),
    'https://api.meteo.cat/xema/v1/estacions/metadades?estat=ope&data=2026-12-01Z',
  );
  assert.throws(() => requestUrl('observed', { station: '../', serverMs: at }));
  assert.throws(() => requestUrl('daily', { municipality: '08019/' }));
  assert.equal(requestUrl('quotas'), 'https://api.meteo.cat/quotes/v1/consum-actual');
});

test('errors: Retry-After, the envelope, Forbidden vs a missing resource', () => {
  assert.equal(retryAfterMs('120'), 120_000);
  assert.equal(
    retryAfterMs('Wed, 11 Nov 2026 10:05:00 GMT', 'Wed, 11 Nov 2026 10:00:00 GMT'),
    300_000,
  );
  assert.equal(retryAfterMs('Wed, 11 Nov 2026 10:05:00 GMT'), undefined);
  assert.equal(retryAfterMs('soon'), undefined);
  assert.equal(apiMessage('{"message":"x"}'), 'x');
  assert.equal(apiMessage('<html>'), undefined);
  assert.equal(apiMessage('["message"]'), undefined);
  assert.equal(deniedKind(403, '{"message":"Forbidden"}'), 'forbidden');
  assert.equal(deniedKind(401, '{"message":"Unauthorized"}'), 'forbidden');
  assert.equal(deniedKind(403, '{"message":"Missing Authentication Token"}'), 'missing');
  assert.equal(deniedKind(403, '<html>Forbidden</html>'), null);
  assert.equal(deniedKind(500, '{"message":"Forbidden"}'), null);
});

test('quotas: plans by name, the client never kept, unreadable = an error', () => {
  assert.equal(planOfName('Predicció Bàsic'), 'prediccio');
  assert.equal(planOfName('PREDICCIO'), 'prediccio');
  assert.equal(planOfName('XDDE Bàsic'), null);
  const { plans } = parseQuotas(JSON.stringify(quotasBody({ used: 3 })));
  assert.deepEqual(plans.xema, { max: 750, left: 747, done: 3 });
  assert.ok(!JSON.stringify(plans).includes('Client'));
  const two = parseQuotas(
    JSON.stringify({
      plans: [
        { nom: 'XEMA A', maxConsultes: 10, consultesRestants: 5, consultesRealitzades: 5 },
        { nom: 'XEMA B', maxConsultes: 10, consultesRestants: 10 },
      ],
    }),
  );
  assert.deepEqual(two.plans.xema, { max: 20, left: 15, done: undefined });
  assert.throws(() => parseQuotas('nope'));
  assert.throws(() => parseQuotas('{"plans":{}}'));
  const odd = parseQuotas('{"plans":[{"nom":"XEMA","maxConsultes":"10","consultesRestants":-1}]}');
  assert.deepEqual(odd.plans.xema, { max: undefined, left: undefined, done: undefined });
});

test('observations: last valid reading, end of its period, nothing older than the temperature', () => {
  const now = T0;
  const o = parseObserved(JSON.stringify(observedBody(now)), { nowMs: now, altitude: 33 });
  assert.equal(o.asOf, '2026-11-11T09:30:00.000Z');
  assert.equal(o.pressure, 1016.2);
  assert.equal(
    parseObserved(JSON.stringify(observedBody(now)), { nowMs: now, altitude: 411 }).pressure,
    undefined,
  );
  assert.equal(
    parseObserved(JSON.stringify(observedBody(now)), { nowMs: now }).pressure,
    undefined,
  );
  // Humidity read 2 hours before the temperature: left out.
  const old = observedBody(now, {
    patch: (b) => {
      const h = b[0].variables.find((v) => v.codi === 33);
      h.lectures = h.lectures.slice(0, -4);
      return b;
    },
  });
  assert.equal(
    parseObserved(JSON.stringify(old), { nowMs: now, altitude: 33 }).humidity,
    undefined,
  );
  // A reading in the future is ignored; "N" is invalid; text is unknown.
  const body = [
    {
      codi: 'X4',
      variables: [
        {
          codi: 32,
          lectures: [
            { data: '2026-11-11T09:00Z', valor: 10, estat: 'V', baseHoraria: 'SH' },
            { data: '2026-11-11T09:30Z', valor: 99, estat: 'N', baseHoraria: 'SH' },
            { data: '2026-11-11T11:00Z', valor: 30, estat: 'V', baseHoraria: 'SH' },
          ],
        },
        { codi: 33, lectures: [{ data: '2026-11-11T09:00Z', valor: '7O', estat: 'V' }] },
        { codi: 30, lectures: [{ data: '2026-11-11T09:00Z', valor: '', estat: ' ' }] },
      ],
    },
  ];
  const o2 = parseObserved(JSON.stringify(body), { nowMs: now });
  assert.equal(o2.temperature, 10);
  assert.equal(o2.asOf, '2026-11-11T09:30:00.000Z');
  assert.equal(o2.humidity, undefined);
  assert.equal(o2.windSpeed, undefined);
  for (const text of ['x', '{}', '[]', '[{"variables":[]}]', '[{"variables":[{"codi":33}]}]']) {
    assert.throws(() => parseObserved(text, { nowMs: now }), AnswerError, text);
  }
});

test('hourly forecast: `valors` or `valor`, strings parsed strictly, km/h to m/s, units checked', () => {
  const hours = parseHourly(JSON.stringify(hourlyBody(T0)));
  assert.equal(hours.length, 72);
  assert.equal(hours[0].start, '2026-11-11T00:00:00.000Z');
  assert.equal(hours[0].windSpeed, 5);
  assert.equal(hours[0].sky, '6');
  assert.equal(hours[0].humidity, 80);
  const odd = {
    dies: [
      {
        data: '2026-11-11Z',
        variables: {
          temp: { unitat: '°F', valors: [{ valor: '50', data: '2026-11-11T00:00Z' }] },
          velVent: { unitat: 'nusos', valors: [{ valor: '10', data: '2026-11-11T01:00Z' }] },
        },
      },
      {
        data: '2026-11-12Z',
        variables: {
          temp: {
            valor: [
              { valor: ' 7.5 ', data: '2026-11-12T00:00Z' },
              { valor: '', data: '2026-11-12T01:00Z' },
            ],
          },
          humitat: { unitat: '%', valors: [{ valor: '120', data: '2026-11-12T00:00Z' }] },
          velVent: { unitat: 'm/s', valors: [{ valor: 3, data: '2026-11-12T00:00Z' }] },
        },
      },
    ],
  };
  const h = parseHourly(JSON.stringify(odd));
  assert.equal(h.length, 1);
  assert.equal(h[0].temperature, 7.5);
  assert.equal(h[0].humidity, undefined);
  assert.equal(h[0].windSpeed, 3);
  assert.throws(() => parseHourly('{"dies":{}}'), AnswerError);
});

test('daily forecast: local noon, min/max required, chance in %', () => {
  const days = parseDaily(JSON.stringify(dailyBody(T0)));
  assert.equal(days.length, 8);
  assert.equal(days[0].noon, '2026-11-11T11:00:00.000Z');
  assert.equal(days[0].max, 18.565);
  assert.equal(days[0].sky, '1');
  const odd = {
    dies: [
      { data: '2026-11-11Z', variables: { tmax: { valor: 'n/d' }, tmin: { valor: 3 } } },
      { data: 'bad', variables: {} },
      {
        data: '2026-11-12Z',
        variables: {
          tmax: { valor: 9 },
          tmin: { valor: 3 },
          precipitacio: { unitat: 'mm', valor: 4 },
        },
      },
      { data: '2026-11-13Z', variables: { tmax: { valor: 2 }, tmin: { valor: 3 } } },
    ],
  };
  const d = parseDaily(JSON.stringify(odd));
  assert.equal(d.length, 1);
  assert.equal(d[0].precipitationChance, undefined);
});

test('local noon in Catalonia: winter, summer, the change of hour', () => {
  assert.equal(localNoon('2026-01-15'), '2026-01-15T11:00:00.000Z');
  assert.equal(localNoon('2026-07-15'), '2026-07-15T10:00:00.000Z');
  assert.equal(localNoon('2026-03-29'), '2026-03-29T10:00:00.000Z');
  assert.equal(localNoon('2026-10-25'), '2026-10-25T11:00:00.000Z');
});

test('reference lists: shapes checked, bounded, names cleaned', () => {
  const m = parseMunicipalities(JSON.stringify(municipalitiesBody()), 2);
  assert.equal(m.length, 2);
  assert.deepEqual(Object.keys(m[0]).sort(), ['code', 'lat', 'lon', 'name']);
  const s = parseStations(JSON.stringify(stationsBody()), 10);
  assert.equal(s[1].altitude, 33);
  const dirty = JSON.stringify([
    { codi: 'X4', nom: 'A\u0000B&agrave;', coordenades: { latitud: 41, longitud: 2 } },
    { codi: 'x4', coordenades: { latitud: 41, longitud: 2 } },
    { codi: 'Y4', coordenades: { latitud: '41', longitud: 999 } },
  ]);
  const clean = parseStations(dirty, 10);
  assert.equal(clean.length, 1);
  assert.equal(clean[0].name, 'A Bà');
  assert.throws(() => parseStations('[]', 10), AnswerError);
  assert.throws(() => parseMunicipalities('{}', 10), AnswerError);
  const sym = parseSymbols(JSON.stringify(symbolsBody()), 100);
  assert.equal(sym['1'], 'clear');
  assert.equal(sym['99'], 'unknown');
  assert.throws(() => parseSymbols('[{"nom":"vent","valors":[]}]', 100), AnswerError);
});

test('conditions: Catalan names to the pivot, every result known to the SDK', () => {
  const cases = {
    'Cel ser&egrave;': 'clear',
    'Cel serè amb núvols alts': 'partly-cloudy',
    'Mig ennuvolat': 'partly-cloudy',
    'Poc ennuvolat': 'partly-cloudy',
    Ennuvolat: 'cloud',
    Cobert: 'cloud',
    Plugim: 'drizzle',
    Pluja: 'rain',
    Ruixat: 'rain',
    Xàfec: 'pouring',
    Tempesta: 'thunderstorm',
    'Tempesta amb neu': 'snow-thunderstorm',
    'Tempesta amb calamarsa': 'thunderstorm',
    Calamarsa: 'hail',
    Aiguaneu: 'sleet',
    Neu: 'snow',
    'Ruixat de neu': 'snow',
    Boira: 'fog',
    Boirina: 'fog',
    'Boira gebradora': 'freezing-fog',
    Vent: 'wind',
    'Fenomen desconegut': 'unknown',
  };
  const known = new Set(Object.values(WEATHER_CONDITIONS));
  for (const [name, expected] of Object.entries(cases)) {
    assert.equal(conditionOfName(name), expected, name);
    assert.ok(known.has(expected));
  }
  assert.equal(conditionOfName(42), 'unknown');
  assert.equal(decodeEntities('a&#233;&#x41;&bogus;&#1;'), 'aéA&bogus; ');
  assert.equal(toCondition('3', { 3: 'cloud' }), 'cloud');
  assert.equal(toCondition(3, { 3: 'cloud' }), 'cloud');
  assert.equal(toCondition('3', null), 'unknown');
  assert.equal(toCondition('constructor', {}), 'unknown');
});

test('nearest: within the distance, the first on a tie', () => {
  const list = [
    { code: 'A', lat: 41.4, lon: 2.17 },
    { code: 'B', lat: 41.4, lon: 2.17 },
    { code: 'C', lat: 42.0, lon: 2.2 },
  ];
  assert.equal(nearest(list, { lat: 41.39, lon: 2.17 }, 25).code, 'A');
  assert.equal(nearest(list, { lat: 48.85, lon: 2.35 }, 25), null);
  assert.equal(nearest([], { lat: 41, lon: 2 }, 25), null);
});

test('pivot: past hours and days dropped; the sky of the hour of the observation', () => {
  const observed = parseObserved(JSON.stringify(observedBody(T0)), { nowMs: T0, altitude: 33 });
  const hourly = parseHourly(JSON.stringify(hourlyBody(T0)));
  const daily = parseDaily(JSON.stringify(dailyBody(T0)));
  const symbols = parseSymbols(JSON.stringify(symbolsBody()), 100);
  const p = toPivot({ observed, hourly, daily, symbols }, { units: 'metric', nowMs: T0 + 2 * DAY });
  assert.equal(p.weather, 'partly-cloudy');
  assert.ok(p.hours.length <= 24);
  assert.equal(p.hours[0].datetime, '2026-11-13T10:00:00.000Z');
  assert.equal(p.days[0].datetime, '2026-11-13T11:00:00.000Z');
  const bare = toPivot(
    { observed, hourly: null, daily: null, symbols: null },
    { units: 'us', nowMs: T0 },
  );
  assert.equal(bare.weather, 'unknown');
  assert.ok(!('hours' in bare) && !('days' in bare));
  assert.ok(Object.values(bare).every((v) => v !== undefined && !Number.isNaN(v)));
});

test('store: missing = null; unreadable, too large, truncated = an error', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'meteocat-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new Store({ dir });
  assert.equal(await store.read(), null);
  await store.save({ a: 1 });
  assert.deepEqual(await store.read(), { a: 1 });
  await writeFile(join(dir, 'state.json'), '{"a":');
  await assert.rejects(store.read(), UnreadableStateError);
  await writeFile(join(dir, 'state.json'), `"${'x'.repeat(1_000_001)}"`);
  await assert.rejects(store.read(), /too large/);
  await writeFile(join(dir, 'state.json'), '[1]');
  await assert.rejects(store.read(), UnreadableStateError);
  const sub = join(dir, 'sub');
  await mkdir(join(sub, 'state.json'), { recursive: true });
  await assert.rejects(new Store({ dir: sub }).read(), /EISDIR/);
  for (const code of ['EACCES', 'EIO']) {
    const fail = async () => {
      throw Object.assign(new Error(code), { code });
    };
    const file = { size: 10, isDirectory: () => false };
    await assert.rejects(
      new Store({ dir, fs: { stat: fail, readFile: fail } }).read(),
      new RegExp(code),
    );
    await assert.rejects(
      new Store({ dir, fs: { stat: async () => file, readFile: fail } }).read(),
      new RegExp(code),
    );
  }
  let reads = 0;
  const huge = {
    stat: async () => ({ size: 50_000_000, isDirectory: () => false }),
    readFile: async () => {
      reads += 1;
      return '{}';
    },
  };
  await assert.rejects(new Store({ dir, fs: huge }).read(), /too large/);
  assert.equal(reads, 0);
  const failing = new Store({
    dir,
    fs: {
      writeFile: async () => {
        throw Object.assign(new Error('EROFS'), { code: 'EROFS' });
      },
    },
  });
  await assert.rejects(failing.save({ a: 1 }), /EROFS/);
  await failing.flush();
});

test('store: a hanging write keeps one write waiting, the newest state, never a queue', async () => {
  const written = [];
  let release;
  let started = 0;
  const fs = {
    writeFile: async (path, text) => {
      started += 1;
      if (started === 1) await new Promise((resolve) => (release = resolve));
      written.push(text);
    },
    rename: async () => {},
  };
  const store = new Store({ dir: '/nowhere', fs });
  const first = store.save({ n: 0 });
  await new Promise((resolve) => setImmediate(resolve));
  const later = [];
  for (let n = 1; n <= 1000; n += 1) later.push(store.save({ n }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(started, 1);
  release();
  await first;
  await Promise.all(later);
  assert.deepEqual(written, ['{"n":0}', '{"n":1000}']);
  await store.flush();
});

test('the timeout of a request is a whole number of ms (r1 I1)', async () => {
  assert.equal(timeoutMs(4099.92), 4099);
  assert.equal(timeoutMs(0.4), 1);
  assert.equal(timeoutMs(NaN), HTTP_TIMEOUT);
  assert.equal(timeoutMs(60_000), HTTP_TIMEOUT);
  const signals = [];
  const previous = setFetch(async (url, init) => {
    signals.push(init.signal);
    return new Response('{}', { status: 200 });
  });
  try {
    const res = await get('https://api.meteo.cat/quotes/v1/consum-actual', {
      apiKey: 'k',
      timeout: 4099.92,
    });
    assert.equal(res.status, 200);
    assert.equal(signals.length, 1);
  } finally {
    setFetch(previous);
  }
});

test('a /data that is not JSON is corrupt; an I/O error is not (r1 M5)', async () => {
  const files = { '/d/state.json': '{"a":' };
  const fs = {
    stat: async (p) => ({ size: files[p].length, isDirectory: () => false }),
    readFile: async (p) => files[p],
  };
  await assert.rejects(new Store({ dir: '/d', fs }).read(), (e) => e.corrupt === true);
  files['/d/state.json'] = '[1]';
  await assert.rejects(new Store({ dir: '/d', fs }).read(), (e) => e.corrupt === true);
  const io = {
    ...fs,
    readFile: async () => Promise.reject(Object.assign(new Error('x'), { code: 'EIO' })),
  };
  await assert.rejects(new Store({ dir: '/d', fs: io }).read(), (e) => e.corrupt === false);
});
