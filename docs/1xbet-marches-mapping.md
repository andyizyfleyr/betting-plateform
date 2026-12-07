# Mapping des marchés 1xBet (référence interne)

But : ne plus jamais redécouvrir les identifiants du bookmaker **en production**. Toute
vérification se fait hors ligne (voir « Vérifier sans déployer »), et un lot complet part en
**un seul déploiement**.

## Flux utilisés

| Flux | URL | Usage |
| --- | --- | --- |
| Liste live | `main-live-feed/v3/games1x2` | 1x2, double chance, totaux (bloc central) |
| Liste avant-match | `main-line-feed/v3/games1x2` | idem |
| Liste « à plat » | `main-line-feed/v3/topGamesByStat` | matchs hors page 50, toutes issues à plat avec `groupId` |
| Catalogue match — famille Goals | `main-line-feed/v3/gameEvents?...&marketType=6` | score exact (groupe 136) |
| **Catalogue match — complet** | `main-line-feed/v3/gameEvents?...&marketType=1` | **toutes** les échelles (totaux, handicaps, totaux par équipe, score exact) |

### Pièges de forme (coûteux : 4 déploiements pour rien)

- `marketType=6` → **objet** racine, groupes dans `eventGroups` à la racine.
- `marketType=1` → peut être un **tableau** d'un seul élément (`[{...}]`).
- `marketType=1` (objet) → les groupes du **temps réglementaire** sont dans `eventGroups`
  **à la racine** ; `subGamesForMainGame` liste les sous-jeux (mi-temps, corners, joueurs)
  avec des `id` **différents** de l'`id` du match. Ne jamais prendre un sous-jeu pour le
  temps réglementaire.
- Payload `marketType=1` ≈ 250–300 Ko : préchauffage en arrière-plan (`waitUntil`) et
  chargement bloquant **court** uniquement sur la fiche match (`ensureGameLinesForMatch`).

## Familles identifiées avec certitude

| `groupId` | Sens | Types | Détail |
| --- | --- | --- | --- |
| 1 | 1x2 | 1 / 2 / 3 | |
| 8 | Double chance | 4 (1X) / 5 (12) / 6 (X2) | |
| 2 | Handicap | 7 = équipe 1, 8 = équipe 2 | `parameter` signé vu de l'équipe 1 ; l'équipe 2 porte la ligne **miroir** (V1 −1.5 ↔ V2 +1.5). Ligne 0 = DNB (marché retiré) |
| 17 | Total de buts | 9 Plus / 10 Moins | `parameter` = ligne ; échelle 0.5 → 5.5 chez le book |
| 15 | Total équipe 1 | 11 Plus / 12 Moins | échelle 0.5 → 2.5 |
| 62 | Total équipe 2 | 13 Plus / 14 Moins | échelle 0.5 → 1.5 selon le match |
| 136 | Score exact | 731 (`eventParams.params = [buts1, buts2]`) + **3786 = « autre score »** | jusqu'à 5-5 |
| 19 | Les deux équipes marquent | 180 / 181 | PAS pair/impair |

## Non confirmé — ne pas mapper

- 20 (388 / 389 / 390), 11212, 11412, 11414 (buteurs ?), 8863 (grille score bis),
  2663 / 2665 (4 issues par ligne), 87 / 104 (corners), 2750, 3309 / 3311.
- 99 et 2854 : structure cohérente avec un **total asiatique ¼** (3827 / 3828, lignes
  0.75/1.25/1.75/2.25) et un **handicap asiatique ¼** (3829 / 3830, lignes ±0.25/±0.75),
  mais le libellé exact n'a pas été confirmé → à lever avant exposition.

Règle : un `groupId` n'est mappé que si **deux** points sont vérifiés — le pair
d'issues (type haut / type bas, signe miroir) **et** la monotonie des cotes sur l'échelle.
Le garde-fou `monotonicLines()` applique déjà ce second point ; il ne vaut pas preuve de sens.

## Sémantique des lignes entières

Chez le book, « Plus de 1 » est **remboursé** si le total vaut exactement 1 (ligne entière).
Côté modèle : `win` utilise `>` / `<` stricts et `isVoid` renvoie `true` sur la ligne exacte ;
la cotation d'une rangée normalise les deux issues (cotes conditionnelles). Ne jamais
revenir à `<=` / `>=`, sinon les lignes 1 et 1.5 produisent des cotes identiques.

## Vérifier sans déployer

1. Capturer **une fois** la réponse réelle avec `fetch_page` (URL du tableau ci-dessus).
2. Passer le JSON dans les parseurs avec `npx tsx` :

```ts
import { parseGameLines, parseFlatFeed } from "@/lib/odds-1xbet";
const q = parseGameLines(payload, gameId)!;
console.log(q.totals, q.handicaps, q.teamTotals, q.exactScore, q.otherScoreOdds);
```

3. Contrôler : nombre de lignes attendu, cotes croissantes (Plus de) / décroissantes
   (Moins de), pair miroir des handicaps, présence de `otherScoreOdds`.
4. `npx tsc --noEmit` + `npx eslint <fichiers>`, puis **un seul** lot.

## Sonde de production (lecture seule, sans redéploiement)

`GET /api/health` → `liveOdds` :

- `line.families` : affiches couvertes par les flux de liste (totaux / totaux par équipe / handicaps).
- `gameLines` : `tracked`, `withTotals`, `withHandicaps`, `withTeamTotals`, `lastError`
  (le message décrit la forme reçue : `shape`, `keys`, `top`, `subs`, `ids`).
- `gameMarkets.exactScoreGames` : matchs avec score exact du book.

## Coût des déploiements

Chaque PR = 1 build de prévisualisation + 1 build de production. Plusieurs correctifs
successifs sur `main` ont épuisé le quota Vercel. Règle : accumuler sur la branche,
vérifier hors ligne, livrer en **une** PR.

## Sous-jeux : données constatées (match 773342392, 2026-11-26)

Payload de référence : `gameEvents?...&cfView=3&countEvents=250&gr=285&marketType=1`
(match 773342392, 762 Ko) fourni par l'utilisateur. Il publie **40 sous-jeux nommés**
dans `subGamesForMainGame[].subGameName`, avec `gameTypeId`, `period` et des
`eventGroups` **remplis**.

| `subGameName` | `gameTypeId` | `period` | Traitement |
| --- | --- | --- | --- |
| `1ère mi-temps` | — | 1 | `h1` (scalaire, pas de marché book-only) |
| `2ème mi-temps` | — | 2 | `h2` → `h2_result`, `h2_total_ou`, `h2_handicap` |
| `Corners` (+ `. 1ère/. 2ème mi-temps`) | 2 | — / 1 / 2 | `corners` → totaux + handicaps |
| `Cartons jaunes` (+ mi-temps) | 8 | — / 1 / 2 | `cards` → totaux + handicaps |
| `Cartons` | 10 | — | **exclu** (mélange jaunes/rouges, 3 groupes) |
| `Cartons. Statistiques` | 42 | — | exclu (pas de source de règlement) |
| `Tirs Cadrés` (+ mi-temps) | 12 | — / 1 / 2 | `shots` → totaux + handicaps |
| `Tirs vers le but` (+ mi-temps) | 95 | — / 1 / 2 | `shots_total` → totaux |
| `Fautes` (+ mi-temps) | 14 | — / 1 / 2 | `fouls` → totaux + handicaps |
| `Hors-jeu` (+ mi-temps) | 13 | — / 1 / 2 | `offsides` → totaux + handicaps |
| `Touches` (55), `Dégagements de but` (53), `Remplacements` (30), `Contrôles VAR` (124), `Équipe médicale` (135), `Première chose à arriver` (67), `Stats joueurs` (52), `Duel de joueurs (buts)` (109), `Résultats du Combiné` (41), `Autres Résultats` (40) | — | — | `other` : **aucun marché** (pas de statistique réelle pour régler) |

### Pièges

- L'ancien payload `marketType=1` de 88 chunks (sans `subGameName`, `eventsCount 1210`)
  est un **format différent** : corners/cartons y apparaissent vides. Ne jamais conclure
  « non coté » sur cette seule base ; demander le payload `cfView=3&countEvents=250`.
- Les noms sont **au pluriel** (`Cartons jaunes`) : les détections doivent tolérer le `s`
  (d'où la regex `/cartons? jaunes?/`).
- Déduplication : une seule citation par famille, le sous-jeu « match entier » (`period`
  absent) prime et évince ses variantes mi-temps.

### Échelles réellement cotées (à ne pas élargir sans preuve)

| Famille | Totaux | Handicaps |
| --- | --- | --- |
| Corners | 5.5 → 13.5, pas de 0,5 (**lignes entières incluses** : 6, 7, …) | −2.5, −2, −1.5, −1 (+ ligne 0 = DNB, non exposée) |
| Cartons jaunes | 1.5 → 5.5, lignes entières incluses | ±1.5 (+ ligne 0 non exposée) |
| Tirs Cadrés | 5.5 → 14.5 | −5.5 → −1.5 + 1.5 / 2.5 |
| Tirs vers le but | 27.5 → 30.5 | −8.5 → −1.5 + 1.5 / 2.5 |
| Fautes | 17.5 → 23.5 | ±1.5 / ±2.5 / ±3.5 |
| Hors-jeu | 1.5 → 5.5 | ±1.5 / ±2.5 |
| 2ème mi-temps | 0.5 → 3.5 (4.5 absente sur ce match) | ±1 / ±1.5 |
| Corners 1ère MT | 3.5 / 4.5 / 5.5 | aucun |

Ces échelles bornent les listes `*_LINES` de `src/lib/markets.ts` : une ligne absente du
book ne produit jamais d'option (aucune cote inventée). **Toutes les lignes entières
cotées par le book sont conservées** (le règlement les traite en *push* : total atteint
exactement = remboursé), sinon 8 des 17 lignes de corners du payload étaient perdues.

### Règle de cotation des matchs réels (produit)

Sur un match réel, **seul le book cote** : `buildRealMatchMarkets` ne publie que les marchés
dont la cote vient du bookmaker, et retire les autres familles que le modèle savait priser.

| Marché publié | Source book |
| --- | --- |
| `result` | 1x2 synchronisé sur le flux de liste (groupe 1) |
| `double_chance` | groupe 8 (types 4 / 5 / 6) |
| `handicap_asian` | groupe 2 — **seules les lignes cotées** |
| `total_ou` | groupe 17 — **seules les lignes cotées** |
| `home_total` / `away_total` | groupes 15 / 62 — lignes cotées uniquement |
| `score_exact` (+ « autre score ») | groupe 136 (type 731, 3786) |
| `btts` | groupe 19 (type 180 = Oui, 181 = Non) |
| `result_btts` | groupe 11212 (V1 15770/15773, X 15772/15775, V2 15771/15774) |
| `dc_btts` | groupe 11412 (12 16258/16261, 1X 16259/16262, 2X 16260/16263) |
| `ht_result`, `ht_total_ou` | sous-jeu `1ère mi-temps` (groupes 1 et 17) |
| `h2_*`, corners, cartons, tirs, fautes, hors-jeu | sous-jeux correspondants |

### Repli sur le modèle house (règle produit actuelle, catalogue v8)

Chaque famille est désormais publiée **sur tous les matchs** :

1. si le book cote la famille, **sa cote gagne** (elle remplace celle du modèle, jamais de doublon) ;
2. sinon, la famille est cotée par le **modèle house** : distribution jointe des scores
   (Poisson/Dixon-Coles calibrée sur les cotes 1x2 + stats réelles), puis, pour les marchés
   dérivés, modèle de mi-temps (`LiveHalfSplitModel`). Aucun tirage aléatoire : chaque cote
   est la probabilité sommée sur la grille de scores des issues gagnantes, avec marge par marché ;
3. seules les familles que le modèle ne sait **pas** priser restent strictement book
   (corners, cartons, tirs, fautes, hors-jeu, 2ème mi-temps, joueurs).

Nouveauté v8 : `result_total_lines` (Résultat + Total, lignes 1.5 → 5.5, combinaisons
V1 · 1X · V2 · 2X, issues Oui/Non exclusives, 80 issues) — réglé sur le score final.

Conséquences assumées :

- si le book ne cote pas une famille, elle **n'est pas affichée** (et un pari existant sur une
  sélection disparue est remboursé) ;
- si le match n'est pas du tout dans les flux du book, seule la cote 1x2 reste ;
- les familles que le modèle savait calculer (`result_total`, `total_exact`,
  `goal_range`, `odd_even`, `ht_ft`, `first_team_to_score`, `highest_scoring_half`,
  `home_to_nil`, `away_to_nil`, `*_clean_sheet`, `winning_margin`) ne sont **plus publiées**
  tant que leur groupe n'est pas identifié : le payload `gameEvents` ne porte que des
  `groupId`/`type` numériques, sans libellé ;
- les matchs virtuels gardent leur modèle (aucun book) ;
- les grilles saisies à la main par l'admin et les matchs à cotes verrouillées restent servis.

Groupes encore non identifiés (à lever avant de réintroduire une famille) : 20, 104, 8863,
11491, 11492, 11514, 11515, 11581.

### Combinés « … et les deux équipes vont marquer » (groupes 11212 / 11412)

Le book cote chaque combinaison en **deux issues exclusives** (« … – Oui » / « … – Non ») :
`1/y + 1/n ≈ 1,05–1,10` sur le payload de contrôle, ce qui prouve que le « Non » est la
**négation** de la combinaison et non « l'équipe gagne sans encaisser ». Règlement retenu
(score final uniquement, aucun remboursement possible) :

- `result_btts` : `home_yes` = V1 gagne **et** les deux marquent ; `home_no` = le contraire ;
- `dc_btts` : `1X_yes` = (V1 ou X) **et** les deux marquent ; `12_yes` = pas de nul **et** les
  deux marquent ; `X2_yes` = (X ou V2) **et** les deux marquent ; les `_no` sont les négations.

Les variantes paramétrées « () ou plus » (15776–15778, 16264–16269) ne sont pas publiées :
la ligne par défaut (2 buts par équipe) n'apparaît pas explicitement dans le flux.

### Conséquence sur les marchés serveur

17 marchés « book uniquement » (`MARKETS_CATALOG_VERSION = 7`, `btts`, `ht_result`,
`ht_total_ou`, `result_btts`, `dc_btts` inclus) : `h2_result`,
`h2_total_ou`, `h2_handicap`, `corners_total_ou`, `corners_handicap`, `cards_total_ou`,
`cards_handicap`, `shots_on_target_total_ou`, `shots_on_target_handicap`, `shots_total_ou`,
`shots_total_handicap`, `fouls_total_ou`, `fouls_handicap`, `offsides_total_ou`,
`offsides_handicap`.

Préfixes d'issues : `co_` / `cha_` (corners), `cd_` / `cdh_` (jaunes), `sot_` / `soth_`
(tirs cadrés), `st_` / `sth_` (tirs vers le but), `fl_` / `flh_` (fautes), `of_` / `ofh_`
(hors-jeu), `h2_` / `h2h_` (2ème MT). `splitStatKey()` dérive la statistique du préfixe :
**toute nouvelle famille doit y être déclarée** (totaux *et* handicaps), sinon le pari est
remboursé — c'est l'erreur qui a rendu `fouls_handicap` invisible. La cote affichée de ces
marchés est celle du book, **sans recalibrage** (`clampMarketOdds` les laisse intactes).

Contrôle hors ligne de bout en bout (payload → prix → règlement) :

```ts
const q = parseGameLines(payload, 773342392)!;
const groups = buildBookOnlyMarkets(q, "Venezia", "Sassuolo"); // 15 marchés / 191 options
```

Contrôle de complétude à rejouer : **aucune famille ne doit manquer** alors que le book la
cote (`manquants = []`), et aucune ligne cotée ne doit être filtrée par les échelles.

Règles de règlement : totaux `>` / `<` stricts, ligne entière atteinte = remboursé ;
handicaps sur le différentiel signé (le côté « extérieur » porte la ligne miroir) ;
2ème mi-temps calculée par `score − score MT` (remboursé si le score MT manque) ;
statistique absente = remboursé.
