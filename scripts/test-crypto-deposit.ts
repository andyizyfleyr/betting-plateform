/**
 * Tests du module de dépôt USDT (TRON/TRC20) — aucun réseau réel, aucune base externe :
 * - décision de vérification pure (`evaluateTransfer`) + parseurs TronGrid ;
 * - service de vérification avec client TRON injecté (dont panne réseau) ;
 * - LedgerService sur PGlite (PostgreSQL embarqué) : double crédit, rejeu
 *   idempotent et vérifications simultanées.
 *
 * Cas couverts : TXID inexistant, transaction incorrecte (échec on-chain),
 * mauvais réseau (TRX natif), mauvais token (autre contrat TRC20),
 * transaction non confirmée, TXID déjà enregistré, montant incohérent,
 * requête répétée, échec de connexion blockchain, deux vérifications
 * simultanées.
 *
 * Lancer : `npx tsx scripts/test-crypto-deposit.ts`
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  USDT_TRC20_CONTRACT_BASE58,
  USDT_TRC20_CONTRACT_HEX,
  isValidTronAddress,
  microToUsdtString,
  normalizeTxHash,
  tronHexToBase58,
  usdtToMicro,
} from "../src/lib/crypto-payment/config";
import {
  parseTransactionById,
  TronNetworkError,
  type ParsedTronTransfer,
  type TronClient,
} from "../src/lib/crypto-payment/tron";
import {
  countConfirmations,
  evaluateTransfer,
  verifyTransactionByTxid,
  type ExpectedTransfer,
} from "../src/lib/crypto-payment/verification";
import { creditCryptoDepositInTx, type CryptoTx } from "../src/lib/crypto-payment/ledger";
import { appUser, cryptoDeposits, cryptoLedgerEntries, deposits } from "../src/db/schema";
import { eq } from "drizzle-orm";

/* ------------------------------------------------------------------ */
/* Fixtures                                                           */
/* ------------------------------------------------------------------ */

const RECEIVING = USDT_TRC20_CONTRACT_BASE58; // adresse valide quelconque (réutilisée)
const RECEIVING_HEX = USDT_TRC20_CONTRACT_HEX;
const SENDER_HEX = `41${"11".repeat(20)}`;
const TXID = "ab".repeat(32);
const EXPECTED_MICRO = 10_500_000; // 10,5 USDT
const CREATED_AT = Date.parse("2026-01-01T00:00:00Z");
const BLOCK_TIME = CREATED_AT + 60_000;
const BLOCK_NUMBER = 60_000_000;

const expected: ExpectedTransfer = {
  receivingAddress: RECEIVING,
  contractAddress: USDT_TRC20_CONTRACT_BASE58,
  amountMicro: EXPECTED_MICRO,
  createdAtMs: CREATED_AT,
};

function word(hex: string): string {
  return hex.padStart(64, "0");
}

function transferData(toHex41: string, amountMicro: number): string {
  const toBody = toHex41.startsWith("41") ? toHex41.slice(2) : toHex41;
  return `a9059cbb${word(toBody)}${word(amountMicro.toString(16))}`;
}

function rawTriggerTx(opts: {
  contractHex?: string;
  data?: string;
  contractRet?: string;
  type?: string;
}): Record<string, unknown> {
  return {
    txID: TXID.toUpperCase(),
    ret: [{ contractRet: opts.contractRet ?? "SUCCESS" }],
    raw_data: {
      contract: [
        {
          type: opts.type ?? "TriggerSmartContract",
          parameter: {
            value: {
              owner_address: SENDER_HEX,
              contract_address: opts.contractHex ?? USDT_TRC20_CONTRACT_HEX,
              data: opts.data ?? transferData(RECEIVING_HEX, EXPECTED_MICRO),
            },
          },
        },
      ],
    },
  };
}

const infoOk = {
  blockNumber: BLOCK_NUMBER,
  blockTime: BLOCK_TIME,
  receipt: { result: "SUCCESS" },
};

function baseTransfer(overrides: Partial<ParsedTronTransfer> = {}): ParsedTronTransfer {
  return {
    txHash: TXID,
    success: true,
    fromAddress: tronHexToBase58(SENDER_HEX),
    toAddress: RECEIVING,
    contractAddress: USDT_TRC20_CONTRACT_BASE58,
    amountMicro: EXPECTED_MICRO,
    functionSelector: "a9059cbb",
    blockNumber: BLOCK_NUMBER,
    blockTimestampMs: BLOCK_TIME,
    tokenSymbol: "USDT",
    ...overrides,
  };
}

function evaluate(transfer: ParsedTronTransfer | null, overrides: Partial<Parameters<typeof evaluateTransfer>[0]> = {}) {
  return evaluateTransfer({
    transfer,
    expected,
    headBlockNumber: BLOCK_NUMBER + 100,
    requiredConfirmations: 19,
    alreadyUsedByOtherDeposit: false,
    ...overrides,
  });
}

/* ------------------------------------------------------------------ */
/* Conversions & adresses                                             */
/* ------------------------------------------------------------------ */

assert.equal(USDT_TRC20_CONTRACT_HEX, "41a614f803b6fd780986a42c78ec9c7f77e6ded13c");
assert.equal(tronHexToBase58(USDT_TRC20_CONTRACT_HEX), USDT_TRC20_CONTRACT_BASE58);
assert.ok(isValidTronAddress(RECEIVING));
assert.ok(!isValidTronAddress("TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6u")); // checksum faussée
assert.ok(!isValidTronAddress("0x41a614f803b6fd780986a42c78ec9c7f77e6ded13c")); // hex ≠ base58
assert.equal(normalizeTxHash(`0X${TXID.toUpperCase()}`), TXID);
assert.equal(normalizeTxHash("zz"), null);
assert.equal(usdtToMicro("10.5"), 10_500_000);
assert.equal(usdtToMicro(0.000001), 1);
assert.equal(usdtToMicro("1.0000001"), null); // > 6 décimales : rejeté, pas arrondi
assert.equal(usdtToMicro("-5"), null);
assert.equal(microToUsdtString(10_500_000), "10.5");
assert.equal(microToUsdtString(1), "0.000001");
assert.equal(countConfirmations(100, 118), 19);
assert.equal(countConfirmations(null, 118), 0);
console.log("Conversions micro-USDT et adresses TRON : OK");

/* ------------------------------------------------------------------ */
/* Parseur TronGrid                                                   */
/* ------------------------------------------------------------------ */

{
  const parsed = parseTransactionById(rawTriggerTx({}), infoOk);
  assert.ok(parsed);
  assert.equal(parsed.txHash, TXID);
  assert.equal(parsed.success, true);
  assert.equal(parsed.contractAddress, USDT_TRC20_CONTRACT_BASE58);
  assert.equal(parsed.toAddress, RECEIVING);
  assert.equal(parsed.amountMicro, EXPECTED_MICRO);
  assert.equal(parsed.functionSelector, "a9059cbb");
  assert.equal(parsed.blockNumber, BLOCK_NUMBER);
  assert.equal(parsed.fromAddress, tronHexToBase58(SENDER_HEX));
}
{
  // TRX natif (TransferContract) : aucun contrat token → rejeté en aval.
  const parsed = parseTransactionById(rawTriggerTx({ type: "TransferContract" }), infoOk);
  assert.ok(parsed);
  assert.equal(parsed.contractAddress, null);
}
{
  // Réponse vide TronGrid (TXID inconnu) → null, pas d'exception.
  assert.equal(parseTransactionById({}, undefined), null);
  assert.equal(parseTransactionById(null, undefined), null);
}
console.log("Parseur gettransactionbyid : OK");

/* ------------------------------------------------------------------ */
/* Décision de vérification — les cas obligatoires                    */
/* ------------------------------------------------------------------ */

// 1) TXID inexistant
{
  const out = evaluate(null);
  assert.equal(out.kind, "invalid");
  assert.equal(out.kind === "invalid" && out.code, "TX_NOT_FOUND");
}

// 2) Transaction incorrecte : échec d'exécution on-chain
{
  const out = evaluate(baseTransfer({ success: false }));
  assert.equal(out.kind, "invalid");
  assert.equal(out.kind === "invalid" && out.code, "TX_FAILED");
}

// 3) Mauvais réseau : transfert TRX natif (pas de contrat TRC20)
{
  const out = evaluate(baseTransfer({ contractAddress: null, functionSelector: null }));
  assert.equal(out.kind, "invalid");
  assert.equal(out.kind === "invalid" && out.code, "WRONG_TOKEN");
}

// 4) Mauvais token : autre contrat TRC20 (ex. un jeton quelconque)
{
  const otherContract = tronHexToBase58(`41${"22".repeat(20)}`);
  const out = evaluate(baseTransfer({ contractAddress: otherContract, tokenSymbol: "XXX" }));
  assert.equal(out.kind, "invalid");
  assert.equal(out.kind === "invalid" && out.code, "WRONG_TOKEN");
}

// 4bis) Mauvais destinataire (réseau/adresse)
{
  const out = evaluate(baseTransfer({ toAddress: tronHexToBase58(`41${"33".repeat(20)}`) }));
  assert.equal(out.kind, "invalid");
  assert.equal(out.kind === "invalid" && out.code, "WRONG_RECIPIENT");
}

// 5) Transaction non confirmée : détectée, pas encore créditable
{
  const out = evaluate(baseTransfer(), { headBlockNumber: BLOCK_NUMBER + 3 });
  assert.equal(out.kind, "detected");
  assert.equal(out.kind === "detected" && out.confirmations, 4);
}

// 6) Transaction déjà enregistrée pour un autre dépôt
{
  const out = evaluate(baseTransfer(), { alreadyUsedByOtherDeposit: true });
  assert.equal(out.kind, "invalid");
  assert.equal(out.kind === "invalid" && out.code, "TX_ALREADY_USED");
}

// 7) Montant incohérent (reçu ≠ demandé, en micro-USDT entiers)
{
  const out = evaluate(baseTransfer({ amountMicro: EXPECTED_MICRO - 1 }));
  assert.equal(out.kind, "invalid");
  assert.equal(out.kind === "invalid" && out.code, "AMOUNT_MISMATCH");
  const out2 = evaluate(baseTransfer({ amountMicro: EXPECTED_MICRO + 500_000 }));
  assert.equal(out2.kind === "invalid" && out2.code, "AMOUNT_MISMATCH");
}

// Cas nominal : confirmé
{
  const out = evaluate(baseTransfer());
  assert.equal(out.kind, "confirmed");
  assert.equal(out.kind === "confirmed" && out.confirmations, 101);
}

// Transfert antérieur à la création de la demande
{
  const out = evaluate(baseTransfer({ blockTimestampMs: CREATED_AT - 3_600_000 }));
  assert.equal(out.kind, "invalid");
  assert.equal(out.kind === "invalid" && out.code, "TX_TOO_EARLY");
}
console.log("Décision evaluateTransfer (10 cas) : OK");

async function main(): Promise<void> {
/* ------------------------------------------------------------------ */
/* Service avec client injecté : nominal + panne réseau               */
/* ------------------------------------------------------------------ */

function fakeClient(partial: Partial<TronClient> = {}): TronClient {
  return {
    async getTransactionById() {
      return baseTransfer();
    },
    async getNowBlockNumber() {
      return BLOCK_NUMBER + 100;
    },
    async getTrc20TransfersTo() {
      return [];
    },
    ...partial,
  };
}

{
  const out = await verifyTransactionByTxid({
    txHash: TXID,
    expected,
    settings: { requiredConfirmations: 19 },
    alreadyUsedByOtherDeposit: false,
    client: fakeClient(),
  });
  assert.equal(out.kind, "confirmed");
}

{
  // 9) Échec de connexion au service blockchain : exception explicite,
  // jamais confondue avec « transaction invalide ».
  const failing = fakeClient({
    async getTransactionById() {
      throw new TronNetworkError("fetch failed");
    },
  });
  await assert.rejects(
    () =>
      verifyTransactionByTxid({
        txHash: TXID,
        expected,
        settings: { requiredConfirmations: 19 },
        alreadyUsedByOtherDeposit: false,
        client: failing,
      }),
    TronNetworkError
  );
}

{
  // TXID inconnu côté client → TX_NOT_FOUND (pas une erreur réseau).
  const out = await verifyTransactionByTxid({
    txHash: TXID,
    expected,
    settings: { requiredConfirmations: 19 },
    alreadyUsedByOtherDeposit: false,
    client: fakeClient({
      async getTransactionById() {
        return null;
      },
    }),
  });
  assert.equal(out.kind, "invalid");
  assert.equal(out.kind === "invalid" && out.code, "TX_NOT_FOUND");
}
console.log("Service de vérification (client injecté, panne réseau) : OK");

/* ------------------------------------------------------------------ */
/* LedgerService sur PGlite : rejeu, idempotence, concurrence         */
/* ------------------------------------------------------------------ */

{
  const pg = new PGlite();
  const ddl = readFileSync(new URL("../migrations/crypto-deposits.sql", import.meta.url), "utf8");
  await pg.exec(`
    CREATE TABLE "app_user" (
      "id" serial PRIMARY KEY NOT NULL,
      "balance" double precision DEFAULT 0 NOT NULL,
      "bonus_locked" double precision DEFAULT 0 NOT NULL,
      "bonus_granted" double precision DEFAULT 0 NOT NULL,
      "bonus_stage" integer DEFAULT 3 NOT NULL,
      "bonus_wager_start" timestamp
    );
    CREATE TABLE "deposits" (
      "id" serial PRIMARY KEY NOT NULL,
      "user_id" integer DEFAULT 1 NOT NULL,
      "provider" text NOT NULL,
      "provider_ref" text NOT NULL,
      "amount" double precision NOT NULL,
      "currency" text DEFAULT 'EUR' NOT NULL,
      "status" text DEFAULT 'pending' NOT NULL,
      "idempotency_key" text,
      "created_at" timestamp DEFAULT now() NOT NULL,
      "updated_at" timestamp DEFAULT now() NOT NULL
    );
    CREATE UNIQUE INDEX "deposits_provider_ref_uniq" ON "deposits" ("provider", "provider_ref");
    INSERT INTO "app_user" ("id", "balance") VALUES (1, 100), (2, 0);
  `);
  await pg.exec(ddl);

  const db = drizzle(pg);

  async function seedDeposit(id: number, ref: string, userId: number, txHash: string) {
    await db.insert(cryptoDeposits).values({
      id,
      ref,
      userId,
      network: "TRON",
      token: "USDT",
      contractAddress: USDT_TRC20_CONTRACT_BASE58,
      receivingAddress: RECEIVING,
      expectedAmountMicro: EXPECTED_MICRO,
      expectedAmountUsdt: 10.5,
      rateEurPerUsdt: 0.92,
      amountEur: 9.66,
      status: "verifying",
      txHash,
      expiresAt: new Date(Date.now() + 3_600_000),
    });
  }

  const transfer = baseTransfer();

  // Dépôt n°1 : crédit nominal = 10,5 USDT × 0,92 = 9,66 EUR (palier bonus 3 = aucun bonus).
  await seedDeposit(1, "CRY-TEST0001", 1, TXID);
  const first = await db.transaction(async (tx) =>
    creditCryptoDepositInTx(tx as unknown as CryptoTx, {
      cryptoDepositId: 1,
      transfer,
      confirmations: 101,
    })
  );
  assert.equal(first.creditedNow, true);
  assert.equal(first.amountEur, 9.66);
  assert.equal(first.bonusEur, 0);

  let [u1] = await db.select({ balance: appUser.balance }).from(appUser).where(eq(appUser.id, 1));
  assert.equal(u1.balance, 109.66);

  // 8) Requête répétée : le second crédit est un no-op idempotent.
  const replay = await db.transaction(async (tx) =>
    creditCryptoDepositInTx(tx as unknown as CryptoTx, {
      cryptoDepositId: 1,
      transfer,
      confirmations: 101,
    })
  );
  assert.equal(replay.creditedNow, false);
  [u1] = await db.select({ balance: appUser.balance }).from(appUser).where(eq(appUser.id, 1));
  assert.equal(u1.balance, 109.66);

  // 10) Deux vérifications simultanées sur le même dépôt : un seul crédit.
  await seedDeposit(2, "CRY-TEST0002", 2, "cd".repeat(32));
  const concurrentTransfer = baseTransfer({ txHash: "cd".repeat(32) });
  const results = await Promise.allSettled([
    db.transaction(async (tx) =>
      creditCryptoDepositInTx(tx as unknown as CryptoTx, {
        cryptoDepositId: 2,
        transfer: concurrentTransfer,
        confirmations: 101,
      })
    ),
    db.transaction(async (tx) =>
      creditCryptoDepositInTx(tx as unknown as CryptoTx, {
        cryptoDepositId: 2,
        transfer: concurrentTransfer,
        confirmations: 101,
      })
    ),
  ]);
  const creditedCount = results.filter(
    (r) => r.status === "fulfilled" && r.value.creditedNow
  ).length;
  assert.equal(creditedCount, 1, "exactement un des deux crédits simultanés doit passer");

  const [u2] = await db.select({ balance: appUser.balance }).from(appUser).where(eq(appUser.id, 2));
  assert.equal(u2.balance, 9.66);

  // Invariants comptables : une écriture ledger et un dépôt par demande créditée.
  const ledgerRows = await db.select().from(cryptoLedgerEntries);
  assert.equal(ledgerRows.length, 2);
  const depRows = await db
    .select()
    .from(deposits)
    .where(eq(deposits.provider, "crypto"));
  assert.equal(depRows.length, 2);

  // Le statut servi après crédit est bien `credited` avec les montants reçus.
  const [dep2] = await db
    .select()
    .from(cryptoDeposits)
    .where(eq(cryptoDeposits.id, 2));
  assert.equal(dep2.status, "credited");
  assert.equal(dep2.receivedAmountMicro, EXPECTED_MICRO);
  assert.equal(dep2.creditedAmountEur, 9.66);

  // Sanity SQL brut (jointure ledger ↔ dépôt) via le pilote PGlite.
  const check = await pg.query(
    `SELECT count(*)::int AS n FROM crypto_ledger_entries l
     JOIN deposits d ON d.id = l.deposit_id WHERE d.provider = 'crypto'`
  );
  assert.equal((check.rows[0] as { n: number }).n, 2);

  void sql; // (importé pour les requêtes brutes éventuelles)
  await pg.close();
}
console.log("LedgerService PGlite (idempotence + concurrence + rejeu) : OK");

console.log("\nDépôt USDT (TRON) : tous les tests passent.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
