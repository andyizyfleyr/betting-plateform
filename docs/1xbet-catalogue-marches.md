# Catalogue des marchés 1xBet (football) — sources, identifiants, état de publication

Trois sources, dans cet ordre de confiance :

1. **Dictionnaire officiel des libellés** — `bets_model_short_fr_{n}.json` (CDN `genfiles`),
   donne `groupId -> nom du marché` et `type -> nom de l'issue`. Extrait football consigné dans
   `docs/1xbet-dictionnaire-marches.json`.
2. **Payload `gameEvents`** d'un match (`marketType=1`) — donne les identifiants réellement
   cotés et les cotes.
3. **Relevé de la page 1xBet** (ex. `seville_malaga_cotes.json` : 663 marchés, 6 441 issues) —
   donne l'ampleur de l'offre et les libellés affichés au joueur.

Légende : **publié** = servi aujourd'hui sur la fiche match ; **coté, non exposé** = le book le
cote mais nous ne le servons pas ; **non identifié** = présent dans le payload, sens non prouvé.

## 1. Groupes nommés par le dictionnaire officiel

Identifiants **réutilisés à l'identique dans chaque sous-jeu** (corners, cartons, tirs, fautes,
hors-jeu…) : le sous-jeu ne change que la statistique mesurée.

| `groupId` | Marché | Types |
| --- | --- | --- |
| 1 | 1x2 | V1 / X / V2 |
| 8 | Double chance | 1X / 12 / 2X |
| 2 | Handicap (asiatique) | équipe 1 / équipe 2, ligne en `parameter` |
| 17 | Total | Plus / Moins |
| 15 / 62 | Total équipe 1 / équipe 2 | Plus / Moins |
| 99 / 2854 | Total asiatique ¼ / Handicap asiatique ¼ | Plus/Moins · équipe 1/2 |
| 14 | Total pair/impair | Pair / Impair |
| 19 | Les deux équipes vont marquer | Oui / Non (+ « chaque équipe va marquer () ou plus ») |
| 20 | **Prochain but** | Équipe 1 / Équipe 2 / Pas de but, pour le but n°1 à 5 |
| 11 | MT-Fin | 9 combinaisons V1/X/V2 × V1/X/V2 (+ variantes 2X, 1X) |
| 4 / 6 | Résultat 1ère MT / Total 1ère MT | 1X2 · Plus/Moins |
| 7 | Score exact (variante groupée) | « ():() ou ():() » + tout autre score |
| 9 | Nul 0:0 | Oui / Non |
| 10 | Résultat + Total | V1/X/V2 × TP/TM (ligne en paramètre) |
| 18 | Score dans chaque mi-temps | 1 > 2 · 1 = 2 · 1 < 2 |
| 27 | Handicap européen | () V1 · () X · () V2 |
| 28 | Total exact | () ou plus / de () à () / () / () ou moins / pas de buts |
| 29 / 30 | Intervalle total 1 / 2 | mêmes formes, par équipe |
| 32 | But dans chaque mi-temps | Oui / Non |
| 33 | Équipe marquant le premier but · moment du premier but | équipe 1 / équipe 2 / pas de buts · intervalles |
| 34 | Moment du deuxième but | intervalles + pas de 2e but |
| 43 / 44 | Équipe 1 / 2 va gagner au moins une mi-temps | Oui / Non |
| 49 | Nul dans au moins une mi-temps | Oui / Non |
| 50 | Pénalty accordé | Oui / Non (+ totaux par mi-temps) |
| 5 | Équipe 1 / 2 va marquer | Oui / Non |
| 25 | Résultat incluant prolongation et TAB | V1 / V2 |
| 136 / 8863 | Score exact complet (122 issues) / réduit (17 issues) | `eventParams = [buts1, buts2]` |
| 104 | Comment le 1er but sera marqué | tir / tête / coup franc / pénalty / CSC / pas de but |

### Statut : 171 groupes sur 171 nommés

Le dictionnaire complet (4 990 marchés, fichiers 1 à 79) a été fourni par l'utilisateur et
confronté au payload de référence : **les 402 groupes qu'un match de football renvoie se
ramènent à 171 identifiants distincts, tous nommés** (les 10 absents du dictionnaire — 1, 2, 8,
14, 15, 17, 19, 62, 99, 2854 — sont ceux que `convertir_cotes.py` fournit en dur). Inventaire
complet dans `docs/1xbet-dictionnaire-marches.json`.

Corrections apportées par le dictionnaire (mes hypothèses de forme étaient fausses) :

| `groupId` | Nom officiel | Conséquence |
| --- | --- | --- |
| 20 | Prochain but | ce n'est pas « total 3 issues » |
| 11212 | **1X2 + Chaque équipe va marquer** | ce n'est pas MT-Fin (le MT-Fin est le groupe 11) |
| 11412 | **Double Chance + Les deux équipes vont marquer** | idem |
| 11581 | 1X2 (2UP) | hypothèse confirmée |
| 104 | Comment le but sera marqué | tir / tête / coup franc / pénalty / CSC / pas de but |
| 8863 | Score Exact (17 Issues) | confirmé |
| 11491 / 11492 / 11514 / 11515 | **OptionBet-Total / -Handicap / -Total 1 / -Total 2** | offres « à la carte » (le joueur choisit sa ligne) : **à exclure**, pas des marchés de tableau |

Autres familles nommées et disponibles : 11 MT-Fin · 28 Total exact · 60 Premier à obtenir N
· 132 Multicorner · 309 Total à telle minute · 2460 Corner dans l'intervalle · 9400 Carton jaune
jusqu'à la minute · 918 Moment du 1er carton · 832 Prochain carton · 3619 Dernier hors-jeu ·
10744 Hors-jeu de l'équipe · 883 Équipe 1 marque un pénalty · 769 Premier tir cadré · 881/2382/
9405 Première / dernière chose à arriver · 2390/2392 Performance d'équipe · 2480 Total points.

## 2. Échelles réellement cotées (constatées, à ne pas élargir sans preuve)

| Famille | Totaux | Handicaps |
| --- | --- | --- |
| Buts (match) | 0.5 → 5.5 | −3.5 → +3.5, lignes entières incluses |
| Total équipe | 0.5 → 2.5 | — |
| Corners | 5.5 → 13.5 + entiers 6…13 | ±1 / ±1.5 / ±2 / ±2.5 |
| Corners 1ère MT | 3.5 / 4.5 / 5.5 | — |
| Cartons jaunes | 1.5 → 5.5 + entiers | ±1.5 |
| Tirs cadrés | 5.5 → 14.5 + entiers | −5.5 → −1.5, +1.5 / +2.5 |
| Tirs vers le but | ≈ 25.5 → 31.5 | ±1.5 → ±8.5 |
| Fautes | 16.5 → 24.5 | ±1.5 / ±2.5 / ±3.5 |
| Hors-jeu | 1.5 → 5.5 | ±1.5 / ±2.5 |
| 2e mi-temps | 0.5 → 3.5 (4.5 selon l'affiche) | ±1 / ±1.5 |

Ligne entière = *push* (remboursé) : le règlement doit utiliser `>` / `<` stricts.

## 3. Ce que nous publions (match réel, 25 marchés)

`result`, `double_chance`, `handicap_asian`, `total_ou`, `home_total`, `away_total`,
`score_exact` (plafonné à 5-5 + « autre » = 37 issues alors que le book en publie 122),
`btts`, `ht_result`, `ht_total_ou`, `h2_result`, `h2_total_ou`, `h2_handicap`,
`corners_total_ou`, `corners_handicap`, `cards_total_ou`, `cards_handicap`,
`shots_on_target_total_ou`, `shots_on_target_handicap`, `shots_total_ou`,
`shots_total_handicap`, `fouls_total_ou`, `fouls_handicap`, `offsides_total_ou`,
`offsides_handicap`.

Sur l'affiche Sevilla–Málaga (663 marchés / 6 441 issues au book) : **25 marchés / 432 issues
publiés = 3,8 % des marchés, 6,7 % des issues**. Deux défauts mesurés sur cette même affiche :
le book cote **7 lignes de handicap**, nous en publions **2** (nos lignes viennent du flux de
liste, pas du catalogue du match) ; et le score exact est tronqué à 37 issues sur 122.

## 4. Répartition de l'offre (relevé Sevilla–Málaga)

| Famille | Marchés | Issues |
| --- | --- | --- |
| Match (score, temps, mi-temps) | 315 | 1 844 |
| Statistiques des joueurs | 84 | 3 018 |
| Corners | 64 | 520 |
| Cartons jaunes | 46 | 219 |
| Hors-jeu · Fautes | 46 | 214 |
| Tirs cadrés · Tirs vers le but | 40 | 221 |
| Dégagements · Touches | 38 | 179 |
| Combinés / autres résultats | 16 | 148 |
| Poteaux, spéciaux, VAR, médicale, remplacements | 21 | 86 |

Triage par faisabilité : **350 marchés / 2 206 issues réglables aujourd'hui** (34 %), 62 / 431
en chronologie de buts (live uniquement), 83 / 317 en statistiques par mi-temps (non stockées),
67 / 320 en statistiques non collectées, 84 / 3 018 en statistiques joueurs (impossible sans
compositions ni stats par joueur), 17 / 149 en combinés et spéciaux.

## 5. Cible réaliste sans nouvelle source de données

Les 11 groupes génériques (1, 8, 17, 2, 15, 62, 99, 2854, 28, 14, 11) appliqués aux six
sous-jeux statistiques, plus les familles « score » déjà identifiées :

| Bloc | Marchés au relevé | Issues |
| --- | --- | --- |
| Familles statistiques génériques (6 sous-jeux × 11 groupes) | 51 | 479 |
| Familles score (score exact 122, résultat+total 66, asiatiques, MT-Fin, 2UP, 3 issues, pair, nul+total, handicap européen…) | 16 | 321 |

Soit **25 → ~70 marchés** sans nouvelle identification. Au-delà, il faut de la donnée
(joueurs, stats par mi-temps) ou la chronologie des buts (live).

## 6. Procédure pour ajouter un marché

1. Nommer le groupe : dictionnaire officiel (`bets_model_short_fr_*.json`) ou relevé de la page.
2. Prouver le sens sur le payload : pair d'issues (type haut / type bas, signe miroir) **et**
   monotonie des cotes sur l'échelle.
3. Ajouter l'échelle bornée dans `src/lib/markets.ts`, la dérivation de préfixe dans
   `splitStatKey()` (totaux *et* handicaps) et la branche de règlement dans `realMatchSettle`.
4. Contrôler hors ligne (`npx tsx`) : nombre de lignes, aucune ligne cotée filtrée, aucune cote
   modèle résiduelle, puis `npx tsc --noEmit` + `npx eslint`.
5. Livrer en **une** PR, merger, mesurer la fiche en production.

## 6 ter. Contrôle sur un payload frais (match 774161632, 2026-12-07)

Payload réel récupéré par l'utilisateur (`recup_cotes_1xbet.py`, ligue 105) : **1 247 issues**,
14 sous-jeux, 174 groupes. Confronté au dictionnaire : **174 groupes nommés, 0 inconnu**
(126 via le dictionnaire + 48 via la constante `BASE`). La couverture de nommage est donc
complète sur des données fraîches, pas seulement sur le payload de référence.

Répartition officielle donnée par le book (`marketEventsCount`) : Tous les marchés 1 247 ·
Populaires 316 · Goals 237 · **Résultat + Total 166** · Total 108 · Intervalles 92 · Marchés
asiatiques 48 · OptionBet 20 · Handicap 18 · Joueurs 2 · Autre 9. `marketType` permet donc de
demander une famille seule (payload plus petit, chargement plus fiable).

Groupes à exposer au lot A, vérifiés sur ce payload : `1` 1x2 (3) · `8` DC (3) · `19` BTTS (4) ·
`11212` 1x2 + BTTS (9) · `11412` DC + BTTS (12) · `11581` 1x2 2UP (3) · `20` Prochain but (15) ·
`104` Comment le but sera marqué (6) · `136` Score exact (122) · `8863` Score exact 17 (17) ·
`2663`/`2665` Résultat + Total (20 / 22) · `87` Total 3 issues (9) · `88`/`89` Total individuel
3 issues (3 / 3) · `9939` Nombre exact (15) · `154` Équipe marquant le dernier but (3) ·
`27` Handicap européen (6) · `99`/`2854` asiatiques (8 / 8) · `2667` Nul + total (8) ·
`852`/`2866`/`2867` Gagne sans encaisser (2 / 2 / 2) · `10103` Expulsion (1 à 2, réglable avec
nos cartons rouges) · `3309`/`3311` Total 1/2 nombre exact (4 / 4) · `2987`/`2989` V1 + Total 1
(4 / 4) · `10106`/`9429` 1X + Total 1 (4 / 4) · `9322` BTTS + résultat double (4).

**À exclure** : `11491`, `11492`, `11514`, `11515` (OptionBet : le joueur choisit sa ligne),
`50` pénalty accordé (nous ne suivons pas les pénaltys), `14` pair/impair (sens des types 182/183
non prouvé), tout `marketType=5` (joueurs).

## 7. Récupérer le dictionnaire complet (fichiers 2 à 150)

`recup_cotes_1xbet.py` et `convertir_cotes.py` ne peuvent pas tourner depuis cet environnement :
`1xbet.com` est géobloqué (TLS coupé, `SSLZeroReturnError`), alors que le CDN `genfiles` répond
depuis un réseau non bloqué. Trois voies :

- exécuter `python convertir_cotes.py --maj` sur un poste non bloqué, puis fournir
  `cotes_1xbet/dictionnaire.json` ;
- récupérer les fichiers `bets_model_short_fr_2..150.json` un par un et les fusionner (lent) ;
- faire télécharger la fusion **par l'application en production** (Vercel atteint 1xBet) et la
  mettre en cache : un seul appel, tous les libellés disponibles pour le back-office.
