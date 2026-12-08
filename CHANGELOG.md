# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

## [Unreleased]

## [0.1.1] - 2026-12-08

### Added

- Meteocat (Servei Meteorològic de Catalunya) as the weather provider of
  Gladys for a house in Catalonia: the last observation of the nearest XEMA
  station, the hourly and 8-day forecasts of the nearest municipality (or the
  configured codes), in metric or US units, with the user's own key.
- Monthly counts per plan (XEMA, Predicció, Referència) in `/data`, the quotas
  read from Meteocat, each plan spread over the month; 429 pauses its plan
  only; a plan the key lacks is held 24 hours.
- "Test Meteocat": reads the quotas of the key (counted in no plan).

[Unreleased]: https://github.com/LM1LC3N7/gladys-meteocat/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/LM1LC3N7/gladys-meteocat/releases/tag/v0.1.1
