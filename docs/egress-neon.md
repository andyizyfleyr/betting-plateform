# Transfert réseau Neon (5 Go / projet / mois) — ce qui a changé

Le plan gratuit Neon facture les octets **sortis de PostgreSQL vers Vercel**
(100 CU-heures, 1 Go de stockage, **5 Go de transfert réseau** par projet et par mois).
Ce document décrit les trois leviers appliqués pour rester très en dessous de cette
limite, sans rien changer aux fonctions joueur ni admin.

## 1. Réconciliation mémoire moins fréquente

Le store mémoire (`src/lib/active-state-cache.ts`) garde en RAM les matchs actifs,
les résultats récents et le carnet de paris en cours. Chaque expiration de TTL
déclenchait une relecture SQL complète.

| Cache | Avant | Après |
|---|---|---|
| Matchs actifs (`ensureMatchStoreHydrated`) | 8 s | **30 s** |
| Résultats corrigibles | 10 s | **45 s** |
| Drapeaux de paris en attente | 15 s | **60 s** |
| Carnet d'exposition | 15 s | **60 s** |
| Échéance des pronostics | 30 s | **60 s** |
| `/api/pulse` (solde, tickets) | 10 s | **30 s** |
| `/api/bets` (mes paris) | 10 s | **30 s** |

Les invalidations explicites restent **immédiates** : pari placé (`notifyNewBetPlaced`),
pari réglé (`notifyBetsSettledOrMutated`), dépôt/retrait, action admin
(`invalidateAllActiveCaches`), rafraîchissement manuel (`force = true`).
Le joueur voit donc toujours son solde et ses tickets instantanément.

Effet : ÷ 3,75 de lectures SQL sur le chemin le plus chaud de la plateforme.

## 2. Projection légère : les JSON lourds ne circulent que pour les lignes utiles

`src/lib/match-hydration-projection.ts` définit `displayHydrationColumns`, utilisé par
la réconciliation mémoire :

```
events       -> seulement si status = 'live'
tick_history -> seulement si status = 'live'
real_stats   -> seulement si source = 'manual'
markets      -> seulement si source = 'manual'
```

Les autres colonnes (score, minute, statut, cotes, équipes, logos, drapeaux) sont
inchangées. Les lignes complètes restent disponibles à la demande via
`src/lib/match-heavy-cache.ts` (`loadMatchHeavyRow` / `loadMatchHeavyRows`, cache de
45 s, 120 lignes max, singleflight) pour :

- `GET /api/matches/[id]` (fiche match : marchés complets, événements, statistiques) ;
- `GET /api/matches/history?matchId=` (chronologie d'un match terminé) ;
- `GET /api/bets` pour une jambe de combiné encore en cours (cash-out).

Effet : les matchs à venir et terminés cessent de transporter des JSON qui ne servent
qu'à la fiche d'un match ouvert. C'est le gain qui grandit le plus avec le nombre de
matchs et la richesse des marchés.

## 3. `markets` n'est plus écrit par le moteur

Les marchés affichés sont **recalculés à l'affichage** (`src/lib/markets.ts` →
`buildMarkets`). La colonne `markets` ne contient que les marchés personnalisés créés
par l'admin ; le moteur ne la réécrit plus lors de ses jalons
(`flushMatchUpdatesBatch` n'envoie plus la colonne). Conséquences :

- aucune écriture inutile, aucune charge JSON dans l'`UPDATE ... FROM (VALUES ...)` ;
- un marché personnalisé ne peut plus être effacé par un tick du moteur ;
- la colonne n'est lue que pour les matchs réels.

## Suppression des `SELECT *` du moteur

Les lectures `db.select().from(matches)` du moteur et des chemins qui écrivent la ligne
(`src/db/engine.ts`, `src/db/virtual-kickoff.ts`, `GET /api/matches/[id]`) utilisent
désormais une liste explicite de colonnes (`fullHydrationColumns`). Plus aucune lecture
« toutes colonnes » implicite : ajouter une colonne à `matches` n'augmente plus
silencieusement le trafic. La nouvelle colonne n'est relue que si elle est ajoutée à la
projection.

## Vérification

Au prochain déploiement, les logs de build affichent (script `prebuild`) :

```
[db-check] tailles · matches … 12 Ko/ligne · …
[db-check] json match · markets≈… · events≈… · stats≈…
[db-check] projection · JSON lourds relus … par réconciliation · évités … (… %) · projection légère = …
```

La ligne `projection` donne directement les octets évités par réconciliation.

## Repères de dimensionnement

- Une réconciliation relit au plus 120 matchs actifs + 32 résultats récents.
- À 30 s de TTL : 120 réconciliations/heure et par instance au maximum.
- À ~40 Ko utiles par réconciliation et 2 instances actives : ~350 Mo/mois, soit
  **14 fois moins** que le quota de 5 Go.
