# TODO

## Decisions

- **Logo (2026-12-08)**: none. The legal notice of meteo.cat reserves "les marques, noms, logotips" of the
  SMC and the Generalitat and calls any unauthorised use an infringement; the API conditions ask to respect
  the industrial property and image rights of the SMC. Cover without logo, trademark notice in the docs,
  README and THIRD_PARTY_NOTICES.
- **Name**: repository `gladys-meteocat` (chosen by Louis); displayed name "Catalonia weather (Meteocat)"
  (28 characters), descriptive first, the source named as the conditions ask ("citar la font").
- **Terms (2026-12-08)**: apidocs.meteocat.gencat.cat, "Accés ciutadà i administració": free, personal use,
  key by form (name, NIF, reason, plans), answer within 7 days; conditions: no other purpose than the one
  stated, content not altered, no diffusion to third parties, source cited. The API is alive (403 without a
  key) and still takes new clients. Each user asks for their own key; Gladys shows the data to them only;
  the status cites the source and the time of the observation (legal notice: source and date of update).
- Version 0.1.0 set by hand (package.json, lock, manifest, `docker_image`); the User-Agent reads it from
  package.json. SDK `^0.16.1` (latest on npm on 2026-12-08). Manifest: `gladys_version` `>=5.3.0` with
  `countries: ["ES"]`, category `environment`, no `keywords`.
- Type `weather` like gladys-weatherbit (neighbour): one call at a time, 1.1 s apart, `/data`, refusal marks,
  write reserve, /data re-read every 10 s are taken from it.
- No reference client: written from the official documentation only (no licence to check).
- **Quotas**: monthly per plan, back on the 1st at 00:00 UTC (apidocs "Consums"), numbers not published for
  the citizen plan. So: user budgets per plan (XEMA 800, Predicció 200 by default, Referència fixed at 30),
  the quota read from `/quotes/v1/consum-actual` lowers the limit (left minus 3), the own count is never
  lowered by Meteocat (it counts the other applications of the key too) except after an unreadable count,
  where the whole-key count replaces it. Month taken from the server `Date` (+ monotonic), never back.
  Pace: share of the month elapsed + 4 (a start or the 1st is not held back). The lists are counted, not
  paced.
- **Refusal of the key**: AWS answers 403 `{"message":"Forbidden"}` both for a bad key and for a plan the key
  lacks. Refused only after "Forbidden" on the quotas twice in a row **and** on a data request, with no 200
  between; a data "Forbidden" alone holds that plan 24 h and asks the quotas again. `/data` keeps two 8-bit
  marks with different labels; while running, the full hash in memory decides (a new key always tried).
- 403 "Missing Authentication Token" = no such resource (doc): "no data here", never a refusal.
- 500 is documented as "data not available" too: a 5xx holds only that data set of that place (60 s doubled
  to 1 h), never the plan. Only a 429 pauses a plan.
- **Current conditions** = XEMA readings: T (32), HR (33), P (34), VV10 (30), DV10 (31), VVx10 (50); the last
  reading not marked "N", dated at the end of its period; a variable more than 1 h from the temperature is
  left out. Pressure only for a station ≤ 100 m (station pressure, the widget expects sea level; never
  converted). The sky = the forecast hour holding the observation (stations do not observe it). Day of the
  file = UTC day of (now - 1 h).
- Hourly precipitation not published: the documentation example looks cumulative (60.5, 62.4 mm), unclear.
- Sky codes mapped from the names of `/referencia/v1/simbols` (group "cel"), read once a month: the codes are
  not listed in the documentation; a name not recognised gives `unknown`.
- Nearest municipality within 25 km, nearest operating station within 30 km (lists read once a month, kept in
  `/data`); outside Catalonia: an error, Gladys uses its next provider. Copies keyed by salted hashes of the
  codes.
- Forecast days dated at local noon Europe/Madrid.
- **Review r1 (2026-12-08)**: the time left of a request is a whole number of ms (`AbortSignal.timeout`), a
  request that could not be prepared is taken back from the count. The server time follows only the `Date` of
  a 2xx, within a day of the time expected, else once a second 2xx agrees 10 minutes later; a count moves to
  the next month cleanly only when the time runs on (less than a day since the last time it saw), any other
  move gives a reserve of 2 until the quotas (`lastMs` in /data); a month far in the future comes back to now
  with its count kept. A plan missing from consum-actual is no longer held (its own budget, the 403 of its
  data decides; said in the status). Quota reads capped at 24 per 24 hours (persisted). A quota answer
  without `consultesRestants` keeps the limit read before. Two points at once share the reads in flight.
  /data whose content is not a state (3 reads in a row) starts again from unknown counts (reserve of 2), the
  refusal marks and pauses are lost then. The wiring lives in `src/wire.js`, tested on the fake Gladys.

## Before announcing

- [ ] Test with a real key (Accés ciutadà) on a real Gladys 5.3: widget, assistant, test button, requests per
      month.
- [ ] Turn on "Private vulnerability reporting" (SECURITY.md points there).
- [ ] Add the `gladys-assistant-integration` topic to publish in the store.

## To confirm with a real key

- [ ] The quota numbers of the citizen plans, and whether `/quotes/v1/consum-actual` is in every key and
      counted in no plan (assumed from the documentation example, plan "Quotes" without a maximum).
- [ ] The plan names in consum-actual ("XEMA ...", "Predicció ...", "Referencia ...": matched by prefix).
- [ ] The XEMA variable codes (32, 33, 34, 30, 31, 50) and units on a real station day file.
- [ ] `estatCel` codes of the forecasts = codes of the "cel" group of `/simbols`.
- [ ] Whether the hourly `precipitacio` is per hour or cumulative; the unit of `velVent` (km/h per the doc).
- [ ] Whether a 429 carries `Retry-After`.

## Ideas

- Weather alerts (SMP, Situació Meteorològica de Perill) when the pivot alerts are worth one more request.
- UV index (`/pronostic/v1/uvi/{municipality}`); `is_day` from the sun position.

## Next patch

Review r2 minors: redundant condition in budget.js roll, unrecognised plan names or a >1-day stop across the 1st keep the 2-call reserve until next month, document that a corrupted /data loses the 429 pause.
