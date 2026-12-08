// -----------------------------------------------------------------------------
// Runtime texts shown in Gladys (connection status, test button) in English
// and French. They name fields, never their values.
// -----------------------------------------------------------------------------

const minutes = (ms) => Math.max(1, Math.ceil(ms / 60_000));
const duration = (ms) => {
  const m = minutes(ms);
  if (m < 120) return `${m} min`;
  const h = Math.ceil(m / 60);
  return h < 72 ? `${h} h` : `${Math.ceil(h / 24)} d`;
};

const FIELD_NAMES = {
  api_key: { en: 'API key', fr: "clé d'API" },
  municipality: { en: 'municipality code', fr: 'code de municipalité' },
  station: { en: 'station code', fr: 'code de station' },
  refresh_minutes: { en: 'refresh interval', fr: 'intervalle de lecture' },
  hourly: { en: 'hourly forecast', fr: 'prévisions horaires' },
  xema_budget: { en: 'XEMA budget', fr: 'budget XEMA' },
  prediccio_budget: { en: 'Predicció budget', fr: 'budget Predicció' },
};

export const PLAN_NAMES = {
  xema: { en: 'XEMA (observations)', fr: 'XEMA (observations)' },
  prediccio: { en: 'Predicció (forecasts)', fr: 'Predicció (prévisions)' },
  referencia: { en: 'Referència (lists)', fr: 'Referència (listes)' },
};

const names = (fields, lang) => fields.map((f) => FIELD_NAMES[f]?.[lang] ?? f).join(', ');
const plan = (p, lang) => PLAN_NAMES[p]?.[lang] ?? p;

const SOURCE = {
  en: 'Data: Servei Meteorològic de Catalunya (Meteocat)',
  fr: 'Données : Servei Meteorològic de Catalunya (Meteocat)',
};

export const T = {
  notConfigured: {
    en: 'Enter the API key that Meteocat sent you ("Accés ciutadà").',
    fr: "Saisissez la clé d'API envoyée par Meteocat (« Accés ciutadà »).",
  },
  invalid: (fields) => ({
    en: `Invalid configuration: ${names(fields, 'en')}. Nothing is sent to Meteocat until it is fixed.`,
    fr: `Configuration invalide : ${names(fields, 'fr')}. Rien n'est envoyé à Meteocat avant correction.`,
  }),
  ready: {
    en: 'Ready: waiting for the first weather request of Gladys.',
    fr: 'Prêt : en attente de la première demande météo de Gladys.',
  },
  ok: ({ asOf, notes = [] }) => ({
    en: `Meteocat answers. ${SOURCE.en}, observation of ${asOf} UTC.${notes.map((n) => ` ${n.en}`).join('')}`,
    fr: `Meteocat répond. ${SOURCE.fr}, observation de ${asOf} UTC.${notes.map((n) => ` ${n.fr}`).join('')}`,
  }),
  unlisted: (plans) => ({
    en: `The quotas of Meteocat name no plan known as ${plans.map((p) => plan(p, 'en')).join(', ')}: only the budget of the integration applies there (plan names unverified without a real key).`,
    fr: `Les quotas de Meteocat ne nomment aucun plan reconnu comme ${plans.map((p) => plan(p, 'fr')).join(', ')} : seul le budget de l'intégration s'y applique (noms de plans non vérifiés sans clé réelle).`,
  }),
  notSent: {
    en: 'The request could not be prepared: nothing sent, nothing counted.',
    fr: "La requête n'a pas pu être préparée : rien envoyé, rien compté.",
  },
  quotaCap: (ms) => ({
    en: `The quotas were read 24 times in 24 hours: next read in ${duration(ms)}.`,
    fr: `Les quotas ont été lus 24 fois en 24 heures : prochaine lecture dans ${duration(ms)}.`,
  }),
  refused: {
    en: 'Meteocat refused this API key (HTTP 403 "Forbidden" on the quotas and on the data): nothing more is sent with it. Check the key in the e-mail of Meteocat, then save it again or press "Test Meteocat".',
    fr: "Meteocat a refusé cette clé d'API (HTTP 403 « Forbidden » sur les quotas et sur les données) : plus rien n'est envoyé avec elle. Vérifiez la clé dans le courriel de Meteocat, puis enregistrez-la à nouveau ou appuyez sur « Tester Meteocat ».",
  },
  notInPlan: (p) => ({
    en: `The plan ${plan(p, 'en')} is not in the plans of this key: not asked for 24 hours.`,
    fr: `Le plan ${plan(p, 'fr')} n'est pas dans les plans de cette clé : plus demandé pendant 24 heures.`,
  }),
  paused429: (p, ms) => ({
    en: `Meteocat asked to slow down or the monthly quota of ${plan(p, 'en')} is used up (HTTP 429): next request of this plan in ${duration(ms)}.`,
    fr: `Meteocat a demandé de ralentir ou le quota mensuel de ${plan(p, 'fr')} est épuisé (HTTP 429) : prochaine requête de ce plan dans ${duration(ms)}.`,
  }),
  budget: (p, ms) => ({
    en: `Monthly budget of ${plan(p, 'en')} reached: no request of this plan before the 1st of the month (in ${duration(ms)}). The kept copies are served meanwhile.`,
    fr: `Budget mensuel de ${plan(p, 'fr')} atteint : aucune requête de ce plan avant le 1er du mois (dans ${duration(ms)}). Les copies gardées sont servies en attendant.`,
  }),
  reserve: (p) => ({
    en: `The count of ${plan(p, 'en')} for this month could not be read from /data: only 2 requests are allowed until Meteocat tells the quota left.`,
    fr: `Le compte de ${plan(p, 'fr')} pour ce mois n'a pas pu être lu dans /data : seulement 2 requêtes permises tant que Meteocat n'a pas indiqué le quota restant.`,
  }),
  paced: (p, ms) => ({
    en: `The quota of ${plan(p, 'en')} is spread over the month: next request of this plan in ${duration(ms)}.`,
    fr: `Le quota de ${plan(p, 'fr')} est réparti sur le mois : prochaine requête de ce plan dans ${duration(ms)}.`,
  }),
  failed: (reason, ms) => ({
    en: `Meteocat did not answer properly (${reason}): asked again in ${duration(ms)}.`,
    fr: `Meteocat n'a pas répondu correctement (${reason}) : redemandé dans ${duration(ms)}.`,
  }),
  notServed: (reason) => ({
    en: `Meteocat has no data here (${reason}): asked again after one refresh interval.`,
    fr: `Meteocat n'a pas de données ici (${reason}) : redemandé après un intervalle de lecture.`,
  }),
  unreadable: (reason) => ({
    en: `Meteocat answered, but the answer is unreadable (${reason}).`,
    fr: `Meteocat a répondu, mais la réponse est illisible (${reason}).`,
  }),
  outside: {
    en: 'No Meteocat municipality within 25 km of this house: Meteocat covers Catalonia only. Enter a municipality code if needed.',
    fr: 'Aucune municipalité de Meteocat à moins de 25 km de cette maison : Meteocat couvre seulement la Catalogne. Saisissez un code de municipalité au besoin.',
  },
  noStation: {
    en: 'No operating XEMA station within 30 km of this house: enter a station code.',
    fr: 'Aucune station XEMA en service à moins de 30 km de cette maison : saisissez un code de station.',
  },
  noObservation: {
    en: 'No observation of the station in the last 2 hours: Gladys uses its next weather provider meanwhile.',
    fr: 'Aucune observation de la station depuis 2 heures : Gladys utilise son fournisseur météo suivant en attendant.',
  },
  noTime: {
    en: 'Not enough time left to ask Meteocat before Gladys gives up: nothing sent.',
    fr: "Plus assez de temps pour interroger Meteocat avant que Gladys n'abandonne : rien envoyé.",
  },
  stateUnreadable: {
    en: '/data/state.json is unreadable: read again every 10 s, nothing is sent to Meteocat meanwhile.',
    fr: "/data/state.json est illisible : relu toutes les 10 s, rien n'est envoyé à Meteocat en attendant.",
  },
  notWritable: {
    en: '/data/state.json cannot be written: the requests cannot be counted, nothing is sent to Meteocat until a write succeeds.',
    fr: "/data/state.json ne peut pas être écrit : les requêtes ne peuvent pas être comptées, rien n'est envoyé à Meteocat avant qu'une écriture réussisse.",
  },
  reserveUsed: (ms) => ({
    en: `/data/state.json cannot be written: the reserve of 2 requests is used, nothing more is sent until a write succeeds (or for ${duration(ms)}).`,
    fr: `/data/state.json ne peut pas être écrit : la réserve de 2 requêtes est utilisée, plus rien n'est envoyé avant qu'une écriture réussisse (ou pendant ${duration(ms)}).`,
  }),
  configUnread: (ms) => ({
    en: `The configuration could not be read from Gladys: new try in ${Math.ceil(ms / 1000)} s.`,
    fr: `La configuration n'a pas pu être lue depuis Gladys : nouvel essai dans ${Math.ceil(ms / 1000)} s.`,
  }),
  badLocation: {
    en: 'Invalid coordinates.',
    fr: 'Coordonnées invalides.',
  },
  stopped: {
    en: 'The integration is stopping: nothing sent.',
    fr: "L'intégration s'arrête : rien envoyé.",
  },
  testWait: (ms) => ({
    en: `A test ran less than 30 s ago: try again in ${Math.ceil(ms / 1000)} s.`,
    fr: `Un test a eu lieu il y a moins de 30 s : réessayez dans ${Math.ceil(ms / 1000)} s.`,
  }),
  testForbidden: {
    en: 'Meteocat answered HTTP 403 "Forbidden" on the quotas with this key. If the weather requests are refused too, the key is stopped.',
    fr: 'Meteocat a répondu HTTP 403 « Forbidden » sur les quotas avec cette clé. Si les demandes météo sont refusées aussi, la clé est arrêtée.',
  },
  testOk: (lines) => ({
    en: `Meteocat accepted the API key. Requests left this month: ${lines.length ? lines.map((l) => `${plan(l.plan, 'en')} ${l.left ?? '?'} of ${l.max ?? '?'}`).join(', ') : 'no plan listed'}.`,
    fr: `Meteocat a accepté la clé d'API. Requêtes restantes ce mois-ci : ${lines.length ? lines.map((l) => `${plan(l.plan, 'fr')} ${l.left ?? '?'} sur ${l.max ?? '?'}`).join(', ') : 'aucun plan listé'}.`,
  }),
};

/** The English text of a message, for the errors that Gladys logs. */
export const en = (message) => message.en;
