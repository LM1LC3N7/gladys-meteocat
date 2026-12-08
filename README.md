# gladys-meteocat

**Unofficial** [Gladys Assistant](https://gladysassistant.com) integration (type `weather`) that makes the
**Servei Meteorològic de Catalunya** (Meteocat) the weather provider of Gladys for a house in Catalonia: the
last observation of the nearest XEMA station, the hourly (next 24 h kept by Gladys) and 8-day forecasts of the municipality, from
the official [Meteocat API](https://apidocs.meteocat.gencat.cat) with **your own free key** ("Accés ciutadà",
personal use). Not affiliated with the Servei Meteorològic de Catalunya.

> Never tested with a real Meteocat key: written from the official API documentation and checked against fake
> servers built from it.

- User guide: [English](docs/en.md) · [Français](docs/fr.md)
- Meteocat counts monthly quotas per plan. The integration reads them (`/quotes/v1/consum-actual`), counts each
  request in `/data` before it leaves, keeps under the lower of its budget and the quota left, and spreads
  each plan over the month. One house: about 745 XEMA and 190 Predicció requests a month.
- Data: Servei Meteorològic de Catalunya, for personal use only (no redistribution, source cited: the status
  shows it with the time of the observation).
- Meteocat and its logo are trademarks of the Servei Meteorològic de Catalunya; unofficial integration, not
  affiliated with nor approved by the Servei Meteorològic de Catalunya. The logo is not used (legal notice of
  meteo.cat).

## How it works

|                              |                                                                                                                                                      |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gladys asks (`onWeatherGet`) | quotas when due, the nearest municipality and station (lists read once a month), then the station, the hourly and the 8-day forecast when due        |
| Pace                         | one request at a time, 1.1 s apart; each counted in `/data` before it leaves (per plan, per calendar month UTC, month of the server `Date`)          |
| Quotas                       | limit = lower of the user budget and the quota left (minus 3); spread over the month (share elapsed + 4)                                             |
| 403 "Forbidden"              | on data: that plan held 24 h; the key refused only after 403 on the quotas (twice) **and** on data with no 200 between (two salted marks in `/data`) |
| 429 / errors                 | 429: that plan paused (`Retry-After`, else 15 min doubled, 6 h max); 5xx, network, unreadable: that item waits 60 s doubled up to 1 h                |
| `/data/state.json`           | counts, pauses, holds, refused marks, public lists, last answers under salted hashes (no key, no coordinates)                                        |
| Test button                  | one read of the quotas (counted in no plan); lifts a refusal on success; once per 30 s                                                               |

## Development

```bash
npm install
npm test             # node --test (the SDK's fake Gladys, a fake Meteocat, a clock that advances)
npm run lint
npm run format:check
npm run audit
node scripts/mutants.mjs   # mutation check of the guards (not in the CI)
node scripts/cover.mjs cover.png
```

Code layout and rules: [CLAUDE.md](CLAUDE.md). Changes: [CHANGELOG.md](CHANGELOG.md). Open points:
[TODO.md](TODO.md). Security: [SECURITY.md](SECURITY.md).

## License

Apache-2.0, see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
