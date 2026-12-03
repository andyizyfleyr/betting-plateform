# Passer de Prisma Postgres à Neon

Deux cas de figure. Le script `scripts/db-migrate.ts` couvre les deux.

---

## Cas 1 — Prisma Postgres est bloqué (quota atteint) : remettre le site en ligne tout de suite

La base Prisma ne répond plus : aucun export n'est possible pour l'instant. On redémarre sur Neon
(le site recrée son schéma tout seul), puis on recopie les données plus tard.

### 1. Créer la base Neon

1. [console.neon.tech](https://console.neon.tech) → **New Project**
2. Région : `eu-west-2` (Londres) ou `us-east-1` — le plus proche de la région Vercel du projet
3. Récupérer la **connection string poolée** (bouton *Connection string*, case *Pooled connection*) :

```
postgresql://user:motdepasse@ep-xxx-pooler.eu-west-2.aws.neon.tech/neondb?sslmode=require
```

### 2. Basculer Vercel

1. Vercel → projet `be-plateform` → **Settings → Environment Variables**
2. Remplacer la valeur de `DATABASE_URL` par l'URL Neon poolée (Production + Preview)
3. **Redeploy** (Deployments → ⋯ → Redeploy)

Au premier appel, l'application crée toutes ses tables et son compte administrateur
(`ADMIN_EMAIL` / `ADMIN_PASSWORD` déjà présents dans les variables Vercel). Le site remarche,
mais sans les joueurs, paris et transactions existants.

### 3. Récupérer les données Prisma dès que la base répond

Une fois le quota Prisma débloqué (réinitialisation mensuelle, ou passage temporaire au plan
supérieur) :

```bash
npx tsx scripts/db-migrate.ts \
  "postgresql://…prisma…" \
  "postgresql://…neon…?sslmode=require" \
  --no-truncate
```

- `--no-truncate` est **obligatoire** ici : Neon a reçu de nouveaux joueurs et de nouveaux paris
  depuis la bascule, il ne faut pas les effacer. Les lignes déjà présentes sont conservées,
  seules les anciennes sont ajoutées (conflits ignorés).
- Le script vérifie les compteurs à la fin et affiche un tableau source / cible.

#### Sans terminal : le bouton « Cette URL → base active »

Admin → **Base de données** → *Autre base de données* : choisis le sens
**« Cette URL → base active »**, colle l'URL Prisma, clique **Tester la connexion**, puis
**Importer dans la base active**. Le serveur Vercel lit l'ancienne base et recopie les tables
dans Neon (`ON CONFLICT DO NOTHING` : les joueurs créés entre-temps ne sont pas écrasés).

- Laisse la case « Vider les tables de la base de destination » **décochée**.
- Un transfert est limité à ~45 s : si des tables apparaissent dans « Reportées », relance
  simplement l'import, il continue sans doublon.
- Le mode inverse (« Base active → cette URL ») sert à faire une copie de secours.

> Tant que Prisma ne répond pas, le script s'arrête immédiatement avec le message
> « La base source est injoignable » : rien n'est écrit sur Neon.

---

## Cas 2 — Les deux bases répondent : migration propre

```bash
# 1. Simulation : liste les tables et le nombre de lignes
npx tsx scripts/db-migrate.ts "URL_PRISMA" "URL_NEON" --dry-run

# 2. Migration (la cible est vidée puis remplie)
npx tsx scripts/db-migrate.ts "URL_PRISMA" "URL_NEON"
```

Le script :

1. installe le schéma complet sur Neon avec le bootstrap de l'application ;
2. vide les tables de la cible (sauf `--no-truncate`) ;
3. copie les données table par table, par lots de 500, avec plusieurs passes pour respecter
   les clés étrangères ;
4. réaligne les séquences `id` (sinon la première inscription entrerait en conflit) ;
5. compare le nombre de lignes source / cible et échoue si une table est incomplète.

Ensuite : `DATABASE_URL` = URL Neon dans Vercel, puis redéploiement.

---

## Options utiles

| Option | Effet |
|---|---|
| `--dry-run` | affiche le plan, n'écrit rien |
| `--no-truncate` | ne vide pas la cible (fusion, conflits ignorés) |
| `--tables=bets,app_user` | ne copie que certaines tables |

Les URL peuvent aussi passer par `SOURCE_DATABASE_URL` et `TARGET_DATABASE_URL`.

---

## Après la migration

| Vérification | Où |
|---|---|
| Site accessible, connexion admin | page d'accueil + `/admin` |
| Base bien celle de Neon | Admin → **Base de données** (hôte affiché) |
| Connexion poolée détectée | Admin → Base de données → « connexion poolée » |
| Sauvegarde de sécurité | Admin → Base de données → **Télécharger la sauvegarde (.sql)** |

Pense ensuite à supprimer l'ancien projet Prisma Postgres, et à garder `DATABASE_URL` (Neon poolée)
dans les trois environnements Vercel (Production, Preview, Development).

---

## Base neuve : ce qui est créé, ce qui ne l'est plus

Au premier appel sur une base vide, `ensureSeeded()` crée le schéma complet, le compte
administrateur (`ADMIN_EMAIL` / `ADMIN_PASSWORD`) et les questions de pronostic.

Les données de démonstration (compte joueur `demo@pulse.app` au mot de passe public, paris
fictifs) **ne sont plus créées** : elles ne le sont que si `SEED_DEMO_DATA=1` (développement).
Sur une base existante, un compte `demo@pulse.app` résiduel est supprimé automatiquement une
fois (marqueur `demo_purge_v1` dans `admin_settings`), avec ses paris, dépôts, retraits et
ajustements de solde.

À chaque build, les logs Vercel affichent l'état réel de la base :

```
[db-check] OK · <host> · <base> · PostgreSQL x.y · N table(s) · schéma Pulse présent
[db-check] data · joueurs=1 · admins=1 · compte démo=0 · matchs=… · pronostics=… · paris=0 · dépôts=0
```
