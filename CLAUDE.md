# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for
human contributors.

## What this is

A Gladys Assistant **external integration** of type `weather`: a Node.js
service (Node 22+, ESM, no build step) in its own sandboxed Docker container,
talking to Gladys through `@gladysassistant/integration-sdk` (v0.16). It
answers `onWeatherGet` with the pivot weather format, from the **Meteocat API**
(Servei Meteorològic de Catalunya), with the user's own key. Unofficial: not
affiliated with the SMC. No devices, no states.

## Commands

```bash
npm install
npm test                 # node --test --test-timeout=60000
npm run lint
npm run format:check
npm run audit            # npm audit --omit=dev
node scripts/mutants.mjs # mutants of scripts/mutants.json, one at a time (use memcap)
```

## Architecture

```
index.js            SDK wiring only (handlers registered before connect())
src/app.js          MeteocatApp: quotas, lists, copies per station and
                    municipality, one call at a time, monthly counts, pauses
                    per plan, holds per item, refusal, /data, status, test
src/budget.js       monthly count of one plan, quota told, pace (pure)
src/config.js       config_schema normalized (invalid fields named, never echoed)
src/meteocat.js     URLs, Retry-After, error envelope, quotas (pure)
src/pivot.js        answers -> trimmed snapshots -> pivot weather, units (pure)
src/conditions.js   sky symbol names -> pivot conditions (pure)
src/geo.js          nearest municipality or station (pure)
src/store.js        /data/state.json: read (missing = empty, unreadable = error),
                    one write queue, atomic rename
src/http.js         the only network access: x-api-key header, timeout, no
                    redirect, size cap
src/i18n.js         runtime texts (en/fr)
test/helpers/       clock that advances, fake fetch, memory /data, keys built at run time
```

## Rules

- The key travels in the `x-api-key` header only: never in a URL, a log, a
  status, an error or `/data`. Test keys are built at run time.
- Decisions (copy ages, pauses, spacing, holds) use the injected `monotonic`
  clock; the month of the quotas follows the server `Date` header; the wall
  clock only dates `/data` and drops past hours and days.
- One call at a time, never two within `CALL_GAP`; a wait is cut by `stop()`.
- Every counted call is written before it leaves. `/data` unreadable or slow
  = no call; an unreadable count = 2 calls per plan until the quotas are read;
  a write that fails or takes over 1 s = no call until a write succeeded in
  this process, then 2 calls per 25 h.
- A 429 pauses its plan only; a 5xx, a network error or an unreadable answer
  holds only that data set of that place.
- "Forbidden" is a refusal of the key only on the quotas (twice) and on data,
  with no success between; otherwise the plan is held 24 h.
- An unknown value stays out of the answer, never 0; an observation older
  than 2 hours is never served.
- Unit tests for every change; `npm run format:check`, `lint`, `test` before
  a commit. Update `docs/`, `README.md`, `TODO.md` and `CHANGELOG.md` with it.
