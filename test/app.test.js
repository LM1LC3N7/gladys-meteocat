// -----------------------------------------------------------------------------
// The integration against the SDK's fake Gladys, a fake Meteocat (shaped after
// the official documentation), a memory /data and a clock that advances.
// -----------------------------------------------------------------------------

import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { MeteocatApp, refusalMarks } from '../src/app.js';
import { ACTIONS, CALL_GAP, USER_AGENT } from '../src/constants.js';
import { Store } from '../src/store.js';
import { testClock } from './helpers/clock.js';
import {
  CONFIG,
  HOME,
  KEY,
  KEY_2,
  PARIS,
  REQUEST,
  apiError,
  installFetch,
  json,
  makeKey,
  memoryFs,
  memoryLogger,
  meteocat,
  observedBody,
  quotasBody,
  routeOf,
} from './helpers/fixtures.js';

const MIN = 60_000;
const HOUR = 3600_000;
let fake;
const apps = [];
afterEach(async () => {
  fake?.restore();
  // stop() may wait for /data on the test clock (at most about 1 s): drive it.
  for (const { app, clock } of apps.splice(0)) await drive(clock, app.stop(), { total: 5_000 });
});

async function setup({
  config = CONFIG,
  initial,
  fs,
  houses = [HOME],
  handler,
  clock,
  autoStart = true,
} = {}) {
  clock ??= testClock();
  fs ??= memoryFs(initial);
  const state = { handler: handler ?? meteocat };
  fake?.restore();
  fake = installFetch((call) => state.handler(call), clock);
  const gladys = createFakeGladys({ selector: 'meteocat', config, houses });
  const logger = memoryLogger();
  const app = new MeteocatApp({
    gladys,
    logger,
    now: clock.now,
    monotonic: clock.monotonic,
    timers: clock.timers,
    store: new Store({ fs }),
  });
  apps.push({ app, clock });
  gladys.onWeatherGet((options) => app.getWeather(options));
  gladys.onAction(ACTIONS.TEST, () => app.testConnection());
  await gladys.connect();
  if (autoStart) await drive(clock, app.onConnected(), { total: 5_000 });
  await clock.settle();
  return { app, gladys, clock, fs, logger, state };
}

/** Run `promise` while the clock moves in small steps (the spacing waits on it). */
async function drive(clock, promise, { total = 30_000, step = 100 } = {}) {
  let done = false;
  const result = promise.finally(() => {
    done = true;
  });
  for (let t = 0; t < total && !done; t += step) await clock.advance(step);
  return result;
}

/** The weather of an ack, or an error with the text of the failed ack. */
async function ask(ctx, request = REQUEST) {
  const ack = await drive(ctx.clock, ctx.gladys.fake.weatherGet(request));
  if (!ack.success) {
    throw new Error(typeof ack.error === 'string' ? ack.error : JSON.stringify(ack.error));
  }
  return ack.data.weather;
}
const routes = () => fake.calls.map((c) => routeOf(c.url));
const count = (name) => routes().filter((r) => r === name).length;
const status = async (gladys) => {
  await new Promise((resolve) => setTimeout(resolve, 20));
  return gladys.fake.connectionStatus;
};
const everything = (ctx) =>
  [
    ctx.logger.lines.join('\n'),
    JSON.stringify(ctx.gladys.fake.connectionStatuses),
    [...ctx.fs.files.values()].join('\n'),
    ctx.fs.writes.join('\n'),
  ].join('\n');

/** A handler that answers `name` with `answer` (a function of the call) and the rest normally. */
const only = (name, answer) => (call) =>
  routeOf(call.url) === name ? answer(call) : meteocat(call);

test('not configured: nothing sent, the status says what to enter', async () => {
  const ctx = await setup({ config: {} });
  assert.match((await status(ctx.gladys)).message.en, /API key/);
  await assert.rejects(ask(ctx), /API key/);
  assert.equal(fake.calls.length, 0);
});

test('an invalid key or code is named, never repeated; nothing sent', async () => {
  const bad = `${KEY.slice(0, 30)} x\n`;
  const ctx = await setup({ config: { api_key: bad, municipality: '12345', station: 'X' } });
  const message = (await status(ctx.gladys)).message.en;
  assert.match(message, /API key, municipality code, station code/);
  assert.ok(!message.includes(KEY.slice(0, 30)));
  await assert.rejects(ask(ctx));
  assert.equal(fake.calls.length, 0);
});

test('first request: quotas, lists, then the data, spaced, key only in the header', async () => {
  const ctx = await setup();
  const weather = await ask(ctx);
  assert.deepEqual(routes(), [
    'quotas',
    'municipalities',
    'stations',
    'symbols',
    'observed',
    'hourly',
    'daily',
  ]);
  for (let i = 1; i < fake.calls.length; i += 1) {
    assert.ok(fake.calls[i].at - fake.calls[i - 1].at >= CALL_GAP, `gap before call ${i}`);
  }
  for (const call of fake.calls) {
    assert.equal(call.url.origin, 'https://api.meteo.cat');
    assert.ok(!call.url.href.includes(KEY));
    assert.equal(call.init.headers['x-api-key'], KEY);
    assert.equal(call.init.headers['User-Agent'], USER_AGENT);
    assert.equal(call.init.redirect, 'manual');
  }
  // The nearest station (X4) and municipality (Barcelona), the day of one hour ago.
  const observed = fake.calls.find((c) => routeOf(c.url) === 'observed').url.pathname;
  assert.equal(observed, '/xema/v1/estacions/mesurades/X4/2026/11/11');
  assert.ok(fake.calls.some((c) => c.url.pathname === '/pronostic/v1/municipal/080193'));
  assert.equal(weather.datetime, '2026-11-11T09:30:00.000Z');
  assert.equal(weather.temperature, 14.2);
  assert.equal(weather.humidity, 71);
  assert.equal(weather.pressure, 1016.2); // X4 is 33 m high
  assert.equal(weather.wind_speed, 3.4);
  assert.equal(weather.wind_gust, 7.9);
  assert.equal(weather.wind_direction, 225);
  // The sky of the forecast hour 09:00 (code 3: "Mig ennuvolat").
  assert.equal(weather.weather, 'partly-cloudy');
  assert.ok(!('apparent_temperature' in weather));
  assert.ok(weather.hours.length <= 24 && weather.hours.length >= 20);
  // The hour 09:00 ended while the calls ran.
  assert.equal(weather.hours[0].datetime, '2026-11-11T10:00:00.000Z');
  assert.equal(weather.hours[0].wind_speed, 5); // 18 km/h
  assert.ok(weather.hours.every((h) => !('precipitation' in h)));
  assert.equal(weather.days.length, 8);
  assert.equal(weather.days[0].datetime, '2026-11-11T11:00:00.000Z'); // local noon (UTC+1)
  assert.equal(weather.days[0].temperature_max, 18.6);
  assert.equal(weather.days[0].precipitation_probability, 10);
  assert.equal(weather.days[0].weather, 'clear');
  assert.equal(weather.days[1].weather, 'thunderstorm');
  const s = await status(ctx.gladys);
  assert.equal(s.connected, true);
  assert.match(s.message.en, /Servei Meteorològic de Catalunya.*09:30 UTC/);
});

test('US units: °F and mph', async () => {
  const ctx = await setup();
  const weather = await ask(ctx, { ...REQUEST, units: 'us' });
  assert.equal(weather.temperature, 57.5); // 14.18 °C
  assert.equal(weather.wind_speed, 7.6);
  assert.equal(weather.hours[0].wind_speed, 11.2);
});

test('the copies: station once per interval, hourly 6 h, daily 12 h, lists once', async () => {
  const ctx = await setup();
  await ask(ctx);
  await ctx.clock.advance(30 * MIN);
  await ask(ctx);
  assert.equal(count('observed'), 1);
  await ctx.clock.advance(31 * MIN);
  await ask(ctx);
  assert.equal(count('observed'), 2);
  assert.equal(count('hourly'), 1);
  await ctx.clock.advance(5 * HOUR);
  await ask(ctx);
  assert.equal(count('hourly'), 2);
  assert.equal(count('daily'), 1);
  // Quotas every 6 hours; the lists stay.
  assert.equal(count('quotas'), 2);
  await ctx.clock.advance(6 * HOUR);
  await ask(ctx);
  assert.equal(count('daily'), 2);
  for (const name of ['municipalities', 'stations', 'symbols']) assert.equal(count(name), 1);
});

test('two requests at once share the same calls', async () => {
  const ctx = await setup();
  const [a, b] = await Promise.all([ask(ctx), ask(ctx)]);
  assert.deepEqual(a, b);
  assert.equal(count('observed'), 1);
});

test('outside Catalonia: an error (Gladys uses its next provider), no data asked', async () => {
  const ctx = await setup();
  await assert.rejects(ask(ctx, PARIS), /25 km/);
  assert.equal(count('observed'), 0);
  assert.equal(count('daily'), 0);
});

test('configured codes: no list of municipalities; the station without pressure up high', async () => {
  const ctx = await setup({ config: { ...CONFIG, municipality: '081017', station: 'd5' } });
  const weather = await ask(ctx, PARIS);
  assert.equal(count('municipalities'), 0);
  assert.ok(fake.calls.some((c) => c.url.pathname.includes('/mesurades/D5/')));
  assert.ok(fake.calls.some((c) => c.url.pathname === '/pronostic/v1/municipal/081017'));
  assert.ok(!('pressure' in weather)); // D5 is 411 m high
});

test('a plan the key lacks (403 Forbidden): held 24 h, never a refusal, the rest answers', async () => {
  const ctx = await setup({ handler: only('daily', () => apiError(403)) });
  const weather = await ask(ctx);
  assert.ok(!('days' in weather));
  assert.ok(weather.hours.length > 0);
  await ctx.clock.advance(2 * HOUR);
  await ask(ctx);
  // Held: neither the daily nor the hourly forecast (same plan) asked again.
  assert.equal(count('daily'), 1);
  assert.equal(count('hourly'), 1);
  // The quotas were read again after the 403 (it may be the key): accepted.
  assert.equal(count('quotas'), 2);
  const s = await status(ctx.gladys);
  assert.equal(s.connected, true);
  assert.match(s.message.en, /The plan Predicció \(forecasts\) is not in the plans of this key/);
  await ctx.clock.advance(23 * HOUR);
  await ask(ctx);
  assert.equal(count('daily'), 2);
});

test('a plan missing from the quotas is no proof: asked under its own budget, said in the status (r1 I4)', async () => {
  // A name not matched (e.g. "Pla Predicció"): the plan is not in the list.
  const ctx = await setup({
    handler: only('quotas', () => json(quotasBody({ prediccio: null }))),
  });
  const weather = await ask(ctx);
  assert.equal(count('hourly'), 1);
  assert.equal(count('daily'), 1);
  assert.ok(weather.days.length > 0);
  assert.equal(ctx.fs.state().holds.prediccio, undefined);
  const s = await status(ctx.gladys);
  assert.equal(s.connected, true);
  assert.match(s.message.en, /name no plan known as Predicció \(forecasts\).*unverified/);
  // Its own budget still holds.
  ctx.app.state.counts.prediccio.n = 200;
  await ctx.clock.advance(13 * HOUR);
  await ask(ctx);
  assert.equal(count('daily'), 1);
  assert.match((await status(ctx.gladys)).message.en, /Monthly budget of Predicció/);
  // A 403 "Forbidden" on its data still holds it (the data decides).
  ctx.app.state.counts.prediccio.n = 0;
  ctx.state.handler = (call) =>
    routeOf(call.url) === 'quotas'
      ? json(quotasBody({ prediccio: null }))
      : routeOf(call.url) === 'hourly'
        ? apiError(403)
        : meteocat(call);
  await ctx.clock.advance(13 * HOUR);
  await ask(ctx);
  assert.equal(count('hourly'), 2);
  assert.match((await status(ctx.gladys)).message.en, /is not in the plans of this key/);
});

test('the key refused: quotas twice and data; nothing more; a new key is tried', async () => {
  const ctx = await setup({ handler: () => apiError(403) });
  await assert.rejects(ask(ctx), /refused/);
  assert.deepEqual(routes(), ['quotas', 'quotas', 'municipalities']);
  await ctx.clock.advance(7 * HOUR);
  await assert.rejects(ask(ctx), /refused/);
  assert.equal(fake.calls.length, 3);
  const marks = ctx.fs.state().refused;
  assert.match(marks.a, /^[0-9a-f]{2}$/);
  assert.ok(!everything(ctx).includes(KEY));
  // A new key is always tried.
  ctx.state.handler = meteocat;
  await ctx.app.start({ api_key: KEY_2 });
  await ask(ctx);
  assert.ok(count('observed') >= 1);
  assert.equal(ctx.fs.state().refused, null);
});

test('quotas forbidden but the data answers: never a refusal', async () => {
  // The quotas say "Forbidden" twice, the lists answer, then a plan the key
  // lacks says "Forbidden": the success between resets the streak.
  const handler = (call) =>
    ['quotas', 'daily'].includes(routeOf(call.url)) ? apiError(403) : meteocat(call);
  const ctx = await setup({ handler });
  const weather = await ask(ctx);
  assert.equal(weather.temperature, 14.2);
  assert.equal(count('daily'), 1);
  assert.equal(ctx.fs.state().refused, null);
  assert.ok(ctx.fs.state().holds.prediccio > ctx.clock.now());
});

test('after a restart, one coinciding mark is not a refusal', async () => {
  const salt = 'ab'.repeat(16);
  const marks = refusalMarks(salt, createHash('sha256').update(KEY_2).digest('hex'));
  const b = marks.b === '00' ? '01' : '00';
  const ctx = await setup({
    initial: { salt, refused: { a: marks.a, b } },
    config: { api_key: KEY_2 },
  });
  await ask(ctx);
  assert.ok(count('observed') >= 1);
});

test('stop() during the spacing of an uncounted request: nothing leaves', async () => {
  const ctx = await setup();
  await ask(ctx);
  const before = fake.calls.length;
  const pending = ctx.app.testConnection();
  await ctx.clock.settle();
  await drive(ctx.clock, ctx.app.stop(), { total: 5_000 });
  await ctx.clock.advance(5_000);
  await pending;
  assert.equal(fake.calls.length, before);
});

test('a 403 page that is not Meteocat (proxy) is never a refusal', async () => {
  const page = () => ({ status: 403, body: '<html>Forbidden</html>', headers: {} });
  const ctx = await setup({ handler: page });
  await assert.rejects(ask(ctx));
  await ctx.clock.advance(HOUR);
  await assert.rejects(ask(ctx));
  assert.equal(ctx.fs.state().refused ?? null, null);
});

test('after a restart: the refused key stays refused; another key is tried', async () => {
  const salt = 'ab'.repeat(16);
  const keyId = createHash('sha256').update(KEY).digest('hex');
  const initial = { salt, refused: refusalMarks(salt, keyId) };
  const ctx = await setup({ initial });
  await assert.rejects(ask(ctx), /refused/);
  assert.equal(fake.calls.length, 0);
  assert.match((await status(ctx.gladys)).message.en, /refused/);
  const other = await setup({ initial, config: { api_key: KEY_2 } });
  await ask(other);
  assert.ok(fake.calls.length > 0);
});

test('while running, a new key is tried even when both marks coincide', async () => {
  const ctx = await setup({ handler: () => apiError(403) });
  await assert.rejects(ask(ctx), /refused/);
  const salt = ctx.fs.state().salt;
  // A key whose two marks equal the refused ones: searched, bounded.
  const marks = ctx.fs.state().refused;
  let twin;
  for (let i = 0; i < 2_000_000 && !twin; i += 1) {
    const key = makeKey(`t${i}`);
    const m = refusalMarks(salt, createHash('sha256').update(key).digest('hex'));
    if (m.a === marks.a && m.b === marks.b && key !== KEY) twin = key;
  }
  assert.ok(twin, 'a coinciding key was found');
  ctx.state.handler = meteocat;
  await ctx.app.start({ api_key: twin });
  await ask(ctx);
  assert.ok(count('observed') >= 1);
});

test('the test button reads the quotas, lifts a refusal; once per 30 s', async () => {
  const ctx = await setup({ handler: () => apiError(403) });
  await assert.rejects(ask(ctx), /refused/);
  ctx.state.handler = meteocat;
  const result = await drive(ctx.clock, ctx.gladys.fake.action(ACTIONS.TEST));
  const text = JSON.stringify(result);
  assert.match(text, /accepted/);
  assert.match(text, /XEMA \(observations\) 750 of 750/);
  assert.equal(ctx.fs.state().refused, null);
  const again = await drive(ctx.clock, ctx.gladys.fake.action(ACTIONS.TEST));
  assert.match(JSON.stringify(again), /30 s/);
  await ask(ctx);
  assert.ok(count('observed') >= 1);
});

test('429 on the forecasts: only that plan pauses (Retry-After), kept across a restart', async () => {
  const fs = memoryFs();
  const ctx = await setup({
    fs,
    handler: only('hourly', () =>
      json(
        { message: 'Too Many Requests' },
        {
          status: 429,
          headers: { 'retry-after': '7200' },
        },
      ),
    ),
  });
  const weather = await ask(ctx);
  assert.equal(weather.temperature, 14.2);
  assert.equal(count('daily'), 0); // same plan: paused
  assert.ok(fs.state().pauses.prediccio.untilWall > ctx.clock.now() + HOUR);
  await ctx.clock.advance(HOUR);
  const restarted = await setup({ fs, clock: ctx.clock });
  await ask(restarted);
  assert.equal(count('observed'), 1);
  assert.equal(count('hourly') + count('daily'), 0);
  await ctx.clock.advance(HOUR + MIN);
  await ask(restarted);
  assert.equal(count('hourly'), 1);
});

test('429 without Retry-After: 15 minutes, doubled', async () => {
  const ctx = await setup({ handler: only('observed', () => apiError(429, 'Too Many Requests')) });
  await assert.rejects(ask(ctx), /HTTP 429/);
  // Only the XEMA plan pauses: the forecasts are still read.
  assert.equal(count('hourly'), 1);
  assert.equal(count('daily'), 1);
  await ctx.clock.advance(16 * MIN);
  await assert.rejects(ask(ctx), /HTTP 429/);
  assert.equal(count('observed'), 2);
  await ctx.clock.advance(16 * MIN);
  await assert.rejects(ask(ctx));
  assert.equal(count('observed'), 2); // now 30 minutes
});

test('a 5xx on the daily forecast holds it alone, doubling; the weather answers', async () => {
  const ctx = await setup({ handler: only('daily', () => apiError(500, 'Internal')) });
  const weather = await ask(ctx);
  assert.ok(!('days' in weather));
  await ctx.clock.advance(30 * 1000);
  await ask(ctx);
  assert.equal(count('daily'), 1);
  await ctx.clock.advance(MIN);
  await ask(ctx);
  assert.equal(count('daily'), 2);
  await ctx.clock.advance(MIN + 1000);
  await ask(ctx);
  assert.equal(count('daily'), 2); // 2 minutes now
  assert.equal(count('observed'), 1);
});

test('a 5xx on the station holds it alone: the forecasts are still read', async () => {
  const ctx = await setup({ handler: only('observed', () => apiError(503, 'x')) });
  await assert.rejects(ask(ctx), /HTTP 503/);
  assert.equal(count('hourly'), 1);
  assert.equal(count('daily'), 1);
  assert.equal(ctx.fs.state().pauses.xema, undefined);
});

test('an observation older than 2 hours is never served', async () => {
  const ctx = await setup({
    handler: only('observed', (call) => json(observedBody(call.nowMs, { lastAgo: 3 * HOUR }))),
  });
  await assert.rejects(ask(ctx), /2 hours/);
  // A good copy ages out too.
  ctx.state.handler = meteocat;
  await ctx.clock.advance(HOUR);
  await ask(ctx);
  ctx.state.handler = only('observed', () => apiError(500, 'x'));
  await ctx.clock.advance(2 * HOUR + MIN);
  await assert.rejects(ask(ctx));
});

test('a reading marked invalid, missing or text is left out, never 0', async () => {
  const patch = (body) => {
    const vars = body[0].variables;
    vars.find((v) => v.codi === 33).lectures.at(-1).estat = 'N';
    vars.find((v) => v.codi === 33).lectures.splice(0, vars[1].lectures.length - 1);
    vars.find((v) => v.codi === 30).lectures.at(-1).valor = '';
    vars.find((v) => v.codi === 30).lectures.splice(0, vars[3].lectures.length - 1);
    vars.find((v) => v.codi === 31).lectures.at(-1).valor = null;
    vars.find((v) => v.codi === 31).lectures.splice(0, vars[4].lectures.length - 1);
    return body;
  };
  const ctx = await setup({
    handler: only('observed', (call) => json(observedBody(call.nowMs, { patch }))),
  });
  const weather = await ask(ctx);
  assert.ok(!('humidity' in weather));
  assert.ok(!('wind_speed' in weather));
  assert.ok(!('wind_direction' in weather));
});

test('monthly budget: reached = no request of the plan; the month change frees it', async () => {
  const clock = testClock({ start: Date.parse('2026-11-30T21:00:00Z') });
  const ctx = await setup({ clock, config: { ...CONFIG, xema_budget: 20, hourly: false } });
  // Twenty requests used already this month (by an earlier run).
  ctx.app.state.counts.xema.n = 20;
  await assert.rejects(ask(ctx), /Monthly budget of XEMA/);
  assert.equal(count('observed'), 0);
  await clock.advance(3 * HOUR + MIN); // 1 December, 00:01 UTC
  await ask(ctx);
  assert.equal(count('observed'), 1);
  assert.equal(ctx.fs.state().counts.xema.month, '2026-12');
});

test('a clock set back never resets the count; the quota told by Meteocat lowers it', async () => {
  const ctx = await setup({
    handler: only('quotas', () => json(quotasBody({ xema: 750, used: 745 }))),
  });
  // 750 - 745 = 5 left, minus the margin of 3: two requests of XEMA.
  await ask(ctx);
  assert.equal(ctx.app.state.counts.xema.remote.left, 5);
  assert.equal(count('observed'), 1); // stations + 1 observation = 2
  await ctx.clock.advance(2 * HOUR + MIN);
  await assert.rejects(ask(ctx), /Monthly budget/);
  assert.equal(count('observed'), 1);
  // Our own count is never lowered by Meteocat, nor reset by a clock set back.
  const own = ctx.app.state.counts.xema.n;
  ctx.clock.jumpWall(-40 * 86_400_000);
  await ctx.clock.advance(7 * HOUR);
  await ask(ctx).catch(() => {});
  assert.equal(ctx.app.state.counts.xema.month, '2026-11');
  assert.ok(ctx.app.state.counts.xema.n >= own);
});

test('the quota is spread over the month: after the burst, requests wait', async () => {
  const clock = testClock({ start: Date.parse('2026-11-01T00:30:00Z') });
  const ctx = await setup({ clock, config: { ...CONFIG, refresh_minutes: 30, xema_budget: 20 } });
  for (let i = 0; i < 4; i += 1) {
    await ask(ctx).catch(() => {});
    await clock.advance(31 * MIN);
  }
  // 4 requests allowed at once (the stations list is not paced but counted).
  assert.equal(count('observed'), 3);
  await clock.advance(HOUR);
  await assert.rejects(ask(ctx), /spread over the month/);
  assert.equal(count('observed'), 3);
});

test('an unreadable count in /data is never zero: a reserve until the quotas are read', async () => {
  const initial = { salt: 'cd'.repeat(16), counts: { xema: 'garbage' } };
  const ctx = await setup({ initial, handler: only('quotas', () => apiError(500, 'x')) });
  await ask(ctx); // stations + observed = the 2 of the reserve
  await ctx.clock.advance(2 * HOUR + MIN);
  await assert.rejects(ask(ctx), /could not be read/);
  assert.equal(count('observed'), 1);
  // The quotas come back: the reserve is lifted.
  ctx.state.handler = meteocat;
  await ctx.clock.advance(6 * HOUR);
  await ask(ctx);
  assert.equal(count('observed'), 2);
});

test('/data unreadable: nothing sent, read again; slow /data never holds a request', async () => {
  const fs = memoryFs();
  fs.broken = true;
  const ctx = await setup({ fs });
  await assert.rejects(ask(ctx), /unreadable/);
  assert.equal(fake.calls.length, 0);
  fs.broken = false;
  await ctx.clock.advance(10_000);
  await ask(ctx);
  assert.ok(fake.calls.length > 0);
  const slowFs = memoryFs();
  slowFs.slow = true;
  const slow = await setup({ fs: slowFs });
  const started = slow.clock.monotonic();
  await assert.rejects(ask(slow), /unreadable/);
  assert.ok(slow.clock.monotonic() - started < 13_000);
});

test('/data not writable: nothing sent before a first write succeeds', async () => {
  const fs = memoryFs();
  fs.failWrites = true;
  const ctx = await setup({ fs });
  await assert.rejects(ask(ctx), /cannot be written/);
  assert.deepEqual(routes(), ['quotas']); // the quotas are counted in no plan
  assert.match((await status(ctx.gladys)).message.en, /cannot be written/);
});

test('getConfig failing in connected: retried, spaced, then the integration starts', async () => {
  const ctx = await setup({ autoStart: false });
  let fails = 1;
  const real = ctx.gladys.getConfig.bind(ctx.gladys);
  ctx.gladys.getConfig = async () => {
    if (fails-- > 0) throw new Error('down');
    return real();
  };
  await ctx.app.onConnected();
  assert.match((await status(ctx.gladys)).message.en, /could not be read/);
  await ctx.clock.advance(5_000);
  await ctx.clock.settle(20);
  assert.match((await status(ctx.gladys)).message.en, /Ready/);
});

test('an answer too large or late holds the item, never a refusal', async () => {
  const ctx = await setup({
    handler: only('observed', () => json({ big: 'x'.repeat(1_100_000) })),
  });
  await assert.rejects(ask(ctx), /too large/);
  assert.equal(ctx.fs.state().refused, null);
  // A request that ends on its timeout (AbortSignal.timeout runs on real,
  // unreferenced timers: simulated here).
  ctx.state.handler = only('observed', () => {
    throw Object.assign(new Error('aborted'), { name: 'TimeoutError' });
  });
  await ctx.clock.advance(2 * MIN);
  await assert.rejects(ask(ctx), /timeout/);
});

test('stop() ends a spacing wait: nothing leaves after it', async () => {
  const ctx = await setup();
  const pending = ctx.gladys.fake.weatherGet(REQUEST).catch((e) => e);
  await ctx.clock.advance(100);
  const before = fake.calls.length;
  await drive(ctx.clock, ctx.app.stop(), { total: 5_000 });
  await ctx.clock.advance(20_000);
  await pending;
  assert.equal(fake.calls.length, before);
});

test('the key, the client name and the coordinates never reach a log, the status or /data', async () => {
  const ctx = await setup({ handler: only('daily', () => apiError(403)) });
  await ask(ctx);
  const all = everything(ctx);
  assert.ok(!all.includes(KEY));
  assert.ok(!all.includes('Client de prova'));
  assert.ok(!all.includes('41.3851'));
});

// --- review r1 ----------------------------------------------------------------

test('r1 I1: a request with less than 5 s left leaves (whole timeout); only a sent one is counted', async (t) => {
  const timeouts = [];
  const real = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    timeouts.push(ms);
    return real(ms);
  });
  // The quotas and the municipalities answer in 4.9 s: the stations list
  // leaves with about 3.2 s left of the 13 s (a fractional time on this clock).
  const clock = testClock();
  const slow = new Set(['quotas', 'municipalities']);
  const ctx = await setup({
    clock,
    handler: (call) =>
      slow.has(routeOf(call.url))
        ? new Promise((resolve) => clock.timers.setTimeout(() => resolve(meteocat(call)), 4_900))
        : meteocat(call),
  });
  await ask(ctx).catch(() => {});
  assert.equal(count('stations'), 1);
  assert.equal(count('symbols'), 1);
  assert.ok(timeouts.some((ms) => ms < 5_000));
  for (const ms of timeouts) assert.ok(Number.isInteger(ms), `timeout ${ms}`);
  assert.equal(ctx.app.state.counts.xema.n, 1);
});

test('r1 I1: a request that cannot be prepared is not counted', async (t) => {
  const ctx = await setup();
  t.mock.method(AbortSignal, 'timeout', () => {
    throw new RangeError('out of range');
  });
  await assert.rejects(ask(ctx), /could not be prepared/);
  assert.equal(fake.calls.length, 0);
  for (const plan of ['xema', 'prediccio', 'referencia']) {
    assert.equal(ctx.app.state.counts[plan].n, 0, plan);
    assert.equal(ctx.fs.state().counts[plan].n, 0, plan);
  }
});

test('r1 I2: one Date a month ahead never resets the count', async () => {
  const clock = testClock({ start: Date.parse('2026-12-28T10:00:00Z') });
  let odd = 1;
  const ctx = await setup({
    clock,
    config: { ...CONFIG, xema_budget: 20, hourly: false },
    handler: (call) => {
      const answer = meteocat(call);
      if (routeOf(call.url) === 'quotas' && odd-- > 0) {
        answer.headers.date = new Date(Date.parse('2027-01-29T10:00:00Z')).toUTCString();
      }
      return answer;
    },
  });
  ctx.app.state.counts.xema.n = 19;
  for (let i = 0; i < 5; i += 1) {
    await ask(ctx).catch(() => {});
    await clock.advance(HOUR + MIN);
  }
  // One request of XEMA left this month: the stations list took it.
  assert.equal(count('stations') + count('observed'), 1);
  assert.equal(ctx.fs.state().counts.xema.month, '2026-12');
  assert.equal(ctx.fs.state().counts.xema.n, 20);
});

test('r1 I2: the Date of an error page (a proxy) is never followed', async () => {
  const clock = testClock({ start: Date.parse('2026-12-28T10:00:00Z') });
  const ctx = await setup({
    clock,
    handler: only('observed', (call) =>
      json(
        { message: 'x' },
        { status: 503, headers: { date: new Date(call.nowMs + 32 * 86_400_000).toUTCString() } },
      ),
    ),
  });
  for (const wait of [0, 61_000, 2 * MIN + 1000, 4 * MIN + 1000, 8 * MIN + 1000, 16 * MIN + 1000]) {
    await clock.advance(wait);
    await ask(ctx).catch(() => {});
  }
  assert.ok(count('observed') >= 5);
  assert.ok(Math.abs(ctx.app.serverNow() - clock.now()) < HOUR);
  assert.equal(ctx.app.state.counts.xema.month, '2026-12');
});

test('r1 I2: Dates far off that agree are followed, the new month is a reserve, never zero', async () => {
  const clock = testClock({ start: Date.parse('2026-12-28T10:00:00Z') });
  const ahead = 32 * 86_400_000;
  const ctx = await setup({
    clock,
    config: { ...CONFIG, xema_budget: 20 },
    handler: (call) => {
      // Meteocat's quotas unreadable: only the Dates of the data decide.
      const answer = routeOf(call.url) === 'quotas' ? apiError(500, 'x') : meteocat(call);
      answer.headers.date = new Date(call.nowMs + ahead).toUTCString();
      return answer;
    },
  });
  ctx.app.state.counts.xema.n = 19;
  await ask(ctx).catch(() => {});
  // Within 10 minutes: not followed yet.
  assert.equal(ctx.app.state.counts.xema.month, '2026-12');
  const before = count('stations') + count('observed');
  for (let i = 0; i < 8; i += 1) {
    await clock.advance(7 * HOUR);
    await ask(ctx).catch(() => {});
  }
  assert.equal(ctx.app.state.counts.xema.month, '2027-01');
  assert.equal(ctx.app.state.counts.xema.suspect, true);
  // The reserve of 2, never the budget of 20.
  assert.equal(count('stations') + count('observed') - before, 2);
  assert.match((await status(ctx.gladys)).message.en, /could not be read/);
});

test('r1 I2: a /data counted in a future month never blocks past the next 1st', async () => {
  const clock = testClock({ start: Date.parse('2026-12-31T20:00:00Z') });
  const initial = {
    salt: 'cd'.repeat(16),
    counts: { xema: { month: '2099-01', n: 20, lastMs: Date.parse('2099-01-02T00:00:00Z') } },
  };
  const ctx = await setup({ clock, initial, config: { ...CONFIG, xema_budget: 20 } });
  await assert.rejects(ask(ctx), /Monthly budget of XEMA/);
  assert.equal(count('observed'), 0);
  await clock.advance(5 * HOUR); // 1 January, 01:00 UTC
  await ask(ctx);
  assert.equal(count('observed'), 1);
  assert.equal(ctx.fs.state().counts.xema.month, '2027-01');
});

test('r1 M1: a 429 or a 5xx on the forecasts shows in the status', async () => {
  const ctx = await setup({ handler: only('hourly', () => apiError(429, 'Too Many Requests')) });
  await ask(ctx);
  const s = await status(ctx.gladys);
  assert.equal(s.connected, true);
  assert.match(s.message.en, /quota of Predicció \(forecasts\) is used up \(HTTP 429\)/);
  assert.match(s.message.fr, /Predicció \(prévisions\)/);
  const other = await setup({ handler: only('daily', () => apiError(500, 'x')) });
  await ask(other);
  const s2 = await status(other.gladys);
  assert.equal(s2.connected, true);
  assert.match(s2.message.en, /did not answer properly \(HTTP 500\): asked again in 1 min/);
});

test('r1 M2: the quota reads are capped per 24 hours, across a restart', async () => {
  const fs = memoryFs();
  const ctx = await setup({ fs });
  for (let i = 0; i < 24; i += 1) {
    const ack = await drive(ctx.clock, ctx.gladys.fake.action(ACTIONS.TEST));
    assert.match(JSON.stringify(ack), /accepted/);
    await ctx.clock.advance(31_000);
  }
  assert.equal(count('quotas'), 24);
  const capped = await drive(ctx.clock, ctx.gladys.fake.action(ACTIONS.TEST));
  assert.match(JSON.stringify(capped), /24 times in 24 hours/);
  // Automatic reads wait too; the weather still answers.
  ctx.app.lastQuota = -Infinity;
  await ask(ctx);
  assert.equal(count('quotas'), 24);
  await drive(ctx.clock, ctx.app.stop(), { total: 5_000 });
  const restarted = await setup({ fs, clock: ctx.clock });
  await ctx.clock.advance(31_000);
  const again = await drive(ctx.clock, restarted.gladys.fake.action(ACTIONS.TEST));
  assert.match(JSON.stringify(again), /24 times in 24 hours/);
  await ctx.clock.advance(24 * HOUR);
  const later = await drive(ctx.clock, restarted.gladys.fake.action(ACTIONS.TEST));
  assert.match(JSON.stringify(later), /accepted/);
});

test('r1 M4: two points asked at once read the quotas, the lists and the data once', async () => {
  const ctx = await setup();
  const near = { ...REQUEST, latitude: REQUEST.latitude + 0.002 };
  const [a, b] = await drive(
    ctx.clock,
    Promise.all([ctx.gladys.fake.weatherGet(REQUEST), ctx.gladys.fake.weatherGet(near)]),
  );
  assert.equal(a.success, true);
  assert.equal(b.success, true);
  for (const name of [
    'quotas',
    'municipalities',
    'stations',
    'symbols',
    'observed',
    'hourly',
    'daily',
  ]) {
    assert.equal(count(name), 1, name);
  }
});

test('r1 M5: a corrupt /data is never a stop for good: a reserve, then a good file', async () => {
  const fs = memoryFs();
  fs.files.set('/data/state.json', '{"counts": {"xema": {"month": "2026-11", "n": 7');
  const ctx = await setup({ fs, handler: only('quotas', () => apiError(500, 'x')) });
  await assert.rejects(ask(ctx), /unreadable/);
  assert.equal(fake.calls.length, 0);
  await ctx.clock.advance(30_000);
  await ask(ctx); // stations + observed: the reserve of 2
  assert.equal(count('observed'), 1);
  assert.equal(fs.state().counts.xema.suspect, true);
  await ctx.clock.advance(2 * HOUR + MIN);
  await assert.rejects(ask(ctx), /could not be read/);
  assert.equal(count('observed'), 1);
  // A /data that only fails to read (I/O) never starts again on its own.
  const io = memoryFs();
  io.broken = true;
  const other = await setup({ fs: io });
  await other.clock.advance(60_000);
  await assert.rejects(ask(other), /unreadable/);
  assert.equal(fake.calls.length, 0);
});
