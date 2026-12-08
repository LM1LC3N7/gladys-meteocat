# Catalonia weather (Meteocat) for Gladys

**Unofficial** integration, not affiliated with nor endorsed by the Servei Meteorològic de Catalunya. Meteocat
and its logo are trademarks of the Servei Meteorològic de Catalunya; this integration is unofficial, not
affiliated with nor approved by the Servei Meteorològic de Catalunya. Its logo is not used: the legal notice of
meteo.cat forbids any use of its logos without authorisation.

It makes Meteocat the weather provider of Gladys for a house in Catalonia:

- the **current conditions**: the last reading of the nearest automatic station of the XEMA network
  (temperature, humidity, wind, gust; pressure only for a station under 100 m, the widget expects sea-level
  pressure); the sky comes from the hourly forecast of that hour (stations do not observe it);
- the **hourly forecast** (next 24 hours kept by Gladys) and the **8-day forecast** of your municipality.

Data: Servei Meteorològic de Catalunya (Meteocat), through its official API
(<https://apidocs.meteocat.gencat.cat>). The status of the integration shows the source and the time of the
observation, as the conditions of use ask.

> Never tested with a real Meteocat key: written from the official API documentation and checked against fake
> servers built from it. Please report what you see with a real key.

## 1. Get a key ("Accés ciutadà")

1. Fill in the form at <https://apidocs.meteocat.gencat.cat/documentacio/acces-ciutada-i-administracio/>
   (name, NIF, e-mail, reason; choose the plans **Dades de la XEMA** and **Dades de Predicció**).
2. Meteocat answers within 7 days with the key and the steps to activate it.

The citizen access is free and for **personal use**: the data must not be passed on to third parties, nor
altered, and the source must be cited. Gladys shows the data to you only.

## 2. Configure

| Field                                  | What it does                                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------------------------------ |
| API key                                | The key of the e-mail. Kept by Gladys in its database, never shown again, sent only to Meteocat. |
| Municipality code (optional)           | Empty: the municipality nearest to the house (25 km at most). Otherwise its INE code (`080193`). |
| XEMA station code (optional)           | Empty: the operating station nearest to the house (30 km at most). Otherwise its code (`X4`).    |
| Observation interval (minutes)         | 30 to 360, 60 by default: the station is read at most once per interval.                         |
| Hourly forecast                        | On by default: read at most every 6 hours (Meteocat updates it about 5:00 and 17:00).            |
| XEMA budget / Predicció budget (month) | Requests allowed per calendar month in each plan (800 and 200 by default).                       |

The 8-day forecast is read at most every 12 hours (updated once a day from 8:00). The lists of municipalities
and stations and the sky symbols are read once a month.

The house must have coordinates in Gladys (Settings, Houses). A house outside Catalonia gets no answer from
this integration: Gladys uses its next weather provider.

## 3. Quotas

Meteocat counts the requests of each plan per calendar month (back to full on the 1st at 00:00 UTC). The
integration:

- reads the quotas of the key (`/quotes/v1/consum-actual`, counted in no plan) at start, every 6 hours and
  after a 403 or a 429; the limit of a plan is the lower of your budget and what Meteocat says is left
  (minus 3, its count lags a few minutes);
- spreads each plan over the month: at any time, at most the share of the month elapsed plus 4 requests;
- counts each request in `/data` before it leaves; one request at a time, 1.1 s apart;
- after a 429, pauses that plan only (`Retry-After`, else 15 minutes doubled, 6 hours at most).

One house, default settings: about 745 XEMA and 190 Predicció requests a month.

## 4. What it does on errors

| Case                                                                                   | Behaviour                                                                                             |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 403 "Forbidden" on a forecast or the station                                           | That plan is not in your key: not asked for 24 hours; the rest still answers.                         |
| 403 "Forbidden" on the quotas (twice) **and** on a data request, no success in between | The key is refused: nothing more is sent with it until you save another key or press "Test Meteocat". |
| 403 page that is not Meteocat's (proxy)                                                | Never a refusal: that request waits (one interval, 10 min for a list).                                |
| 5xx, no answer, an answer over 1 MB, unreadable                                        | That data set of that place waits 60 s, doubled up to 1 hour; nothing else is paused.                 |
| Observation older than 2 hours                                                         | Not shown as the weather now: Gladys uses its next provider.                                          |
| `/data` unreadable                                                                     | Nothing is sent; read again every 10 s.                                                               |
| `/data` not writable                                                                   | Nothing is sent before a first write succeeds; then 2 requests per 25 hours at most.                  |
| Count of the month unreadable in `/data`                                               | 2 requests per plan until Meteocat tells the quota left.                                              |

A value missing, marked invalid by the quality control of Meteocat (state "N") or not a number is left out,
never sent as 0.

## 5. The "Test Meteocat" button

Reads the quotas of the key (a request counted in no plan): says whether Meteocat accepts it and how many
requests are left this month in each plan. A success lifts a refusal. Once per 30 seconds at most.

## 6. Privacy

The key travels only in the `x-api-key` header to `api.meteo.cat`, never in an address nor a log. Meteocat
receives the station and municipality codes, never the coordinates of the house. `/data/state.json` keeps the
counts, the public lists and the last answers under salted hashes, no key and no coordinates.
