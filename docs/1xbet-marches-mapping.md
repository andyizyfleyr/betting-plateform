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
