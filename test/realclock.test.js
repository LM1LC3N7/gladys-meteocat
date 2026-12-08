// -----------------------------------------------------------------------------
// Real clock, sped up 20 times: the spacing of the calls and the /data re-read
// period are measured on real timers (late under load, never early), the
// budget goes through /data across restarts with a real wall clock, and
// stop() leaves nothing running.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { MeteocatApp } from '../src/app.js';
import { CALL_GAP } from '../src/constants.js';
import { Store } from '../src/store.js';
import {
  CONFIG,
  REQUEST,
  installFetch,
  memoryFs,
  memoryLogger,
  meteocat,
} from './helpers/fixtures.js';

const SPEED = 20;

function realClock({ startWall = Date.parse('2026-11-11T10:00:00Z') } = {}) {
  const origin = performance.now();
  const live = new Set();
  return {
    live,
    now: () => startWall + (performance.now() - origin) * SPEED,
    monotonic: () => (performance.now() - origin) * SPEED,
    timers: {
      setTimeout(fn, ms) {
        const id = setTimeout(() => {
          live.delete(id);
          fn();
        }, ms / SPEED);
        live.add(id);
        return id;
      },
      clearTimeout(id) {
        live.delete(id);
        clearTimeout(id);
      },
    },
  };
}

async function until(check, label, ms = 10_000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) assert.fail(label());
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function makeApp(t, { fs = memoryFs(), config = CONFIG, startWall } = {}) {
  const clock = realClock({ startWall });
  const gladys = createFakeGladys({ selector: 'meteocat', config });
  const app = new MeteocatApp({
    gladys,
    logger: memoryLogger(),
    now: clock.now,
    monotonic: clock.monotonic,
    timers: clock.timers,
    store: new Store({ fs }),
  });
  t.after(() => app.stop());
  return { app, gladys, clock, fs };
}

test('the calls of one request are spaced by more than 1 s (measured)', async (t) => {
  const { app, gladys, clock } = makeApp(t);
  const fake = installFetch(meteocat, clock);
  t.after(() => fake.restore());
  gladys.onWeatherGet((options) => app.getWeather(options));
  await gladys.connect();
  await app.onConnected();
  const ack = await gladys.fake.weatherGet(REQUEST);
  assert.equal(ack.success, true, ack.error);
  assert.equal(fake.calls.length, 7);
  const gaps = fake.calls.slice(1).map((c, i) => c.at - fake.calls[i].at);
  // The timers of the sped-up clock may fire a few simulated ms early, hence
  // 1 s, not CALL_GAP.
  assert.ok(CALL_GAP > 1_000);
  for (const gap of gaps) assert.ok(gap >= 1_000 && gap < 8_000, `gaps ${gaps}`);
  await app.stop();
  assert.equal(clock.live.size, 0);
});

test('/data unreadable: read again every 10 s (measured), stop leaves no timer', async (t) => {
  const fs = memoryFs();
  fs.broken = true;
  const { app, gladys, clock } = makeApp(t, { fs });
  const reads = [];
  const readFile = fs.readFile;
  fs.readFile = (...args) => {
    reads.push(clock.monotonic());
    return readFile(...args);
  };
  await gladys.connect();
  await app.onConnected();
  await until(
    () => reads.length >= 4,
    () => `only ${reads.length} reads`,
  );
  const gaps = reads.slice(1).map((r, i) => r - reads[i]);
  for (const gap of gaps) {
    assert.ok(gap >= 9_000 && gap <= 25_000, `gaps ${gaps.map(Math.round)}`);
  }
  await app.stop();
  assert.equal(clock.live.size, 0);
  const count = reads.length;
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(reads.length, count);
});

test('the monthly count through /data, real wall clock: a restart never resets it', async (t) => {
  // The smallest XEMA budget, real timers, a wall clock from Date.now().
  const config = { ...CONFIG, xema_budget: 20, hourly: false };
  const fs = memoryFs();
  const fake = installFetch(meteocat);
  t.after(() => fake.restore());
  const start = async (startWall) => {
    const ctx = makeApp(t, { fs, config, startWall });
    ctx.gladys.onWeatherGet((options) => ctx.app.getWeather(options));
    await ctx.gladys.connect();
    await ctx.app.onConnected();
    return ctx;
  };
  const first = await start(Date.now());
  assert.equal((await first.gladys.fake.weatherGet(REQUEST)).success, true);
  const xema = () => fake.calls.filter((c) => c.url.pathname.startsWith('/xema/')).length;
  assert.equal(xema(), 2); // the stations list and one observation
  await first.app.stop();
  assert.equal(first.clock.live.size, 0);

  // Restart: the count is read back, the copy is served without a call.
  const second = await start(first.clock.now());
  assert.equal((await second.gladys.fake.weatherGet(REQUEST)).success, true);
  assert.equal(xema(), 2);
  assert.ok(second.app.state.counts.xema.n >= 2);
  await second.app.stop();
  assert.equal(second.clock.live.size, 0);
});
