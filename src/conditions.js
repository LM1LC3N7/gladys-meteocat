// -----------------------------------------------------------------------------
// The sky symbols of Meteocat -> the pivot conditions of Gladys (pure).
//
// Meteocat publishes its symbols at /referencia/v1/simbols (group "cel": a
// code and a Catalan name each). The codes are not listed in the
// documentation, so they are matched from their names, read once a month:
// a name not recognised gives `unknown`, never a guess.
// -----------------------------------------------------------------------------

import { WEATHER_CONDITIONS as C } from '@gladysassistant/integration-sdk';

const ENTITIES = {
  amp: '&',
  nbsp: ' ',
  middot: '·',
  agrave: 'à',
  aacute: 'á',
  egrave: 'è',
  eacute: 'é',
  iacute: 'í',
  iuml: 'ï',
  ograve: 'ò',
  oacute: 'ó',
  uacute: 'ú',
  uuml: 'ü',
  ccedil: 'ç',
  Agrave: 'À',
  Egrave: 'È',
  Eacute: 'É',
  Iacute: 'Í',
  Ograve: 'Ò',
  Oacute: 'Ó',
  Uacute: 'Ú',
  Ccedil: 'Ç',
};

/** HTML entities of a Meteocat name ("Cel ser&egrave;") decoded. */
export function decodeEntities(text) {
  return text.replace(/&(#\d{1,6}|#x[0-9a-f]{1,5}|[a-z]{2,8});/gi, (all, name) => {
    if (name[0] === '#') {
      const n =
        name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isInteger(n) && n > 31 && n < 0x110000 ? String.fromCodePoint(n) : ' ';
    }
    return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : all;
  });
}

const fold = (s) =>
  decodeEntities(s)
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .toLowerCase();

// Order matters: a storm with snow before a storm, hail before rain, sleet
// ("aiguaneu") before snow, a downpour before rain, freezing fog before fog,
// "mig ennuvolat" before "ennuvolat".
const RULES = [
  [C.SNOW_THUNDERSTORM, /(tempesta|llamp).*\bneu\b|\bneu\b.*(tempesta|llamp)/],
  [C.THUNDERSTORM, /tempest|llamp/],
  [C.HAIL, /calamarsa|pedra/],
  [C.SLEET, /aiguaneu/],
  [C.SNOW, /\bneu\b|nevad|neva\b/],
  [C.DRIZZLE, /plugim/],
  [C.POURING, /xafec|aiguat|pluja forta|forta pluja|pluja intensa/],
  [C.RAIN, /pluj|ruixat|plou/],
  [C.FREEZING_FOG, /boira gebradora|gebrador/],
  [C.FOG, /boir|calitja|broma/],
  [C.PARTLY_CLOUDY, /mig ennuvolat|poc ennuvolat|nuvols alts|intervals|clarianes/],
  [C.CLOUD, /cobert|ennuvolat|nuvol/],
  [C.CLEAR, /\bsere\b|\bserena\b|\bclar\b/],
  [C.WIND, /\bvent\b/],
];

/** The condition of a symbol name, `unknown` when not recognised. */
export function conditionOfName(name) {
  if (typeof name !== 'string') return C.UNKNOWN;
  const text = fold(name.slice(0, 200));
  return RULES.find(([, re]) => re.test(text))?.[0] ?? C.UNKNOWN;
}

/** A sky code (number or string) through the symbol map; `unknown` without it. */
export function toCondition(code, symbols) {
  if (code === undefined || code === null || !symbols) return C.UNKNOWN;
  const key = String(code);
  return Object.hasOwn(symbols, key) ? symbols[key] : C.UNKNOWN;
}
