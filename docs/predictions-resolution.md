# Prédictions : résolution réelle et automatisée

Chaque question de prédiction porte une **source d'autorité** (`prediction_questions.source`)
qui détermine comment son issue est calculée à l'échéance. Le paiement
(`settleQuestion`) est inchangé : il reçoit l'issue réelle au lieu d'un tirage.

## Sources

| `source` | Question | Résolution |
|---|---|---|
| `draw` | Manuelles admin (post-basculement) | Tirage serveur historique (`resolveQuestion`, probabilités implicites pondérées par l'exposition bookmaker) |
| `legacy_draw` | Anciennes questions fictives (nettoyées) | Masquées du catalogue joueur ; voir « Nettoyage des questions héritées » |
| `espn_match` | « Plus de 2,5 buts dans X – Y ? » (`rule = over25`) | Score final du match réel : d'abord la ligne `matches` synchronisée (par `externalId`), repli direct sur le résumé ESPN (`fetchEspnMatchFinalState`) si le match n'est pas en base |
| `espn_league_goals` | « Quel championnat produira le plus de buts… ? » (`rule = most_goals`, clés d'options = slugs ESPN) | Somme des buts des matchs terminés de chaque ligue dans la fenêtre `[createdAt, resolvesAt]` ; égalité → première option dans l'ordre |
| `binance_price` | « Le Bitcoin clôturera-t-il en hausse… ? » (`rule = price_up`) | Prix figé à la création (`referenceValue`) vs clôture à l'échéance : bougie 1 min Binance, repli prix CoinGecko le plus proche de l'échéance (`fetchBinanceCloseAt`) |

La valeur observée est stockée en texte lisible dans `resolution_evidence`
(score, totaux de ligues, prix) et affichée sur la page détail web.

## Nettoyage des questions héritées

Au premier passage de `settleResolvedQuestions()` après le basculement,
`ensureLegacyDrawQuestionsCleared()` (marqueur `predictions_legacy_draw_v1`) :

- annule les questions `draw` **ouvertes** héritées (mises remboursées via `voidQuestion`) ;
- réétiquette les `draw` **déjà résolues** en `legacy_draw`, filtrées hors du
  catalogue public et de la route authentifiée (l'historique des paris des
  joueurs, issu des tables de paris, n'est pas modifié).

Les questions manuelles créées ensuite par l'admin restent en `draw`,
visibles et résolues par tirage comme avant.

## Comportement en cas de source muette

Une question réelle échue dont la source ne conclut pas (match en cours ou
reporté, API injoignable) **reste ouverte et est retentée à chaque tick** —
jamais résolue au hasard. Après un délai de grâce de 72 h (`REAL_GRACE_MS`),
ou sur annulation explicite du match, la question passe en `void` :
les mises simples sont remboursées en une requête SQL (`voidQuestion`) et les
jambes de combinés deviennent `void` (exclues du calcul, remboursement si le
combiné est intégralement annulé).

## Génération automatique (`ensureOpenPredictions`)

Vivier cible : 12 questions ouvertes, 6 créations max par passage.

1. **Crypto** : une fenêtre BTC par jour (échéance = minuit UTC, référence =
   prix Binance à la création). **1 appel Binance/jour.**
2. **Sport depuis la base** : fixtures `upcoming` déjà synchronisées/importées
   (horizon 48 h) → questions « plus de 2,5 buts » + au plus une question
   « ligue la plus prolifique » si ≥ 3 ligues ont ≥ 2 fixtures. **0 appel externe.**
3. **Découverte ESPN en repli** : uniquement si la base n'a aucune fixture.
   Appels bornés aux 4 ligues majeures (`eng.1`, `esp.1`, `ger.1`, `fra.1`),
   2 jours, et **throttlés en base** (`admin_settings.prediction_discovery_last_at`,
   1 tentative / 6 h max) — indispensable car les instances serverless ne
   partagent pas de mémoire.

## Économie Vercel / Neon

- Aucun nouveau cron : tout passe par le tick existant (~25 min, cron-job.org)
  et la synchro throttled sur lecture (balayage 20 s / housekeeping 5 min en RAM).
- Porte d'entrée inchangée : `isAnyQuestionDueNow()` (cache RAM) évite toute
  requête tant qu'aucune échéance n'est atteinte.
- Résolution sport : 1 requête `externalId IN (…)` pour tout le lot ; ESPN
  direct uniquement en repli (≤ 1 appel/question échue, puis le match se termine).
- Génération : 1 `COUNT` par passage (existant) ; les requêtes fixtures/dedup
  ne tournent que s'il reste des créations à faire.
- Catalogue public inchangé côté client (mobile non impacté, pas d'OTA).

## Schéma

Colonnes additives idempotentes dans `src/db/seed.ts` : blocs de création
(base neuve) **et** `ensureSchemaColumns()`. Sur une base déjà initialisée,
seul le rejeu du bloc d'alignement crée les colonnes — d'où le marqueur
`columns_align_v2` (un bump de version rejoue l'alignement une seule fois ;
sans lui, la base de production répond 42703 « column does not exist »).

## Tests

`npm run test:predictions` — évaluateurs purs (`src/lib/prediction-sources.ts`) :
règles `over25` / `home_win`, `price_up`, vainqueur « plus de buts » et égalités.
