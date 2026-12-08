// -----------------------------------------------------------------------------
// Entry point: builds the SDK object and the MeteocatApp (src/app.js), then
// launches them; the wiring of the SDK events lives in src/wire.js, where the
// tests run it against a fake Gladys.
//
// Environment variables provided by the Gladys supervisor, read by the SDK:
// GLADYS_HOST_API_URL, GLADYS_INTEGRATION_TOKEN, GLADYS_INTEGRATION_SELECTOR.
// -----------------------------------------------------------------------------

import { GladysIntegration, logger } from '@gladysassistant/integration-sdk';
import { MeteocatApp } from './src/app.js';
import { launch } from './src/wire.js';

const gladys = new GladysIntegration();

launch(gladys, new MeteocatApp({ gladys }), logger).catch((err) => {
  logger.error('Initial connection failed', err?.message ?? err);
  process.exit(1);
});
