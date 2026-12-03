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

## 4. Panneau d'administration : payload mis en cache 10 s

`GET /api/admin` est interrogé **toutes les 5 s** par l'interface d'administration et
relisait à chaque fois : tous les joueurs, 300 paris, 200 dépôts, 200 retraits, 200 matchs
(JSON compris), 200 questions, 300 paris pronostics, 200 combinés **et** les 600 derniers
paris pour l'aperçu IA. C'était le plus gros poste de transfert réseau de la plateforme.

- Le payload complet est servi depuis la RAM pendant **10 s** (`src/lib/admin-panel-cache.ts`).
- L'aperçu IA (`getAdminMlOverview`, 600 paris + 50 joueurs) est mis en cache **60 s**.
- Toute mutation admin (`POST /api/admin`) vide les deux caches immédiatement.
- Listes réduites aux plus récentes : paris 200, dépôts/retraits 100, matchs 100 + 40,
  questions 120, paris pronostics 200, combinés 120.
- Les matchs de l'admin sont lus avec la projection d'affichage, sans `tick_history`.
- `requireAdmin` ne lit plus que `id` et `role` du compte admin (au lieu de la ligne entière).

## 5. Historique et pronostics : 30 s de fraîcheur au lieu de 5 s

`/api/matches/history` reconstruit sa liste à partir de **240 matchs terminés** (avec leurs
événements) : à 5 s de TTL, c'était plusieurs centaines de Ko par instance et par minute
dès qu'un visiteur consultait les résultats. Le TTL passe à **30 s** (idem pour le catalogue
des pronostics) ; la fiche d'un match précis reste relue individuellement.

## 6. Compaction des matchs terminés anciens

Nouvelle maintenance (`compactOldFinishedMatches`, toutes les 10 min, quasi toujours 0 ligne) :
au-delà de **120 jours** (`MATCH_EVENTS_RETENTION_DAYS`, réglable de 30 à 3650), un match
terminé conserve score, équipes, cotes d'ouverture/clôture et date, mais perd `events`,
`tick_history`, `real_stats` et `scripted_events`. Les pages « Résultats » restent exactes ;
seule la chronologie détaillée d'un match très ancien n'est plus disponible.

C'est ce qui garantit que la table `matches` — et donc les lectures d'historique — ne
grossissent pas indéfiniment sur des mois d'exploitation.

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
[db-check] matchs · chronologie conservée 120 j · … match(s) plus ancien(s) · … de JSON à libérer
```

La ligne `projection` donne directement les octets évités par réconciliation.

## Compteur d'octets par route (Admin · Base de données)

Onglet **Admin → Base de données → carte « Transfert réseau par route »** :

- octets **réellement renvoyés par PostgreSQL**, mesurés à la sortie du pool `pg`
  (`src/lib/db-egress-meter.ts`), attribués à la route HTTP appelante ;
- totaux depuis le démarrage de l'instance (durée affichée), débit horaire,
  projection mensuelle et % du quota de 5 Go ;
- tableau des 15 routes les plus coûteuses : requêtes, lignes, octets, octets/heure, part ;
- bouton **Remettre à zéro**.

Attribution : l'`AsyncLocalStorage` est volontairement stocké sur `globalThis`, car Next.js
compile chaque route dans son propre bundle (plusieurs copies du module coexistent dans le
même processus). La route est **capturée au moment de l'appel SQL**, pas après `await` : `pg` résout ses
promesses depuis le callback de la socket TCP, une ressource créée bien avant la requête,
où le contexte ALS n'existe plus. C'est cette capture qui rend l'attribution fiable, y
compris avec des requêtes concurrentes. Si aucun contexte n'existe (vraie tâche de fond),
la requête est rattachée à la dernière route déclarée il y a moins d'une seconde ; la carte
affiche le nombre d'appels de route tracés et le nombre d'attributions par ce repli.

Limites assumées, affichées dans la carte : chiffres **par instance** (une instance froide
repart de zéro), octets estimés sur la taille utile des lignes (sans l'en-tête du protocole),
et un seau « (non attribué) » pour les requêtes hors routes instrumentées (tâches de fond,
amorçage du schéma). Le compteur lui-même ne fait **aucune requête SQL**.

## Repères de dimensionnement

- Une réconciliation relit au plus 120 matchs actifs + 32 résultats récents.
- À 30 s de TTL : 120 réconciliations/heure et par instance au maximum.
- À ~40 Ko utiles par réconciliation et 2 instances actives : ~350 Mo/mois, soit
  **14 fois moins** que le quota de 5 Go.

Ordres de grandeur mensuels après ces changements (site fréquenté, panneau admin ouvert
plusieurs heures par jour) :

| Poste | Avant | Après |
|---|---|---|
| Réconciliation des matchs | ~1,5 Go | ~0,35 Go |
| Panneau admin (poll 5 s) | > 5 Go | ~0,5 Go |
| Historique (240 matchs, TTL 5 s) | ~1 Go | ~0,15 Go |
| Fiche match / combinés | ~0,2 Go | ~0,05 Go |
| Archivage R2 + retraitement IA | ~0,05 Go | ~0,05 Go |
| **Total** | **> 8 Go** | **≈ 1,1 Go** |
