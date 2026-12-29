# Plan de migration : `doublePrecision` → `numeric(18, 6)`

## 1. Contexte & risque actuel

Toutes les colonnes monétaires historiques de [schema.ts](../src/db/schema.ts) utilisent `doublePrecision` (`float8`, IEEE 754). Le code compense déjà via `roundEurPivot()` et `ROUND((...)::numeric, 6)::float8` en SQL, mais les sommes/comparaisons sur `float8` exposent structurellement à des résidus de représentation binaire (`1e-12` à `1e-15`).

## 2. Inventaire des colonnes concernées

| Table | Colonnes (`float8` → `numeric(18, 6)`) | Notes |
| --- | --- | --- |
| `app_user` | `balance`, `bonus_locked`, `bonus_granted`, `stake_limit` | Conserver `CHECK (balance >= 0)` et `CHECK (bonus_locked >= 0)` |
| `bets` | `stake`, `potential_win`, `cash_out_amount`, `stake_returned` | `odds`, `closing_odds`, `payout_multiplier` peuvent passer en `numeric(10, 4)` |
| `prediction_bets` | `stake`, `potential_win`, `cash_out_amount` | `odds` → `numeric(10, 4)` |
| `combo_bets` | `stake`, `potential_win`, `cash_out_amount` | `base_odds`, `total_odds` → `numeric(12, 4)`, `boost_pct` → `numeric(6, 2)` |
| `deposits` | `amount` | Pivot EUR 6 décimales |
| `withdrawals` | `amount` | Pivot EUR 6 décimales |
| `wallet_adjustments` | `amount` | Signé (crédit > 0, débit < 0) |
| `sms_payments` | `amount_eur` | `amount_local` et `client_declared_amount` sont déjà `integer` (FCFA) |
| `promo_codes` / `promo_redemptions` | `amount` | Tables DDL créées dans `promo-codes.ts` |

*(Déjà sain : `transfer_codes.amount` et les montants FCFA de `sms_payments`.)*

## 3. Étape 0 — Audit préalable (lecture seule)

Exécuter [audit-money-precision.sql](../scripts/audit-money-precision.sql) sur une copie ou une connexion PostgreSQL de production **en lecture seule** pour repérer :
- toute valeur `NaN`, `Infinity`, `-Infinity` ou négative inattendue ;
- toute valeur présentant plus de 6 décimales significatives (résidu flottant) ;
- tout écart entre `SUM(amount)` des dépôts/retraits/ajustements et les soldes courants.

## 4. Stratégie sans coupure (Expand / Backfill / Switch / Contract)

1. **Expand (SQL non bloquant)** :
   - Ajouter pour chaque colonne `col` une colonne `col_num numeric(18, 6)` nullable (sans réécrire la table).
   - Installer un trigger `BEFORE INSERT OR UPDATE` qui synchronise `col_num := ROUND(col::numeric, 6)`.
2. **Backfill par lots** :
   - Mettre à jour par tranches de `5 000` lignes (par `id`), avec pause courte pour ne pas saturer le pool Neon/Prisma.
   - Vérifier `COUNT(*) WHERE col_num IS NULL = 0` et `MAX(ABS(col - col_num::float8)) < 1e-6`.
3. **Switch applicatif** :
   - Basculer `schema.ts` vers `numeric("...", { precision: 18, scale: 6, mode: "number" })` (ou parseur strict) et retirer les casts `::float8` après vérification sur staging/PGlite.
   - Rejouer toute la batterie de tests monétaires (`test:currency`, `test-transfer-engine.cjs`, `test-wallet-projection.cjs`, `test-settlement-missing-score.cjs`).
4. **Contract (après période d'observation)** :
   - Basculer `NOT NULL` et les contraintes `CHECK`, supprimer les triggers et renommer les anciennes colonnes lors d'une fenêtre de maintenance courte (ou `ALTER TABLE` atomic sous `lock_timeout = '2s'`).

## 5. Rollback

Tant que l'étape **Contract** n'est pas exécutée, le retour arrière consiste simplement à redéployer la version applicative précédente : les colonnes `float8` d'origine restent intégralement maintenues.
