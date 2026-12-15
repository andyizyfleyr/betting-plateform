# Migration vers Cloudflare Workers (OpenNext)

Ce document décrit l'état de la migration du front Next.js vers Cloudflare Workers,
les commandes de déploiement, et la checklist de bascule. Le Worker PartyKit
(`wrangler.party.jsonc`) reste un déploiement séparé.

## Architecture cible

| Composant | Ancien | Nouveau |
| --- | --- | --- |
| Front Next.js (SSR/API) | Vercel Functions + Edge Middleware | Worker OpenNext `.open-next/worker.js`, assets via `ASSETS` |
| Cron quotidien | `vercel.json` → `/api/cron/archive` | `triggers.crons` + handler `scheduled` du Worker |
| Base Postgres | `DATABASE_URL` (Vercel) | `DATABASE_URL` **ou** binding Hyperdrive `HYPERDRIVE` |
| Cache CDN | en-têtes `Vercel-CDN-Cache-Control` | `CDN-Cache-Control` + `Cache-Control` (Cloudflare honore `CDN-Cache-Control`) |
| Purge de tags | `invalidateByTag` | Pas d'équivalent : invalidation mémoire + TTL courts (`response-cache.ts`) |

## Fichiers ajoutés

- `wrangler.jsonc` — config du Worker web (`pulse-bet-web`, `cloudflare-worker.ts`,
  `nodejs_compat`, binding `HYPERDRIVE`, assets `.open-next/assets`, cron).
- `wrangler.party.jsonc` — ancien fichier du Worker PartyKit, renommé (le `main`
  `party/index.ts`, sa classe `Main` et son `APP_URL` ne changent pas).
- `cloudflare-worker.ts` — wrapper : réexport du handler OpenNext + `scheduled()`.
- `cloudflare-worker.types.d.ts` — types locaux du runtime (sans reference globale
  `@cloudflare/workers-types`, qui redéclarerait `Request`/`Response` et casserait
  `req.json()` dans le projet).
- `open-next.config.ts` — `defineCloudflareConfig()`. Aucun cache ISR/tag persistant
  à configurer : les pages sont `force-dynamic` et la fraîcheur est gérée par
  `Cache-Control` + caches mémoire.
- `public/_headers` — en-têtes applicatifs (`Content-Type`, `Cache-Control`,
  `Content-Disposition`) que les `headers()` de `next.config.ts` n'appliquent pas
  aux assets servis par le binding `ASSETS`.
- `src/lib/after-registry.ts`, `src/lib/after-server.ts` — pont `after()` vers les
  modules partagés (voir ci-dessous).

## Commandes

```bash
npm install
npm run build            # next build (Turbopack)
npm run deploy           # opennextjs-cloudflare build && opennextjs-cloudflare deploy
npx wrangler deploy --dry-run   # vérification de bundle sans déployer
npm run party:deploy     # Worker PartyKit (déploiement séparé)
```

`npm run dev` reste `next dev`. Pour tester les bindings Cloudflare en local,
`next.config.ts` appelle `initOpenNextCloudflareForDev()` en développement.

## `after()` dans les modules partagés

`src/lib/odds-1xbet.ts` est importé à la fois par les route handlers et par des
composants client (affichage des cotes). Next refuse d'importer `after()` depuis
un module atteint par un composant client. Le travail de pricage est donc planifié
via `scheduleAfter()` :

1. `src/lib/after-server.ts` enregistre `after` dans
   `globalThis.__pulseAfterScheduler` (importé par `src/db/index.ts` et par
   `src/proxy.ts`, donc chargé avant tout handler).
2. `scheduleAfter(task)` délègue au registre. En rendu client (jamais exécuté),
   la promesse est absorbée plutôt que laissée rejetée.

Les autres modules serveurs (`partykit`, `push-notifications`, `sync-throttle`,
`visitor-activity`, routes cron) importent `after()` directement : ils ne sont
jamais atteints par un composant client.

## Middleware

`src/proxy.ts` reste le point d'entrée de la garde d'authentification. OpenNext
l'exécute comme *Node.js middleware* (avertissement du build : support
expérimental, non maintenu par l'équipe OpenNext). Le comportement est le même,
mais ce n'est plus l'isolate « Edge » de Vercel : les appels HTTP sortants
(mêmes fonctions que le SSR) sont autorisés.

## `vercel.json`

Le fichier reste dans le dépôt à titre de référence historique ; il n'est plus
lue par le Worker. Le cron quotidien est désormais déclaré dans
`wrangler.jsonc` et exécuté par `cloudflare-worker.ts`.

## Cron

`wrangler.jsonc` déclare `15 3 * * *` → `/api/cron/archive`, via le handler
`scheduled` de `cloudflare-worker.ts` (authentification `CRON_SECRET`, même logique
que l'ancien cron Vercel ; l'endpoint vérifie lui-même le secret).

Le tick de prix (`/api/cron/tick`) n'est **pas** ajouté au Worker : il reste piloté
par ses planificateurs externes existants (cron-job.org toutes les ~25 min et le
workflow GitHub `virtual-heartbeat`, en mode léger).

## Origines

- `APP_ORIGIN` (variable Cloudflare) surcharge l'origine publique utilisée dans
  `layout.tsx` et comme repli de `resolvePublicOrigin()` des routes Expo
  (`/api/expo`, `/api/admin-expo`). Par défaut : `https://be-plateform.vercel.app`.
- Les applications mobiles lisent déjà `EXPO_PUBLIC_API_URL` / `EXPO_PUBLIC_ADMIN_UPDATES_URL` :
  elles n'ont qu'à être reconstruites avec l'URL du Worker. Les valeurs hardcodées
  par défaut (app.json, eas.json, scripts) restent le domaine Vercel tant que la
  cutover n'est pas faite.

## À vérifier avant cutover

1. `APP_URL` du Worker PartyKit (`wrangler.party.jsonc`) doit pointer vers le nouveau
   domaine : les alarmes du salon `live-matches` y POSTent `/api/realtime/tick`.
2. `PARTYKIT_HOST` / `NEXT_PUBLIC_PARTYKIT_HOST` restent ceux du Worker PartyKit
   (déjà un `*.workers.dev`) ; `src/lib/partykit.ts` n'utilise plus la valeur de
   production que côté serveur.
3. `HYPERDRIVE` : le binding pointe déjà vers la même configuration que le Worker
   PartyKit. `DATABASE_URL` reste un repli.
4. Le pool `pg` reste `PG_SERVERLESS_POOL_MAX=2` (adapté aux poolers). `nodejs_compat`
   est requis et déclaré.
5. Images : `next/image` reste utilisé dans 4 composants. Sans binding `IMAGES`, les
   URLs distantes passent par le loader par défaut (téléchargement + redimensionnement
   dans le Worker) ; à décider avant la mise sous charge.

## Différences de comportement assumées

- Pas de purge CDN par tag : `purgeEdgeCacheTags()` est un no-op documenté ; les
  caches mémoire sont invalidés à chaque mutation admin.
- L'interface admin « changer de base de données » renvoie `501 MANUAL_DATABASE_SWITCH` :
  sur Cloudflare, le changement se fait via le tableau de bord (variables / binding
  Hyperdrive) puis un redeploy.
- Les scripts `prebuild` qui contactaient R2/Postgres sous `VERCEL=1` sont des no-ops
  hors Vercel ; à relancer manuellement si nécessaire (`npm run r2:upload-public`).
