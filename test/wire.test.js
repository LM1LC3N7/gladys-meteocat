// -----------------------------------------------------------------------------
// src/wire.js: the wiring of index.js, run against the SDK's fake Gladys
// (review r1, I3): `connected` reads the configuration (and retries it),
// `configUpdated` restarts then asks Gladys for a weather refresh, the
// shutdown stops the app, `disconnected` cancels a pending retry, the weather
// and the test button reach the app.
// -----------------------------------------------------------------------------

import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { MeteocatApp } from '../src/app.js';
import { ACTIONS } from '../src/constants.js';
import { Store } from '../src/store.js';
import { launch } from '../src/wire.js';
import { testClock } from './helpers/clock.js';
import {
  CONFIG,
  HOME,
  REQUEST,
  installFetch,
  memoryFs,
  memoryLogger,
  meteocat,
} from './helpers/fixtures.js';

let fake;
afterEach(() => fake?.restore());

async function wired({ config = CONFIG } = {}) {
  const clock = testClock();
  fake = installFetch(meteocat, clock);
  const gladys = createFakeGladys({ selector: 'meteocat', config, houses: [HOME] });
  const logger = memoryLogger();
  const app = new MeteocatApp({
    gladys,
    logger,
    now: clock.now,
    monotonic: clock.monotonic,
    timers: clock.timers,
    store: new Store({ fs: memoryFs() }),
  });
  // The fake's connect() reads the configuration itself, then the app does.
  let getConfigCalls = 0;
  const failOn = new Set();
  const real = gladys.getConfig.bind(gladys);
  gladys.getConfig = async () => {
    getConfigCalls += 1;
    if (failOn.has(getConfigCalls)) throw new Error('down');
    return real();
  };
  return {
    app,
    gladys,
    clock,
    getConfigCalls: () => getConfigCalls,
    failOn,
  };
}

/** Run `promise` while the clock moves. */
async function drive(clock, promise, total = 30_000) {
  let done = false;
  const result = promise.finally(() => {
    done = true;
  });
  for (let t = 0; t < total && !done; t += 100) await clock.advance(100);
  return result;
}

test('the wiring of index.js: connected reads the configuration, the weather and the button reach the app', async () => {
  const w = await wired();
  await launch(w.gladys, w.app, memoryLogger());
  await w.clock.settle(20);
  assert.equal(w.getConfigCalls(), 2); // the SDK's, then the app's
  assert.match(w.gladys.fake.connectionStatus.message.en, /Ready/);
  const ack = await drive(w.clock, w.gladys.fake.weatherGet(REQUEST));
  assert.equal(ack.success, true);
  assert.equal(typeof ack.data.weather.temperature, 'number');
  const test = await drive(w.clock, w.gladys.fake.action(ACTIONS.TEST));
  assert.match(JSON.stringify(test), /accepted/);
  await drive(w.clock, w.gladys.fake.shutdown(), 5_000);
});

test('the wiring of index.js: configUpdated restarts the app, then asks for a weather refresh', async () => {
  const w = await wired({ config: {} });
  await launch(w.gladys, w.app, memoryLogger());
  await w.clock.settle(20);
  assert.match(w.gladys.fake.connectionStatus.message.en, /API key/);
  assert.equal(w.gladys.fake.weatherRefreshes, 0);
  await drive(w.clock, w.gladys.fake.configUpdated(CONFIG), 5_000);
  assert.equal(w.app.config.value?.apiKey, CONFIG.api_key);
  assert.equal(w.gladys.fake.weatherRefreshes, 1);
  await w.clock.settle(20);
  assert.match(w.gladys.fake.connectionStatus.message.en, /Ready/);
  await drive(w.clock, w.gladys.fake.shutdown(), 5_000);
});

test('the wiring of index.js: the shutdown stops the app; nothing leaves after it', async () => {
  const w = await wired();
  await launch(w.gladys, w.app, memoryLogger());
  await w.clock.settle(20);
  await drive(w.clock, w.gladys.fake.shutdown(), 5_000);
  assert.equal(w.app.closed, true);
  assert.ok(w.app.stopping);
  await assert.rejects(w.app.getWeather({ latitude: 41.38, longitude: 2.17 }));
  assert.equal(fake.calls.length, 0);
});

test('the wiring of index.js: disconnected cancels the pending retry of getConfig', async () => {
  const w = await wired();
  w.failOn.add(2); // the app's read fails once
  await launch(w.gladys, w.app, memoryLogger());
  await w.clock.settle(20);
  assert.equal(w.getConfigCalls(), 2);
  assert.match(w.gladys.fake.connectionStatus.message.en, /could not be read/);
  await w.gladys.disconnect();
  await w.clock.advance(60_000);
  await w.clock.settle(20);
  assert.equal(w.getConfigCalls(), 2);
  // Connected again: read at once, and it starts.
  await w.gladys.connect();
  await w.clock.settle(20);
  assert.equal(w.getConfigCalls(), 4);
  assert.match(w.gladys.fake.connectionStatus.message.en, /Ready/);
  await drive(w.clock, w.gladys.fake.shutdown(), 5_000);
});
