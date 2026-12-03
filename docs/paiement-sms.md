# Paiement par SMS (Bénin)

Nouveau moyen de paiement **sans agrégateur** : le joueur paie en Mobile Money par USSD,
puis saisit l'ID de transaction. Un téléphone Android d'administration lit les SMS de
confirmation du compte marchand et les transmet au serveur, qui rapproche, vérifie et
crédite automatiquement.

> Périmètre : **Bénin uniquement** (`app_user.country_code = 'BJ'`, devise XOF).
> Aucun impact sur les moyens de paiement existants (Stripe, PayPal, Mobile Money manuel,
> SEPA, cartes cadeaux) : le canal est additif et désactivé par défaut.

## 1. Vue d'ensemble

```
Joueur (web)                Serveur Pulse                     Téléphone admin
────────────                ─────────────                     ───────────────
1. montant + numéro  ──►  POST /api/payments/sms   (SMS-XXXXXXXX, expire 30 min)
2. paie par USSD  ────►   Mobile Money de l'opérateur
                          (SIM du compte marchand)
3. ID + montant  ─────►  POST /api/payments/sms/{ref}/submit
                                                            4. SMS de confirmation reçu
                                                              (app fermée comprise)
                                             ◄──────────────  POST /api/sms-gateway/ingest
                          rapprochement + crédit (transaction SQL)
5. suivi 5 s  ────────►  GET /api/payments/sms/{ref} → « crédité »
```

Le téléphone envoie aussi un **signal de vie** chaque minute
(`POST /api/sms-gateway/heartbeat`) : l'admin alerte si le dernier signal dépasse 5 minutes.

## 2. Base de données

Trois tables, créées automatiquement au premier démarrage (`ensureSmsPaymentSchema()`,
marqueur `admin_settings.sms_payment_v1`). Le fichier `migrations/sms-payment.sql` est la
copie de référence.

| Table | Rôle |
| --- | --- |
| `sms_payments` | une demande de paiement : montant exact, numéro à payer, USSD, statut, ID saisi, SMS qui a validé, dépôt créé |
| `sms_inbox` | **tous** les SMS reçus (même non reconnus ou d'expéditeur non autorisé), analyse et résultat du rapprochement |
| `sms_devices` | signal de vie du téléphone : dernier contact, batterie, file locale, compteur de SMS |

Le crédit crée une ligne `deposits` classique (`provider = 'sms'`), visible dans
l'historique du joueur et dans Finance — exactement comme les autres moyens de paiement.

## 3. Règles de sécurité appliquées

| Règle | Implémentation |
| --- | --- |
| Un ID de transaction ne sert qu'une fois | index `UNIQUE` partiel sur `sms_payments.client_txn_ref` + contrôle en transaction |
| Montant strictement identique | comparaison entière `amount_local` (FCFA) : SMS, saisie joueur et demande doivent être égaux ; un écart rejette la soumission |
| Expéditeur du SMS dans une liste blanche | comptes opérateurs + `senderWhitelist` (admin) ; sinon `parse_status = 'ignored_sender'`, jamais transmis |
| SMS reçu dans les 30 minutes | fenêtre `[createdAt − 2 min de tolérance, createdAt + windowMinutes]`, sinon `match_result = 'expired'` |
| Envois du téléphone signés | `hex(HMAC-SHA256(secret, "${timestamp}.${corps}"))`, tolérance anti-rejeu 5 min, comparaison en temps constant |
| Limite de tentatives | 3 soumissions par demande, N/heure/joueur (6 par défaut), 3 paiements ouverts maximum |
| Double validation impossible | verrou `SELECT … FOR UPDATE` sur `sms_payments` + vérification du statut dans la même transaction |
| Ambiguïté | deux paiements du même montant en attente → **aucun crédit automatique** (`match_result = 'ambiguous'`), validation admin |

## 4. API

| Route | Auth | Rôle |
| --- | --- | --- |
| `GET /api/payments/sms` | joueur | configuration publique (numéros, USSD) + paiements en cours |
| `POST /api/payments/sms` | joueur | crée une demande (`amountLocal`, `operator?`, `idempotencyKey`) |
| `GET /api/payments/sms/{ref}` | joueur | statut (sondé toutes les 5 s) |
| `POST /api/payments/sms/{ref}/submit` | joueur | `{ txnRef, amountLocal }` |
| `POST /api/sms-gateway/ingest` | HMAC | lot de SMS du téléphone (max 100) |
| `POST /api/sms-gateway/heartbeat` | HMAC | signal de vie |
| `GET /api/admin/sms-payments` | admin | paiements, SMS, appareil, réglages, statistiques |
| `POST /api/admin/sms-payments` | admin | `validate`, `reject`, `attachSms`, `saveConfig`, `simulateSms` |

## 5. Analyseurs de SMS (un fichier par opérateur)

```
src/lib/sms-payment/parsers/
├── shared.ts     helpers communs (montants, références, noms, téléphones)
├── mtn.ts        MTN Mobile Money
├── moov.ts       Moov Money
├── celtiis.ts    Celtiis Cash
└── index.ts      registre + sélection de l'analyseur
```

Exemple reconnu (Moov Money, SMS réel) :

```
Vous avez reçu 19 750 FCFA le 2026-11-27 15:43:14 de FABRIZZIA MAHOUWENAN ATONDE
+22892361329. Motif : "" Solde : 22,781 FCFA. Ref : 032549536824.
Merci d'utiliser Moov Money.
```

→ montant `19750`, ID `032549536824`, nom « Fabrizzia Mahouwenan Atonde ».

**Adapter un opérateur** = modifier son fichier, rien d'autre. Un SMS non reconnu est
conservé dans `sms_inbox` avec `parse_status = 'unrecognized'`, visible dans l'admin
(section « SMS non reconnus »), et peut être rattaché manuellement.

Test rapide des analyseurs (sans base de données) :

```bash
npx tsx --tsconfig tsconfig.json scripts/test-sms-parsers.ts
```

## 6. Mise en service (admin)

1. **Variable d'environnement** sur Vercel : `SMS_GATEWAY_SECRET` = 32+ caractères aléatoires
   (`openssl rand -hex 32`). Redéployer. La carte admin affiche « Canal armé ».
2. **Admin → Paiement SMS → Configuration** :
   - cocher « Afficher Paiement par SMS dans l'écran de dépôt » ;
   - renseigner pour chaque opérateur le **numéro qui reçoit** et le **code USSD** ;
   - vérifier les **expéditeurs SMS** exacts (ceux affichés par la messagerie du téléphone).
3. **Téléphone** : installer l'APK (`sms-gateway/README.md`), saisir le secret, accepter les
   permissions SMS, désactiver l'optimisation de batterie, appuyer sur « Tester la connexion ».
4. Vérifier dans l'admin : téléphone **En ligne**, puis injecter un SMS de test
   (« Simuler un SMS ») pour valider le moteur de rapprochement.

## 7. Parcours joueur

1. `Paramètres → Déposer des fonds` → **Paiement par SMS**.
2. Étape 1 : montant exact, numéro à payer, code USSD (boutons Copier). La demande est créée
   dès l'ouverture (valable 30 minutes).
3. Étape 2 : ID de transaction + montant envoyé.
4. Étape 3 : attente avec statut en direct (vérification toutes les 5 s) → crédit ou échec
   motivé (expiré, refusé, montant différent, ID déjà utilisé).

Le joueur peut fermer la fenêtre : le crédit se fait de toute façon et apparaît dans
l'historique (`/parametres/transactions`).

## 8. Recette avant mise en production

| # | Scénario | Attendu |
| --- | --- | --- |
| 1 | SMS de test injecté, montant exact, ID soumis | crédit immédiat + ligne `deposits` + bonus de dépôt |
| 2 | Même SMS renvoyé par le téléphone | `duplicate` : aucun second crédit |
| 3 | Montant du SMS ≠ montant demandé | `amount_mismatch`, aucun crédit, SMS visible en admin |
| 4 | ID déjà utilisé sur un autre paiement | soumission refusée (409) |
| 5 | SMS reçu 40 min après la création | `expired`, aucun crédit |
| 6 | Expéditeur inconnu | `ignored_sender`, SMS conservé en base |
| 7 | Deux paiements du même montant en attente | `ambiguous`, validation manuelle requise |
| 8 | Envoi sans signature / horodatage ancien | 401 |
| 9 | Téléphone éteint 6 minutes | carte admin en alerte rouge |
| 10 | Retour en ligne après coupure | file locale renvoyée, aucun doublon |

## 9. Limites connues

- Le service au premier plan reste soumis à la politique constructeur (MIUI, EMUI…). Sur ces
  téléphones, autoriser explicitement l'application en arrière-plan.
- Un SMS reçu sur une **autre SIM** que celle configurée n'aide pas : la liste blanche
  d'expéditeurs reste la seule protection.
- Les SMS opérateurs changent de format sans préavis : surveiller « SMS non reconnus ».
- Le téléphone doit rester alimenté ; l'alerte « hors ligne » est le garde-fou.
