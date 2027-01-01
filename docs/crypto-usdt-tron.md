# Dépôt USDT (TRON / TRC20) — documentation du module

Module de dépôt USDT vérifié on-chain, intégré sans reconstruire l'application :
mêmes conventions que le paiement par SMS (demande idempotente, verrous SQL,
bonus de dépôt dans la transaction de crédit, DDL idempotente au démarrage).

## 1. Plan d'intégration (adapté à l'existant)

Constats de l'exploration :

| Besoin | Réutilisation dans l'existant |
|---|---|
| Comptable | Table `deposits` (`provider = 'crypto'`, réf. `tron:<ref>`) + index unique `(provider, provider_ref)` déjà en base |
| Bonus | `grantDepositBonusInTx` dans la même transaction que le crédit |
| Idempotence | Patron SMS : colonne `idempotency_key` unique + `extractIdempotencyKey` + rejeu renvoyant l'existant |
| Concurrence | Verrous `FOR UPDATE` (`crypto_deposits` → `app_user`), `lock_timeout` 2500 ms |
| Schéma | `ensure*Schema()` + marqueur `admin_settings`, appelé par `ensureSeeded()` (comme `sms_payment_v1`) |
| Réglages | Cache admin synchrone (`getAdminSettingSync`) — nouvelle clé `crypto_payment`, adresse en variable d'environnement |
| UI web | `buildDepositOptions`, sheet type SMS (polling 5 s), lib `qrcode` déjà présente |
| UI mobile | Même contrat API, sheet RN portée du SMS (QR SVG + `expo-clipboard`) |
| Maintenance | `maintenanceBlock(req, "deposits")`, `requireUserId`, `checkRateLimit` |

Décisions structurantes :

- **Adresse de réception partagée** (variable d'environnement
  `CRYPTO_TRON_RECEIVING_ADDRESS`), figée sur chaque demande. Le lien
  TXID ↔ demande + montant exact empêchent tout rattachement frauduleux.
  Pas d'adresse par utilisateur : aucune clé privée n'est générée ni gérée
  par l'application.
- **Le montant saisi n'est jamais une preuve** : seul le transfert on-chain
  vérifié (token, destinataire, montant micro-USDT exact, confirmations)
  déclenche le crédit, au **taux EUR/USDT figé à la création**.
- **Un dépôt = une écriture ledger** : `crypto_ledger_entries.crypto_deposit_id`
  est unique en base ; le double crédit est impossible même sous course.

## 2. Architecture

```
Joueur (web/mobile)
  │  POST /api/payments/crypto            { amountUsdt, idempotencyKey }
  │  GET  /api/payments/crypto/[ref]      (statut, re-vérifie si en cours)
  │  POST /api/payments/crypto/[ref]/submit { txHash }
  ▼
DepositService ──────────────► crypto_deposits ──► crypto_deposit_events (append-only)
  │  verifyTransactionByTxid (hors transaction SQL)
  ▼
TransactionVerificationService ──► TronGridClient (gettransactionbyid, getnowblock)
  │  confirmed / detected / invalid(code)
  ▼
LedgerService.creditCryptoDepositInTx  (UNE transaction PG)
  ├─ INSERT deposits (provider='crypto', onConflictDoNothing)
  ├─ UPDATE app_user.balance (+ grantDepositBonusInTx)
  ├─ INSERT crypto_ledger_entries (UNIQUE crypto_deposit_id)
  └─ UPDATE crypto_deposits → credited + événement 'credited'

BlockchainMonitoringService : sync des transferts TRC20 reçus (journal
crypto_blockchain_events, 1 TXID = 1 ligne) + re-vérification des demandes
en cours. Ne crédite jamais directement.
DepositHistoryService : liste joueur + chronologie immuable.
```

États joueur : `awaiting_transfer` (en attente) → `verifying` (vérification en
cours) → `detected` (détectée, confirmations insuffisantes) → `credited`
(confirmée/créditée) ; rejets : `invalid`, `already_used`, `expired`,
`failed` (tentatives épuisées).

## 3. Services (`src/lib/crypto-payment/`)

| Fichier | Rôle |
|---|---|
| `config.ts` | Réglages (`crypto_payment`), validation Base58Check TRON, TXID, conversions décimales exactes en micro-USDT (BigInt), adresse env, activation |
| `tron.ts` | Client TronGrid lecture seule + parseurs purs (`TriggerSmartContract`/`transfer`, liste TRC20). Panne réseau ⇒ `TronNetworkError`, jamais confondue avec « introuvable » |
| `verification.ts` | `TransactionVerificationService` : `evaluateTransfer` pure (existence → exécution → contrat USDT officiel → destinataire → montant exact → antériorité → confirmations) + `verifyTransactionByTxid` (client injecté) |
| `ledger.ts` | `LedgerService` : crédit atomique, écriture ledger immuable, journal blockchain, événements |
| `deposit-service.ts` | `DepositService` : création idempotente, soumission TXID (tentatives, limites horaires, expiration paresseuse), application des décisions |
| `monitoring.ts` | `BlockchainMonitoringService` : `syncCryptoTransfers`, `runCryptoMonitoringTick` (point d'entrée cron) |
| `history.ts` | `DepositHistoryService` : historique + chronologie |
| `schema.ts` | DDL idempotente des 4 tables + marqueur `crypto_payment_v1` |
| `index.ts` | Façade des 5 services nommés |

## 4. Base de données

Tables ajoutées (aucune existante modifiée) — DDL dans
`src/lib/crypto-payment/schema.ts` (auto-appliquée) et `migrations/crypto-deposits.sql`
(version manuelle/preprod, strictement équivalente) :

- `crypto_deposits` : demandes (montants micro-USDT entiers, taux figé,
  statuts, TXID, tentatives, expiration). Index uniques : `ref`,
  `tx_hash` partiel, `(user_id, idempotency_key)` partiel.
- `crypto_blockchain_events` : journal append-only des transferts vus sur
  l'adresse (TXID unique), même sans demande correspondante.
- `crypto_ledger_entries` : écritures comptables immuables (montant reçu,
  taux, EUR crédité, bonus, solde après). `crypto_deposit_id` unique.
- `crypto_deposit_events` : chronologie append-only de chaque demande.

Le crédit écrit aussi dans `deposits` (historique joueur, totaux et admin
existants inchangés).

## 5. Configuration de l'environnement de test

```bash
# 1) Variables (voir .env.example)
CRYPTO_TRON_RECEIVING_ADDRESS=T...        # adresse TRON valide (testnet pour essais réels)
TRONGRID_API_KEY=                          # optionnel, recommandé en production
TRONGRID_API_BASE=https://api.trongrid.io  # https://api.nileex.io pour Shasta/Nile

# 2) Onglet admin « Dépôt USDT » (/admin/crypto-payments) : activer le canal,
#    usdtEurRate, minUsdt/maxUsdt, requiredConfirmations (19 par défaut),
#    windowMinutes... L'onglet affiche aussi l'état de l'adresse env.
#    (Compatibilité : l'ancienne case « USDT (TRON) » des moyens de paiement
#    génériques active aussi le canal, avec les valeurs par défaut.)
#    NB : le contrat code vise le mainnet USDT TRC20 ; sur un réseau de test,
#    aligner TRONGRID_API_BASE et la constante contrat avant tout essai réel.

# 3) Tests automatisés (sans réseau ni base externe)
npm run test:crypto        # décision pure + client injecté + ledger PGlite

# 4) Test manuel de bout en bout
npm run dev
#   → créer un compte test, déposer 5 USDT (TRC20) vers l'adresse affichée,
#   → coller le TXID, observer : verifying → detected → credited,
#   → vérifier : solde, historique joueur (`USDT (TRON)`), ligne `deposits`,
#     écriture `crypto_ledger_entries`, événements `crypto_deposit_events`.
```

## 6. Résultats des tests

`npm run test:crypto` — tous verts :

- conversions micro-USDT exactes, adresses Base58Check valides/invalides ;
- parseur TronGrid (`transfer(address,uint256)`, TRX natif, réponse vide) ;
- les 10 cas obligatoires : TXID inexistant, transaction en échec on-chain,
  mauvais réseau (TRX), mauvais token, mauvais destinataire, non confirmée
  (`detected`), TXID déjà enregistré, montant incohérent, antériorité,
  cas nominal confirmé ;
- panne réseau TronGrid (`TronNetworkError`, jamais un rejet) ;
- PGlite : crédit nominal (9,66 EUR pour 10,5 USDT × 0,92), rejeu idempotent
  sans double crédit, **deux vérifications simultanées → un seul crédit**,
  invariants ledger/dépôts.

Non-régression vérifiée : `npm run typecheck` (web + party), typecheck mobile,
`npm run test:currency`, build de production (avec `APP_ORIGIN`).

## 7. Fichiers créés / modifiés

Créés : `src/lib/crypto-payment/{config,tron,verification,ledger,deposit-service,monitoring,history,schema,index}.ts`,
`src/app/api/payments/crypto/{route,[ref]/route,[ref]/submit/route}.ts`,
`src/components/crypto-payment-sheet.tsx`,
`mobile/src/components/crypto-payment-sheet.tsx`,
`migrations/crypto-deposits.sql`, `scripts/test-crypto-deposit.ts`, ce document.

Modifiés : `src/db/schema.ts` (4 tables + types), `src/db/seed.ts` (hook DDL),
`src/lib/admin-settings.ts` (réglage `crypto_payment`),
`src/lib/payments.ts` + `src/app/api/payments/route.ts` (flag `crypto`),
`src/app/api/wallet/route.ts` (libellé), `src/lib/api.ts` + `mobile/src/lib/api.ts`
(client crypto), `src/lib/deposit-options.ts` + `mobile/src/lib/deposit-options.ts`,
`src/app/(main)/parametres/depot/page.tsx`, `mobile/app/(main)/parametres/depot.tsx`,
`src/components/admin/admin-tabs.tsx` (libellés),
`src/components/admin/crypto-payments-tab.tsx` + `src/app/api/admin/crypto-payments/route.ts`
+ page `/admin/crypto-payments` (onglet de configuration dédié, ajouté après coup :
la case générique des moyens de paiement ne pilotait pas l'activation),
`.env.example`, `package.json` (script `test:crypto`).

## 8. Contrôles de sécurité restant à effectuer (avant mise en production)

- [ ] **Taux de change** : le taux EUR/USDT est administratif et figé par
      demande. Brancher une source de cours fiable (ou revue manuelle
      quotidienne) et borner l'écart accepté ; jamais de taux côté client.
- [ ] **TronGrid** : clé API dédiée + quotas ; surveiller les 429 (le client
      les remonte en `TronNetworkError`, sans rejet du dépôt). Envisager un
      fournisseur de secours ou un nœud propre pour la re-vérification.
- [ ] **Monitoring continu** : planifier `runCryptoMonitoringTick` (cron)
      pour rapprocher les dépôts des joueurs absents ; alertes si des
      transferts arrivent sans demande (journal blockchain).
- [ ] **Adresse de réception** : portefeuille dédié, seed/key **hors**
      application, procédure de rotation documentée (les demandes ouvertes
      gardent l'ancienne adresse figée), contrôle des retraits du hot wallet.
- [ ] **Réorganisation de chaîne / faux confirmations** : seuil de
      confirmations prudent (19 ≈ plafond SR TRON) ; rejouer les
      `detected` restés sans suite.
- [ ] **Conformité** : limites et journalisation alignées sur les obligations
      du site (KYC/AML, plafonds par devise du compte joueur si souhaité).
- [ ] **Charge** : `GET [ref]` re-vérifie au plus toutes les ~8 s par demande ;
      dimensionner TronGrid/PostgreSQL (index `crypto_deposits_status_idx`).
- [ ] **Revue de code indépendante** du flux de crédit et test avec un vrai
      transfert de faible montant sur mainnet avant activation publique
      (`crypto_payment.enabled = false` par défaut).
