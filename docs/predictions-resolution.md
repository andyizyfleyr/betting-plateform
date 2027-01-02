# Prédictions : résolution réelle et automatisée

Chaque question de prédiction porte une **source d'autorité** (`prediction_questions.source`)
qui détermine comment son issue est calculée à l'échéance. Le paiement
(`settleQuestion`) est inchangé : il reçoit l'issue réelle au lieu d'un tirage.

## Sources

| `source` | Question | Résolution |
|---|---|---|
| `draw` | Manuelles admin (post-basculement) | Tirage serveur historique (`resolveQuestion`, probabilités implicites pondérées par l'exposition bookmaker) |
| `legacy_draw` | Anciennes questions fictives (nettoyées) | Masquées du catalogue joueur ; voir « Nettoyage des questions héritées » |
| `espn_match` | 27 règles en 7 familles : buts, vainqueur, défenses, temps de jeu, mi-temps, statistiques, joueurs (voir « Titres ») | Score final du match réel : d'abord la ligne `matches` synchronisée (par `externalId`), repli direct sur le résumé ESPN (`fetchEspnMatchFinalState`) si le match n'est pas en base |
| `espn_league_goals` | « Quel championnat produira le plus de buts… ? » (`rule = most_goals`, clés d'options = slugs ESPN) | Somme des buts des matchs terminés de chaque ligue dans la fenêtre `[createdAt, resolvesAt]` ; égalité → première option dans l'ordre |
| `binance_price` | « Le Bitcoin clôturera-t-il en hausse… ? » (`rule = price_up`) | Prix figé à la création (`referenceValue`) vs clôture à l'échéance : bougie 1 min Binance, repli prix CoinGecko le plus proche de l'échéance (`fetchBinanceCloseAt`) |

La valeur observée est stockée en texte lisible dans `resolution_evidence`
(score, totaux de ligues, prix) et affichée sur la page détail web.
`resolved_at` (et `settled_at` des tickets) vaut l'**heure réelle du
règlement** (tick de traitement), pas l'horaire prévu `resolvesAt`.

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

## Titres des questions

Formulations courtes et explicites, générées par `buildMatchPredictionTitle` :

- Buts : `over25` / `over35` / `over45` (« plus de X buts ? »), `btts`
  (« les deux équipes vont-elles marquer ? »), `any_team_2`
  (« une équipe va-t-elle marquer au moins 2 buts ? »)
- Vainqueur : `home_win` / `away_win` (« X va-t-il battre Y ? »),
  `win2_home` / `win2_away` (« gagner par au moins 2 buts d'écart »),
  `draw` (« le match va-t-il se terminer par un nul ? »)
- Défenses : `home_clean_sheet` / `away_clean_sheet`
  (« X va-t-il garder ses cages inviolées ? »)
- Temps de jeu : `first_half_goal` / `second_half_goal`
  (« un but en première / deuxième période ? »),
  `first_goal_home` / `first_goal_away` (« X va-t-il marquer le premier but ? »)
- Résultat + BTTS : `result_btts_home` / `result_btts_away` / `result_btts_draw`
  (« X va-t-il gagner alors que les deux équipes auront marqué ? »)
- Mi-temps : `ht_home_win` / `ht_away_win` / `ht_draw`
  (« X va-t-il mener à la mi-temps ? », « égalité à la mi-temps ? »)
- Statistiques : `corners_over` / `cards_over`
  (« plus de N corners / cartons ? », N = ligne bookmaker centrale
  figée à la création dans `referenceValue`) — résolus depuis les stats
  officielles ESPN (`real_stats` en base, repli résumé), cartons =
  jaunes + rouges des deux équipes.
- Joueurs : `any_player_brace` (« un joueur va-t-il marquer au moins
  2 buts ? »), `any_player_hattrick` (« un triplé ? »),
  `any_two_scorers` (« au moins deux joueurs différents vont-ils
  marquer ? ») — résolus uniquement depuis la chronologie des buts
  vérifiée (`buildPlayerGoalCounts`) ; sans comptages fiables, la
  question attend puis est annulée remboursée, jamais devinée.
- Joueurs **nommés** (`<base>:<home|away>:<nom>`, nom libre) :
  `player_anytime` (« Kylian Mbappé va-t-il marquer au moins un
  but ? »), `player_brace` (« au moins 2 buts ? »),
  `player_hattrick` (« un triplé ? ») — buts du joueur dans la
  chronologie vérifiée (absent des comptages = 0 but) ;
  `gk_clean_sheet` (« Thibaut Courtois va-t-il garder ses cages
  inviolées ? ») et `gk_saves_over` (« plus de 3,5 arrêts ? »,
  ligne figée dans `referenceValue`, stats `savesHome/savesAway`).
  La génération automatique propose ces marchés pour les stars
  curatées des grands clubs suivis (`STAR_SCORERS` /
  `STAR_GOALKEEPERS` dans `predictions.ts`) avec repli générique si
  l'équipe n'est pas dans la table ; l'import admin permet tout
  joueur (groupe « Joueurs nommés / gardiens », nom + côté saisis).
  Tarification modèle : buteur vedette ≈ 38 % des buts attendus de
  son équipe (Poisson joueur), gardien depuis la grille / Poisson
  d'arrêts (λ ≈ 3,1) — le catalogue 1XBet parsé ne cote pas les
  joueurs nommés.
- « Le prix du Bitcoin va-t-il augmenter aujourd'hui ? »
- « Quelle ligue marquera le plus de buts dans les 2 prochains jours ? »

Les questions ouvertes créées avec l'ancien format (« Plus de 2,5 buts dans
A – B ? ») sont retitrées une fois par `ensurePredictionTitleFormatV2`
(marqueur `predictions_title_format_v2`, parsing en JS).

Les noms d'équipes s'affichent en français (façon SofaScore FR) via
`src/lib/team-names-fr.ts` (« Internazionale » → « Inter Milan »,
« Barcelona » → « FC Barcelone », « Genoa » → « Gênes »…) : mapping
appliqué dans `buildMatchPredictionTitle` à la création — les noms
internes ESPN restent inchangés pour les correspondances
bookmaker/statistiques. Les questions sport ouvertes déjà créées ont
été retitrées une fois (marqueur `predictions_team_names_fr_v1`).

## Fermeture des paris au coup d'envoi

Les questions `espn_match` ferment **dès le coup d'envoi** (`isBettingClosed`,
`src/lib/prediction-live.ts`, ré-exportée par `predictions.ts`) : les cotes
d'avant-match ne sont plus pariables pendant le match. Le coup d'envoi se
déduit de `resolvesAt − 3,5 h` (convention de création des questions
automatiques ; aucune colonne ajoutée). Le refus est appliqué côté serveur
dans la voie pari simple (`POST /api/predictions`) **et** dans la voie
combiné (`POST /api/bets/combo`) ; le catalogue expose `source`, `kickoffAt`
et `live`, et les clients web/mobile affichent « En cours » et verrouillent
les boutons dès le coup d'envoi (miroir `isLiveQuestion`). Les questions
non-sport (BTC, manuelles) gardent leur fermeture à `resolvesAt`. La page
détail continue de suivre le match (polling) pour basculer seule à l'état
résolu en fin de rencontre.

## Cotes des questions sport

Les cotes ne sont plus une table fixe par marché. À la création de la
question, la tarification suit cet ordre de priorité
(`src/lib/prediction-odds.ts`) :

1. **Marchés du bookmaker (1XBet)** — le catalogue déjà rafraîchi par
   les synchronisations (`getPreMatchQuote`) fournit les cotes réelles :
   1X2, échelle des totaux (lignes 2,5 / 3,5 / 4,5), handicaps
   (−1,5 / +1,5 pour les victoires par 2+ buts), totaux par équipe
   (cages inviolées) ; via les lignes détaillées du jeu
   (`ensureGameLinesForMatch`, téléchargées uniquement sur l'import
   admin interactif) : « les deux équipes marquent » et les totaux de
   mi-temps, « 1X2 + les deux équipes marquent » (`resultBtts`), 1X2 de
   première période (sous-jeu h1), totaux de corners/cartons au niveau de
   la ligne centrale du book (`pickCentralTotalLine`, figée dans
   `referenceValue` et le titre). Probabilités implicites normalisées,
   marge maison de 5 %.
2. **Modèle** — pour les règles sans marché bookmaker direct (premier
   but, une équipe marque 2+ buts, marchés joueurs…), les cotes 1X2 stockées du match
   sont ajustées par un couple de Poisson et le marché est tarifé
   depuis la grille de scores, marge de 10 %. Les marchés joueurs
   (doublé, triplé, deux buteurs) utilisent des heuristiques dérivées
   des buts attendus (μ = λdomicile + λextérieur), faute de marché
   bookmaker direct dans le catalogue parsé.
3. **Table fixe resserrée** (`MATCH_RULE_ODDS`) en dernier secours.

Probabilités resserrées dans [4 % ; 93 %], cotes bornées dans
[1,12 ; 7,50] dans tous les cas : un parieur avisé doit battre le prix
du marché (ou le modèle) **et** la marge pour être en espérance
positive. Les cotes sont figées à la création ; l'admin peut les
ajuster via « Éditer » (les paris déjà placés gardent leur cote). Les questions ouvertes créées avant la tarification dynamique sont retarifiées une fois par migration (`predictions_odds_v1`) ; seuls les paris futurs y sont sensibles.

## Import admin

Onglet Questions de l'admin → « Importer des prédictions (matchs réels) » :
découverte du calendrier officiel par ligue/horizon
(`discoverPredictionFixtures`, même flux que l'import des matchs), puis
import par affiche — marché choisi dans un select par affiche
(27 règles en 7 familles ; cotes bookmaker 1XBet en priorité, modèle en repli — voir « Cotes ») — via `importPredictionQuestion`, qui délègue à
`createEspnMatchPredictionQuestion` (dédupliquée par match + règle).
La génération automatique fait aussi tourner ces règles d'une création
à l'autre (`GEN_RULE_CYCLE`), une question par match. Les marchés
temporels lisent le score à la mi-temps (en base) et la chronologie
vérifiée du résumé ESPN (`verifiedGoalSequence`) ; sans données
fiables, la question reste en attente puis est annulée remboursée
après le délai de grâce — jamais réglée sur une chronologie devinée.

## Génération automatique (`ensureOpenPredictions`)

Vivier cible : 24 questions ouvertes, 12 créations max par passage.

1. **Crypto** : une fenêtre BTC par jour (échéance = minuit UTC, référence =
   prix Binance à la création). **1 appel Binance/jour.**
2. **Sport depuis la base** : fixtures `upcoming` déjà synchronisées/importées
   (horizon 48 h) → questions « plus de 2,5 buts » + au plus une question
   « ligue la plus prolifique » si ≥ 3 ligues ont ≥ 2 fixtures. **0 appel externe.**
   Les matchs du moteur virtuel/scriptés sont **explicitement exclus**
   (`matches.source <> 'virtual'` en requête, garde-fou
   `isRealEspnFixtureRef` repris à la création de toute question de match) :
   les prédictions ne proposent rien sur des matchs virtuels.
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
toutes les règles de match (dont résultat+BTTS, mi-temps 1X2, corners/cartons
à ligne figée, marchés joueurs sur comptages vérifiés), `price_up`, vainqueur
« plus de buts » et égalités ; tarification modèle et directe bookmaker des
nouveaux marchés ; fermeture des paris au coup d'envoi (`prediction-live`).
