# Météo de Catalogne (Meteocat) pour Gladys

Intégration **non officielle**, sans lien avec le Servei Meteorològic de Catalunya ni approuvée par lui.
Meteocat et son logo sont des marques du Servei Meteorològic de Catalunya ; intégration non officielle, non
affiliée ni approuvée par le Servei Meteorològic de Catalunya. Son logo n'est pas utilisé : l'avis légal de
meteo.cat interdit tout usage de ses logos sans autorisation.

Elle fait de Meteocat le fournisseur météo de Gladys pour une maison en Catalogne :

- les **conditions actuelles** : la dernière mesure de la station automatique du réseau XEMA la plus proche
  (température, humidité, vent, rafale ; pression seulement pour une station à moins de 100 m, le widget
  attend une pression au niveau de la mer) ; le ciel vient des prévisions horaires de cette heure (les
  stations ne l'observent pas) ;
- les **prévisions horaires** (24 prochaines heures gardées par Gladys) et les **prévisions à 8 jours** de
  votre municipalité.

Données : Servei Meteorològic de Catalunya (Meteocat), par son API officielle
(<https://apidocs.meteocat.gencat.cat>). Le statut de l'intégration indique la source et l'heure de
l'observation, comme le demandent les conditions d'usage.

> Jamais testé avec une vraie clé Meteocat : écrit d'après la documentation officielle de l'API et vérifié
> contre de faux serveurs construits d'après elle. Dites ce que vous voyez avec une vraie clé.

## 1. Obtenir une clé (« Accés ciutadà »)

1. Remplissez le formulaire <https://apidocs.meteocat.gencat.cat/documentacio/acces-ciutada-i-administracio/>
   (nom, NIF, courriel, motif ; choisissez les plans **Dades de la XEMA** et **Dades de Predicció**).
2. Meteocat répond sous 7 jours avec la clé et les étapes pour l'activer.

L'accès citoyen est gratuit et pour un **usage personnel** : les données ne doivent être ni transmises à des
tiers ni modifiées, et la source doit être citée. Gladys vous les montre à vous seul.

## 2. Configurer

| Champ                                 | Rôle                                                                                                 |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Clé d'API                             | La clé du courriel. Gardée par Gladys dans sa base, jamais réaffichée, envoyée seulement à Meteocat. |
| Code de municipalité (facultatif)     | Vide : la municipalité la plus proche de la maison (25 km au plus). Sinon son code INE (`080193`).   |
| Code de station XEMA (facultatif)     | Vide : la station en service la plus proche (30 km au plus). Sinon son code (`X4`).                  |
| Intervalle des observations (minutes) | 30 à 360, 60 par défaut : la station est lue au plus une fois par intervalle.                        |
| Prévisions horaires                   | Activées par défaut : lues au plus toutes les 6 heures (Meteocat les met à jour vers 5 h et 17 h).   |
| Budget XEMA / budget Predicció (mois) | Requêtes permises par mois civil dans chaque plan (800 et 200 par défaut).                           |

Les prévisions à 8 jours sont lues au plus toutes les 12 heures (mises à jour une fois par jour dès 8 h). Les
listes des municipalités et des stations et les symboles du ciel sont lus une fois par mois.

La maison doit avoir des coordonnées dans Gladys (Paramètres, Maisons). Une maison hors de Catalogne n'a pas
de réponse de cette intégration : Gladys utilise son fournisseur météo suivant.

## 3. Quotas

Meteocat compte les requêtes de chaque plan par mois civil (remises à zéro le 1er à 0 h UTC). L'intégration :

- lit les quotas de la clé (`/quotes/v1/consum-actual`, comptée dans aucun plan) au démarrage, toutes les
  6 heures et après un 403 ou un 429 ; la limite d'un plan est la plus basse entre votre budget et ce que
  Meteocat dit qu'il reste (moins 3, son compte a quelques minutes de retard) ;
- répartit chaque plan sur le mois : à tout moment, au plus la part du mois écoulée plus 4 requêtes ;
- compte chaque requête dans `/data` avant son départ ; une requête à la fois, espacées de 1,1 s ;
- après un 429, met en pause ce plan seulement (`Retry-After`, sinon 15 minutes doublées, 6 heures au plus).

Une maison, réglages par défaut : environ 745 requêtes XEMA et 190 Predicció par mois.

## 4. En cas d'erreur

| Cas                                                                                               | Comportement                                                                                      |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 403 « Forbidden » sur une prévision ou la station                                                 | Ce plan n'est pas dans votre clé : plus demandé pendant 24 heures ; le reste répond.              |
| 403 « Forbidden » sur les quotas (deux fois) **et** sur une demande de données, sans succès entre | Clé refusée : plus rien n'est envoyé avec elle avant une nouvelle clé ou « Tester Meteocat ».     |
| Page 403 qui n'est pas celle de Meteocat (proxy)                                                  | Jamais un refus : cette requête attend (un intervalle, 10 min pour une liste).                    |
| 5xx, pas de réponse, réponse de plus de 1 Mo, illisible                                           | Ce jeu de données de ce lieu attend 60 s, doublées jusqu'à 1 heure ; rien d'autre n'est en pause. |
| Observation de plus de 2 heures                                                                   | Pas montrée comme la météo actuelle : Gladys utilise son fournisseur suivant.                     |
| `/data` illisible                                                                                 | Rien n'est envoyé ; relu toutes les 10 s.                                                         |
| `/data` non inscriptible                                                                          | Rien n'est envoyé avant une première écriture réussie ; ensuite 2 requêtes par 25 heures au plus. |
| Compte du mois illisible dans `/data`                                                             | 2 requêtes par plan jusqu'à ce que Meteocat donne le quota restant.                               |

Une valeur absente, marquée invalide par le contrôle qualité de Meteocat (état « N ») ou non numérique est
laissée de côté, jamais envoyée comme 0.

## 5. Le bouton « Tester Meteocat »

Lit les quotas de la clé (une requête comptée dans aucun plan) : indique si Meteocat l'accepte et combien de
requêtes restent ce mois-ci dans chaque plan. Un succès lève un refus. Une fois par 30 secondes au plus.

## 6. Vie privée

La clé ne voyage que dans l'en-tête `x-api-key` vers `api.meteo.cat`, jamais dans une adresse ni un journal.
Meteocat reçoit les codes de station et de municipalité, jamais les coordonnées de la maison.
`/data/state.json` garde les comptes, les listes publiques et les dernières réponses sous des empreintes
salées, sans clé ni coordonnées.
