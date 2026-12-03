# Archivage automatique de l'historique vers R2

Objectif : garder la base Postgres (Neon) petite et rapide, sans jamais perdre une ligne de
l'historique. Les vieux paris réglés sont chiffrés sur Cloudflare R2 puis supprimés de la base.

## Quand

| | |
|---|---|
| Fréquence | **une fois par jour** (`vercel.json`, `15 3 * * *` = 03h15 UTC) |
| Route | `GET /api/cron/archive` |
| Authentification | `Authorization: Bearer $CRON_SECRET` (envoyé automatiquement par le cron Vercel) |
| Manuel | Admin → **Base de données** → *Archiver maintenant* |
| Estimation | `GET /api/cron/archive?dry=1` (admin) : compte les lignes éligibles, n'écrit rien |

## Ce qui est archivé

| Table | Condition |
|---|---|
| `bets` (paris simples) | statut ≠ `pending` **et** `settled_at`/`placed_at` plus vieux que la rétention |
| `combo_bets` (combinés) | idem |
| `prediction_bets` (pronostics) | idem |

Rétention par défaut : **365 jours** (`ARCHIVE_RETENTION_DAYS`, borné entre 30 et 3 650).

**Jamais touchés** : joueurs, soldes, dépôts, retraits, ajustements de solde, matchs, réglages,
questions de pronostic, paris encore en cours (`pending`).

## Garanties

1. **Aucune perte possible** : l'objet R2 est écrit, puis sa taille est vérifiée (`HEAD`).
   La suppression en base n'a lieu qu'après cette vérification. En cas d'échec, la ligne reste
   en base et le passage du lendemain reprend le retard (`ON CONFLICT` inutile : aucune écriture).
2. **Chiffrement** : AES-256-GCM, clé `R2_ARCHIVE_ENCRYPTION_KEY` (32 octets hexadécimaux).
   Le nom de l'objet est authentifié (AAD) : un fichier déplacé ne peut pas être déchiffré.
   Bucket privé uniquement, aucun accès public, aucun fichier en clair.
3. **Débit maîtrisé** : lots de 400 lignes, maximum 5 000 lignes par table et par passage,
   budget de 200 s. Le reliquat est traité le lendemain (ou en cliquant *Archiver maintenant*).
4. **Traçabilité** : chaque passage écrit un état dans `admin_settings`
   (`history_archive_status_v1`) : date, tables, lignes archivées, restant, erreurs.
   Cet état s'affiche dans Admin → Base de données.

## Où sont les fichiers

```
archive/v1/<table>/<AAAA-MM-JJ>/<table>-<premierId>-<dernierId>.enc
```

Exemple : `archive/v1/bets/2026-11-27/bets-1200-1600.enc` (400 paris).

## Restaurer

```bash
node scripts/restore-archive.cjs \
  archive/v1/bets/2026-11-27/bets-1200-1600.enc \
  bets-1200-1600.json
```

Le fichier JSON contient `{ version, table, retentionDays, archivedAt, fromId, toId, rows[] }`.
Pour réinjecter des lignes :

```bash
psql "$DATABASE_URL" -c "\copy bets FROM PROGRAM 'jq -c \".rows[]\" bets-1200-1600.json'"
```

(adapter la liste des colonnes si le schéma a évolué depuis l'archivage).

## Effet sur les ressources

| | Sans archivage | Avec archivage |
|---|---|---|
| Lignes dans `bets` après 3 ans (1 000 paris/jour) | ~1 100 000 | ~365 000 |
| Taille correspondante | ~440 Mo | ~145 Mo |
| Requêtes « Mes paris » | balaient tout l'historique | ne voient que la fenêtre utile |
| R2 | — | quelques Mo par an, bucket privé déjà provisionné |

Coût R2 : négligeable (stockage facturé ~0,015 $/Go-mois, aucun frais d'écriture significatif
à cette volumétrie).
