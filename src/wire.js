// -----------------------------------------------------------------------------
// The wiring of the SDK events to the MeteocatApp (review r1, I3). index.js
// only builds the objects and calls `launch()`; the wiring lives here so the
// tests run it against the SDK's fake Gladys. Every handler is registered
// BEFORE connect().
// -----------------------------------------------------------------------------

import { ACTIONS } from './constants.js';

/** Register every handler of the integration on `gladys`. */
export function wire(gladys, app, logger) {
  // --- Weather provider (manifest type "weather") --------------------------------
  // Answered under 15 s: from the copies of the location, after the calls due.
  gladys.onWeatherGet((options) => app.getWeather(options));

  // --- Configuration screen button ----------------------------------------------
  gladys.onAction(ACTIONS.TEST, () => app.testConnection());

  // --- Configuration changed by the user ------------------------------------------
  gladys.onConfigUpdated(async (config) => {
    logger.info('Configuration updated: restarting');
    await app.start(config);
    gladys.requestWeatherRefresh();
  });

  // --- Connection lifecycle ---------------------------------------------------------
  gladys.on('connected', () => app.onConnected());
  gladys.on('disconnected', () => app.onDisconnected());
  gladys.handleShutdown(() => app.stop());
}

/** Wire, then connect (resolves once connected). */
export function launch(gladys, app, logger) {
  wire(gladys, app, logger);
  logger.info('Starting the Meteocat integration...');
  return gladys.connect();
}
