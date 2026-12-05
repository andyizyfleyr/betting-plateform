import { randomBytes } from "crypto";
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  appUser,
  deposits,
  smsDevices,
  smsInbox,
  smsPayments,
  type SmsDeviceRow,
  type SmsInboxRow,
  type SmsPaymentOperator,
  type SmsPaymentRow,
  type SmsPaymentStatus,
} from "@/db/schema";
import { invalidateUserCaches } from "@/lib/active-state-cache";
import { ensureAdminSettingsWarm } from "@/lib/admin-settings-server";
import { invalidateAdminPanelCache } from "@/lib/admin-panel-cache";
import { formatLocalAmount, getCurrencyConfig, localToEur, roundEurPivot } from "@/lib/countries";
import { grantDepositBonusInTx } from "@/lib/deposit-bonus";
import { schedulePushNotifications } from "@/lib/push-notifications";
import {
  accountForOperator,
  formatSmsWindow,
  operatorForSender,
  senderAllowed,
  smsPaymentSettings,
} from "./config";
import { normalizeTxnRef, parseSms } from "./parsers";
import { smsFingerprint } from "./signature";

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Provider stocké dans `deposits.provider` (visible dans l'historique joueur). */
export const SMS_DEPOSIT_PROVIDER = "sms" as const;
/** Pays pris en charge : Bénin uniquement. */
export const SMS_PAYMENT_COUNTRY = "BJ" as const;
/** Devise locale du canal SMS. */
export const SMS_PAYMENT_CURRENCY = "XOF" as const;
/** Nombre de soumissions d'ID tolérées sur un même paiement. */
const MAX_ATTEMPTS_PER_PAYMENT = 3;
/** Marge de tolérance d'horloge pour l'horodatage du téléphone (2 min). */
const CLOCK_SKEW_MS = 2 * 60_000;
/**
 * Marge tolérée entre l'arrivée du SMS et la création de la demande pour un
 * rapprochement **automatique** (sans référence saisie par le joueur).
 *
 * Un SMS plus ancien reste utilisable, mais seulement si le joueur saisit sa
 * référence : sans cette borne, n'importe quel ancien SMS du même montant
 * pourrait créditer une demande créée plus tard.
 */
const AUTO_MATCH_GRACE_MS = 15 * 60_000;

/**
 * Masque les codes à usage unique dans le corps conservé en base.
 *
 * Le relais transmet tout SMS de son périmètre ; les codes de validation
 * (« Votre code a usage unique est 288291 ») ne doivent jamais être stockés en
 * clair. Le montant et la référence de transfert, eux, ne sont pas touchés :
 * ils ne suivent pas ces mots-clés.
 */
const OTP_RE =
  /(code(?:\s+(?:a|à)\s+usage\s+unique)?|otp|token|mot\s+de\s+passe)(\D{0,20})(\d{4,10})/gi;

export function redactSmsSecrets(body: string): string {
  return body.replace(OTP_RE, (_all, label: string, gap: string, digits: string) =>
    `${label}${gap}${"•".repeat(digits.length)}`
  );
}

export type SmsPaymentError = { ok: false; status: number; error: string; code?: string };
export type SmsPaymentOk<T> = { ok: true } & T;

/* ------------------------------------------------------------------ */
/* Sérialisation publique                                             */
/* ------------------------------------------------------------------ */

export interface PublicSmsPayment {
  ref: string;
  status: SmsPaymentStatus;
  operator: SmsPaymentOperator;
  payToNumber: string;
  ussdCode: string;
  amountLocal: number;
  currency: string;
  ussdHint: string;
  expiresAt: string;
  secondsLeft: number;
  attempts: number;
  failReason: string | null;
  credited: boolean;
  createdAt: string;
  reviewedNote: string | null;
}

export function publicSmsPayment(
  row: SmsPaymentRow,
  now = Date.now()
): PublicSmsPayment {
  const cfg = getCurrencyConfig(SMS_PAYMENT_CURRENCY);
  return {
    ref: row.ref,
    status: row.status,
    operator: row.operator,
    payToNumber: row.payToNumber,
    ussdCode: row.ussdCode,
    amountLocal: row.amountLocal,
    currency: row.currency,
    ussdHint: `Composez ${row.ussdCode}, choisissez « transfert », puis envoyez ${formatLocalAmount(row.amountLocal, cfg.code)} au ${row.payToNumber}.`,
    expiresAt: row.expiresAt.toISOString(),
    secondsLeft: Math.max(0, Math.round((row.expiresAt.getTime() - now) / 1000)),
    attempts: row.attempts,
    failReason: row.failReason,
    credited: row.status === "credited",
    createdAt: row.createdAt.toISOString(),
    reviewedNote: row.reviewNote,
  };
}

/* ------------------------------------------------------------------ */
/* Création d'un paiement                                             */
/* ------------------------------------------------------------------ */

export async function createSmsPayment(input: {
  userId: number;
  amountLocal: number;
  operator?: string | null;
  idempotencyKey: string;
}): Promise<SmsPaymentOk<{ payment: PublicSmsPayment; deduplicated?: boolean }> | SmsPaymentError> {
  // Lecture sync du réglage : sans cache chaud on retomberait sur « désactivé ».
  await ensureAdminSettingsWarm({ keys: ["sms_payment"] });
  const settings = smsPaymentSettings();
  if (!settings.enabled) {
    return { ok: false, status: 403, error: "Le paiement par SMS est désactivé" };
  }

  const account = accountForOperator(input.operator ?? null);
  if (!account) {
    return {
      ok: false,
      status: 503,
      error: "Aucun numéro Mobile Money n'est configuré pour le paiement par SMS",
    };
  }

  const amountLocal = Math.round(Number(input.amountLocal));
  if (!Number.isFinite(amountLocal) || amountLocal <= 0) {
    return { ok: false, status: 400, error: "Montant invalide" };
  }

  const cfg = getCurrencyConfig(SMS_PAYMENT_CURRENCY);
  if (amountLocal < cfg.minDepositLocal || amountLocal > cfg.maxDepositLocal) {
    return {
      ok: false,
      status: 400,
      error: `Le montant doit être compris entre ${formatLocalAmount(cfg.minDepositLocal, cfg.code)} et ${formatLocalAmount(cfg.maxDepositLocal, cfg.code)}`,
    };
  }

  // Idempotence : rejouer la même création renvoie le paiement existant.
  const [existing] = await db
    .select()
    .from(smsPayments)
    .where(
      and(
        eq(smsPayments.userId, input.userId),
        eq(smsPayments.idempotencyKey, input.idempotencyKey)
      )
    )
    .limit(1);
  if (existing) {
    return { ok: true, payment: publicSmsPayment(existing), deduplicated: true };
  }

  const [user] = await db
    .select({ id: appUser.id, countryCode: appUser.countryCode })
    .from(appUser)
    .where(eq(appUser.id, input.userId))
    .limit(1);
  if (!user) return { ok: false, status: 404, error: "Compte introuvable" };
  if ((user.countryCode ?? "").toUpperCase() !== SMS_PAYMENT_COUNTRY) {
    return {
      ok: false,
      status: 403,
      error: "Le paiement par SMS est réservé aux comptes du Bénin",
    };
  }

  // Réutilisation : une demande encore valable pour le même montant est renvoyée
  // telle quelle (évite d'empiler des demandes quand le joueur rouvre l'écran).
  const [reusable] = await db
    .select()
    .from(smsPayments)
    .where(
      and(
        eq(smsPayments.userId, input.userId),
        eq(smsPayments.amountLocal, amountLocal),
        inArray(smsPayments.status, ["awaiting_transfer", "submitted"]),
        sql`${smsPayments.expiresAt} > now()`
      )
    )
    .orderBy(desc(smsPayments.createdAt))
    .limit(1);
  if (reusable) {
    return { ok: true, payment: publicSmsPayment(reusable), deduplicated: true };
  }

  const amountEur = roundEurPivot(localToEur(amountLocal, SMS_PAYMENT_CURRENCY));
  const expiresAt = new Date(Date.now() + settings.windowMinutes * 60_000);

  try {
    const created = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '2500ms'`);
      await tx
        .select({ id: appUser.id })
        .from(appUser)
        .where(eq(appUser.id, input.userId))
        .for("update");

      const [{ openCount }] = await tx
        .select({ openCount: count() })
        .from(smsPayments)
        .where(
          and(
            eq(smsPayments.userId, input.userId),
            inArray(smsPayments.status, ["awaiting_transfer", "submitted"])
          )
        );
      if (Number(openCount ?? 0) >= settings.maxOpenPerUser) {
        // Fenêtre de 30 jours : plutôt que de bloquer le joueur pendant un mois,
        // on recycle la plus ancienne demande qu'il n'a jamais confirmée
        // (aucun ID de transaction soumis, donc aucune chance d'encaissement).
        const [recyclable] = await tx
          .select({ id: smsPayments.id })
          .from(smsPayments)
          .where(
            and(
              eq(smsPayments.userId, input.userId),
              eq(smsPayments.status, "awaiting_transfer"),
              isNull(smsPayments.clientTxnRef)
            )
          )
          .orderBy(asc(smsPayments.createdAt))
          .limit(1);
        if (!recyclable) {
          const limitMessage: string =
            "Vous avez déjà " +
            String(settings.maxOpenPerUser) +
            " paiements par SMS en cours. Terminez ou attendez l'expiration avant d'en créer un nouveau.";
          return { kind: "limit" as const, error: limitMessage };
        }
        await tx
          .update(smsPayments)
          .set({ status: "expired", updatedAt: new Date() })
          .where(eq(smsPayments.id, recyclable.id));
      }

      const [row] = await tx
        .insert(smsPayments)
        .values({
          ref: `SMS-${randomBytes(5).toString("hex").toUpperCase()}`,
          userId: input.userId,
          operator: account.operator,
          payToNumber: account.number,
          ussdCode: account.ussd,
          amountLocal,
          currency: SMS_PAYMENT_CURRENCY,
          amountEur,
          status: "awaiting_transfer",
          idempotencyKey: input.idempotencyKey,
          expiresAt,
        })
        .returning();
      return { kind: "created" as const, row };
    });

    if (created.kind === "limit") {
      return { ok: false, status: 429, error: created.error };
    }
    return { ok: true, payment: publicSmsPayment(created.row) };
  } catch (err) {
    // Course sur la clé d'idempotence ou sur la référence : on renvoie l'existant.
    const [again] = await db
      .select()
      .from(smsPayments)
      .where(
        and(
          eq(smsPayments.userId, input.userId),
          eq(smsPayments.idempotencyKey, input.idempotencyKey)
        )
      )
      .limit(1);
    if (again) return { ok: true, payment: publicSmsPayment(again), deduplicated: true };
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* Soumission de l'ID de transaction par le joueur                    */
/* ------------------------------------------------------------------ */

export async function submitSmsTxn(input: {
  userId: number;
  ref: string;
  txnRef: string;
  amountLocal: number;
}): Promise<
  SmsPaymentOk<{ payment: PublicSmsPayment; matched: boolean }> | SmsPaymentError
> {
  const txn = normalizeTxnRef(input.txnRef);
  if (!txn || !/^[A-Z0-9][A-Z0-9._/-]{3,39}$/.test(txn)) {
    return {
      ok: false,
      status: 400,
      error: "ID de transaction invalide (4 à 40 caractères, lettres et chiffres)",
    };
  }
  const declared = Math.round(Number(input.amountLocal));
  if (!Number.isFinite(declared) || declared <= 0) {
    return { ok: false, status: 400, error: "Montant envoyé invalide" };
  }

  const settings = smsPaymentSettings();

  type TxOutcome =
    | { kind: "error"; status: number; error: string; code?: string }
    | { kind: "ok"; payment: SmsPaymentRow };

  const outcome: TxOutcome = await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL lock_timeout = '2500ms'`);

    const [payment] = await tx
      .select()
      .from(smsPayments)
      .where(and(eq(smsPayments.ref, input.ref), eq(smsPayments.userId, input.userId)))
      .for("update");

    if (!payment) {
      return { kind: "error", status: 404, error: "Demande de paiement introuvable" };
    }
    if (payment.status === "credited") {
      return { kind: "ok", payment };
    }
    if (payment.status === "expired") {
      return {
        kind: "error",
        status: 409,
        error: `Cette demande a expiré (${formatSmsWindow(settings.windowMinutes)}). Créez-en une nouvelle.`,
        code: "EXPIRED",
      };
    }
    if (payment.status === "rejected") {
      return {
        kind: "error",
        status: 409,
        error: payment.reviewNote ?? "Cette demande a été refusée par un administrateur",
        code: "REJECTED",
      };
    }
    // Renvoyer la MÊME référence n'apporte aucune information nouvelle et ne
    // consomme donc pas une tentative : c'est un simple « revérifier », utile
    // après une correction du moteur de rapprochement.
    const resubmitSameTxn = Boolean(payment.clientTxnRef) && payment.clientTxnRef === txn;
    if (!resubmitSameTxn && payment.attempts >= MAX_ATTEMPTS_PER_PAYMENT) {
      return {
        kind: "error",
        status: 429,
        error: "Trop de tentatives sur cette demande. Contactez le support.",
        code: "ATTEMPTS_EXCEEDED",
      };
    }

    // Limite horaire, tous paiements confondus.
    const [{ recent }] = await tx
      .select({ recent: count() })
      .from(smsPayments)
      .where(
        and(
          eq(smsPayments.userId, input.userId),
          gte(smsPayments.updatedAt, new Date(Date.now() - 3_600_000)),
          or(
            eq(smsPayments.status, "awaiting_transfer"),
            eq(smsPayments.status, "submitted"),
            eq(smsPayments.status, "credited")
          ),
          sql`${smsPayments.clientTxnRef} IS NOT NULL`
        )
      );
    if (Number(recent ?? 0) > settings.maxSubmitsPerHour) {
      return {
        kind: "error",
        status: 429,
        error: "Trop de soumissions en peu de temps. Réessayez dans une heure.",
        code: "RATE_LIMITED",
      };
    }

    if (declared !== payment.amountLocal) {
      await tx
        .update(smsPayments)
        .set({
          attempts: payment.attempts + 1,
          failReason: `Montant déclaré ${declared} FCFA ≠ montant attendu ${payment.amountLocal} FCFA`,
          updatedAt: new Date(),
        })
        .where(eq(smsPayments.id, payment.id));
      return {
        kind: "error",
        status: 400,
        error: `Le montant envoyé doit être exactement ${formatLocalAmount(payment.amountLocal, SMS_PAYMENT_CURRENCY)} (frais exclus).`,
        code: "AMOUNT_MISMATCH",
      };
    }

    const [duplicate] = await tx
      .select({ id: smsPayments.id, status: smsPayments.status })
      .from(smsPayments)
      .where(and(eq(smsPayments.clientTxnRef, txn), sql`${smsPayments.id} <> ${payment.id}`))
      .limit(1);
    if (duplicate) {
      return {
        kind: "error",
        status: 409,
        error: "Cet ID de transaction a déjà été utilisé. Un ID ne peut servir qu'une seule fois.",
        code: "TXN_ALREADY_USED",
      };
    }

    const [updated] = await tx
      .update(smsPayments)
      .set({
        clientTxnRef: txn,
        clientDeclaredAmount: declared,
        status: "submitted",
        attempts: payment.attempts + 1,
        failReason: null,
        updatedAt: new Date(),
      })
      .where(eq(smsPayments.id, payment.id))
      .returning();
    return { kind: "ok", payment: updated };
  });

  if (outcome.kind === "error") {
    return { ok: false, status: outcome.status, error: outcome.error, code: outcome.code };
  }

  const matched = await matchPaymentAgainstInbox(outcome.payment);
  const [fresh] = await db
    .select()
    .from(smsPayments)
    .where(eq(smsPayments.id, outcome.payment.id))
    .limit(1);

  return { ok: true, payment: publicSmsPayment(fresh ?? outcome.payment), matched };
}

/* ------------------------------------------------------------------ */
/* Rappel : SMS → paiement                                            */
/* ------------------------------------------------------------------ */

/**
 * Crédite le paiement dans une transaction verrouillée.
 * Le verrou `FOR UPDATE` sur `sms_payments` + l'index UNIQUE sur
 * `deposits.provider_ref` garantissent qu'un SMS rejoué ne crédite jamais deux fois.
 */
async function creditSmsPayment(
  paymentId: number,
  smsId: number | null,
  opts: { amountLocal?: number } = {}
): Promise<{ creditedNow: boolean; userId: number | null }> {
  let creditedUserId: number | null = null;

  await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL lock_timeout = '2500ms'`);

    const [payment] = await tx
      .select()
      .from(smsPayments)
      .where(eq(smsPayments.id, paymentId))
      .for("update");
    if (!payment || payment.status === "credited") return;
    if (payment.status === "rejected") return;

    // Le montant réellement encaissé (SMS de l'opérateur) prime sur le montant
    // demandé : le joueur peut avoir ajouté les frais ou arrondi son transfert.
    const receivedLocal = Math.round(Number(opts.amountLocal ?? 0));
    const overrideAmount =
      Number.isFinite(receivedLocal) && receivedLocal > 0 && receivedLocal !== payment.amountLocal;
    const creditLocal = overrideAmount ? receivedLocal : payment.amountLocal;
    const creditEur = overrideAmount
      ? roundEurPivot(localToEur(creditLocal, SMS_PAYMENT_CURRENCY))
      : payment.amountEur;

    await tx
      .select({ id: appUser.id })
      .from(appUser)
      .where(eq(appUser.id, payment.userId))
      .for("update");

    const [deposit] = await tx
      .insert(deposits)
      .values({
        userId: payment.userId,
        provider: SMS_DEPOSIT_PROVIDER,
        providerRef: `sms:${payment.ref}`,
        amount: creditEur,
        currency: "EUR",
        status: "credited",
      })
      .onConflictDoNothing()
      .returning();

    if (!deposit) {
      // Déjà crédité par un autre chemin (double SMS) : on aligne juste le statut.
      await tx
        .update(smsPayments)
        .set({ status: "credited", smsId: smsId ?? null, updatedAt: new Date() })
        .where(eq(smsPayments.id, payment.id));
      return;
    }

    await tx
      .update(appUser)
      .set({
        balance: sql`ROUND((${appUser.balance} + ${creditEur})::numeric, 6)::float8`,
      })
      .where(eq(appUser.id, payment.userId));

    await grantDepositBonusInTx(tx, payment.userId, creditEur);

    await tx
      .update(smsPayments)
      .set({
        status: "credited",
        smsId: smsId ?? null,
        depositId: deposit.id,
        ...(overrideAmount ? { amountLocal: creditLocal, amountEur: creditEur } : {}),
        updatedAt: new Date(),
      })
      .where(eq(smsPayments.id, payment.id));

    creditedUserId = payment.userId;
  });

  if (creditedUserId != null) {
    invalidateUserCaches([creditedUserId]);
    invalidateAdminPanelCache();
    schedulePushNotifications();
  }
  return { creditedNow: creditedUserId != null, userId: creditedUserId };
}

/**
 * Écart toléré entre le montant demandé et le montant réellement encaissé
 * **lorsque la référence de transaction concorde** (frais opérateur, arrondis,
 * bonus envoyé par le joueur). Hors bornes : validation manuelle.
 */
const REF_CREDIT_MIN_RATIO = 0.5;
const REF_CREDIT_MAX_RATIO = 3;

export type MatchResult =
  | "matched"
  | "amount_mismatch"
  | "txn_mismatch"
  | "expired"
  | "duplicate_use"
  | "ambiguous"
  | "none";

export interface SmsMatchDecision {
  result: MatchResult;
  note?: string;
  /** Montant à créditer s'il diffère du montant demandé (encaissé réel). */
  creditAmountLocal?: number;
}

/**
 * Règle de rapprochement SMS ↔ demande de paiement (pure, testable).
 *
 * 1. Le SMS doit avoir moins de `windowMinutes` (30 jours par défaut) : sa date
 *    d'arrivée fait foi, même s'il précède la création de la demande (le joueur
 *    transfère souvent puis déclare). Il ne doit pas non plus arriver après
 *    l'échéance de la demande.
 * 2. La référence de transaction de l'opérateur est la clé : quand elle
 *    concorde, le montant réellement encaissé peut différer du montant demandé
 *    (frais opérateur, arrondi) dans des bornes plausibles — c'est ce montant
 *    qui sera crédité.
 * 3. Sans référence concordante, l'égalité stricte du montant reste exigée.
 * 4. Le crédit automatique n'a lieu qu'après soumission de l'ID par le joueur.
 */
export function decideSmsMatch(input: {
  payment: {
    amountLocal: number;
    clientTxnRef: string | null;
    operator: string | null;
    createdAt: Date;
  };
  inbox: {
    parsedAmount: number | null;
    parsedTxnRef: string | null;
    parsedOperator: string | null;
    receivedAt: Date;
  };
  windowMinutes: number;
  requireSubmittedTxn?: boolean;
  /**
   * Ignore l'écart d'opérateur. Utilisé quand le SMS entrant peut être relié
   * automatiquement à une demande dont le joueur n'a pas encore saisi la
   * référence : le montant exact et l'unicité du candidat font foi.
   */
  ignoreOperator?: boolean;
  /**
   * Rapprochement automatique : le SMS doit être arrivé au plus tard 15 min
   * avant la création de la demande. Sinon : saisie de la référence ou
   * validation manuelle.
   */
  requireSmsAfterCreation?: boolean;
  /** Instant de référence (injectable pour les tests). */
  now?: Date;
}): SmsMatchDecision {
  const { payment, inbox, windowMinutes } = input;
  const nowMs = (input.now ?? new Date()).getTime();
  const createdAt = payment.createdAt.getTime();
  const receivedAt = inbox.receivedAt.getTime();
  const windowMs = Math.max(1, windowMinutes) * 60_000;

  // Le SMS reste valable pendant toute la fenêtre (30 jours par défaut), même
  // s'il a été reçu AVANT la création de la demande : le joueur envoie souvent
  // l'argent puis déclare son transfert, et l'opérateur peut accuser réception
  // plusieurs jours après. Seule limite basse : la fenêtre écoulée.
  if (receivedAt < nowMs - windowMs - CLOCK_SKEW_MS) {
    return {
      result: "expired",
      note: `SMS plus ancien que la fenêtre de validité (${formatSmsWindow(windowMinutes)})`,
    };
  }
  if (input.requireSmsAfterCreation && receivedAt < createdAt - AUTO_MATCH_GRACE_MS) {
    return {
      result: "none",
      note:
        "SMS antérieur à la demande — rapprochement automatique impossible, saisie de la référence ou validation manuelle",
    };
  }
  if (receivedAt > createdAt + windowMs + CLOCK_SKEW_MS) {
    return {
      result: "expired",
      note: `SMS reçu après la fenêtre de validité (${formatSmsWindow(windowMinutes)})`,
    };
  }
  if (inbox.parsedAmount == null) {
    return { result: "none", note: "Montant illisible dans le SMS" };
  }
  if (input.requireSubmittedTxn !== false && !payment.clientTxnRef) {
    return {
      result: "none",
      note: "ID de transaction non soumis par le joueur — validation manuelle",
    };
  }

  const clientRef = normalizeTxnRef(payment.clientTxnRef);
  const smsRef = normalizeTxnRef(inbox.parsedTxnRef);
  if (clientRef && smsRef && clientRef !== smsRef) {
    return {
      result: "txn_mismatch",
      note: `ID saisi ${payment.clientTxnRef} ≠ ID du SMS ${inbox.parsedTxnRef}`,
    };
  }

  const sameRef = Boolean(clientRef && smsRef && clientRef === smsRef);
  if (sameRef) {
    const ratio = inbox.parsedAmount / payment.amountLocal;
    if (ratio < REF_CREDIT_MIN_RATIO || ratio > REF_CREDIT_MAX_RATIO) {
      return {
        result: "amount_mismatch",
        note: `Montant reçu ${inbox.parsedAmount} FCFA hors bornes pour une demande de ${payment.amountLocal} FCFA`,
      };
    }
  } else if (inbox.parsedAmount !== payment.amountLocal) {
    return {
      result: "amount_mismatch",
      note: `SMS ${inbox.parsedAmount} FCFA ≠ attendu ${payment.amountLocal} FCFA`,
    };
  }

  // L'opérateur déclaré par le joueur n'est qu'un choix de compte à créditer :
  // quand la référence de transaction concorde exactement, elle est la preuve du
  // transfert et un opérateur mal sélectionné ne doit pas bloquer le crédit.
  // Sans référence commune, l'écart d'opérateur reste un motif de refus.
  if (
    !sameRef &&
    !input.ignoreOperator &&
    inbox.parsedOperator &&
    payment.operator &&
    inbox.parsedOperator !== payment.operator
  ) {
    return {
      result: "txn_mismatch",
      note: `Opérateur du SMS (${inbox.parsedOperator}) ≠ opérateur du paiement (${payment.operator})`,
    };
  }

  return {
    result: "matched",
    ...(sameRef && inbox.parsedAmount !== payment.amountLocal
      ? { creditAmountLocal: inbox.parsedAmount }
      : {}),
  };
}

/** Applique `decideSmsMatch` puis crédite le paiement si tout concorde. */
async function evaluatePair(
  payment: SmsPaymentRow,
  inbox: Pick<
    SmsInboxRow,
    "id" | "parsedAmount" | "parsedTxnRef" | "parsedOperator" | "receivedAt"
  >,
  opts: {
    requireSubmittedTxn?: boolean;
    ignoreOperator?: boolean;
    requireSmsAfterCreation?: boolean;
  } = {
    requireSubmittedTxn: true,
  }
): Promise<{ result: MatchResult; note?: string }> {
  const settings = smsPaymentSettings();
  const decision = decideSmsMatch({
    payment: {
      amountLocal: payment.amountLocal,
      clientTxnRef: payment.clientTxnRef,
      operator: payment.operator,
      createdAt: payment.createdAt,
    },
    inbox,
    windowMinutes: settings.windowMinutes,
    requireSubmittedTxn: opts.requireSubmittedTxn,
    ...(opts.ignoreOperator ? { ignoreOperator: true } : {}),
    ...(opts.requireSmsAfterCreation ? { requireSmsAfterCreation: true } : {}),
  });
  if (decision.result !== "matched") {
    return { result: decision.result, note: decision.note };
  }

  // Rapprochement automatique : la référence du SMS devient celle de la demande.
  if (!payment.clientTxnRef && inbox.parsedTxnRef) {
    await db
      .update(smsPayments)
      .set({
        clientTxnRef: normalizeTxnRef(inbox.parsedTxnRef),
        clientDeclaredAmount: inbox.parsedAmount ?? payment.amountLocal,
        updatedAt: new Date(),
      })
      .where(eq(smsPayments.id, payment.id));
  }

  const { creditedNow } = await creditSmsPayment(payment.id, inbox.id, {
    amountLocal: decision.creditAmountLocal,
  });
  return creditedNow
    ? { result: "matched" }
    : { result: "duplicate_use", note: "Paiement déjà crédité" };
}

/** Cherche le(s) paiement(s) compatibles avec un SMS analysé. */
async function candidatePaymentsFor(
  inbox: Pick<SmsInboxRow, "parsedAmount" | "parsedTxnRef" | "parsedOperator" | "receivedAt">
): Promise<SmsPaymentRow[]> {
  if (inbox.parsedTxnRef) {
    const byTxn = await db
      .select()
      .from(smsPayments)
      .where(
        and(
          eq(smsPayments.clientTxnRef, normalizeTxnRef(inbox.parsedTxnRef) ?? ""),
          eq(smsPayments.status, "submitted")
        )
      )
      .limit(2);
    if (byTxn.length > 0) return byTxn;
  }
  if (inbox.parsedAmount == null) return [];

  const settings = smsPaymentSettings();
  const rows = await db
    .select()
    .from(smsPayments)
    .where(
      and(
        eq(smsPayments.amountLocal, inbox.parsedAmount),
        // Une demande dont le joueur n'a pas encore saisi la référence reste
        // éligible : c'est le montant exact qui fait foi, à condition d'être
        // unique (voir la détection d'ambiguïté plus bas).
        inArray(smsPayments.status, ["awaiting_transfer", "submitted"]),
        gte(smsPayments.createdAt, new Date(inbox.receivedAt.getTime() - settings.windowMinutes * 60_000 - CLOCK_SKEW_MS))
      )
    )
    .orderBy(asc(smsPayments.createdAt))
    .limit(5);

  const sameOperator = inbox.parsedOperator
    ? rows.filter((r) => r.operator === inbox.parsedOperator)
    : rows;
  return (sameOperator.length > 0 ? sameOperator : rows).slice(0, 5);
}

/** Après saisie de l'ID : un SMS déjà arrivé peut-il valider le paiement ? */
async function matchPaymentAgainstInbox(payment: SmsPaymentRow): Promise<boolean> {
  if (payment.status === "credited") return true;
  const settings = smsPaymentSettings();
  // Borne basse = fenêtre glissante (et non la création de la demande) : un SMS
  // reçu avant la demande reste utilisable tant qu'il a moins de `windowMinutes`.
  const from = new Date(Date.now() - settings.windowMinutes * 60_000 - CLOCK_SKEW_MS);
  const to = new Date(payment.expiresAt.getTime() + CLOCK_SKEW_MS);

  const rows = await db
    .select()
    .from(smsInbox)
    .where(
      and(
        eq(smsInbox.parseStatus, "parsed"),
        isNull(smsInbox.matchedPaymentId),
        gte(smsInbox.receivedAt, from),
        sql`${smsInbox.receivedAt} <= ${to}`,
        payment.clientTxnRef
          ? or(
              eq(smsInbox.parsedTxnRef, normalizeTxnRef(payment.clientTxnRef) ?? ""),
              eq(smsInbox.parsedAmount, payment.amountLocal)
            )
          : eq(smsInbox.parsedAmount, payment.amountLocal)
      )
    )
    .orderBy(desc(smsInbox.receivedAt))
    .limit(10);

  // Priorité absolue au SMS qui porte le même ID de transaction.
  const exact = payment.clientTxnRef
    ? rows.find(
        (r) =>
          normalizeTxnRef(r.parsedTxnRef) === normalizeTxnRef(payment.clientTxnRef)
      )
    : undefined;
  // À défaut d'un ID identique : un SMS sans ID (repli « même montant ») est
  // préféré à un SMS portant un AUTRE ID, qui ne servira qu'à documenter l'écart.
  let chosen = exact ?? rows.find((r) => !r.parsedTxnRef) ?? rows[0];
  if (!chosen) return false;

  // Repli sans ID dans le SMS : uniquement si ce paiement est le seul de ce
  // montant en attente — sinon on risquerait de créditer la mauvaise demande.
  if (!exact && !chosen.parsedTxnRef) {
    const [{ sameAmount }] = await db
      .select({ sameAmount: count() })
      .from(smsPayments)
      .where(
        and(
          eq(smsPayments.amountLocal, payment.amountLocal),
          inArray(smsPayments.status, ["awaiting_transfer", "submitted"]),
          gte(smsPayments.createdAt, from)
        )
      );
    if (Number(sameAmount ?? 0) > 1) {
      await db
        .update(smsInbox)
        .set({
          matchResult: "ambiguous",
          matchNote:
            "SMS sans ID et plusieurs paiements du même montant en attente — validation manuelle",
        })
        .where(eq(smsInbox.id, chosen.id));
      return false;
    }
    chosen = rows[0];
  }

  const outcome = await evaluatePair(payment, chosen, {
    requireSubmittedTxn: Boolean(payment.clientTxnRef),
    ignoreOperator: !payment.clientTxnRef,
    requireSmsAfterCreation: !payment.clientTxnRef,
  });
  await db
    .update(smsInbox)
    .set({
      matchedPaymentId: outcome.result === "matched" ? payment.id : null,
      matchResult: outcome.result,
      matchNote: outcome.note ?? null,
    })
    .where(eq(smsInbox.id, chosen.id));
  return outcome.result === "matched";
}

/* ------------------------------------------------------------------ */
/* Outil de test : purge des ID de transaction déjà utilisés          */
/* ------------------------------------------------------------------ */

/**
 * Libère les ID de transaction pour permettre un nouveau test de bout en bout.
 *
 * - archive les SMS bruts non rattachés à un paiement crédité (l'anti-rejeu
 *   par empreinte est conservé) ;
 * - supprime les demandes non créditées (en attente / soumises / expirées /
 *   refusées), ce qui libère aussi les quotas de demandes ouvertes ;
 * - efface l'ID de transaction saisi sur les demandes **créditées**, sans
 *   toucher au dépôt, au solde ni au bonus déjà versés.
 *
 * À n'utiliser que pour des essais : l'historique des rapprochements perd la
 * trace de l'ID opérateur pour les paiements déjà crédités.
 */
export async function resetSmsTestData(): Promise<{
  inboxArchived: number;
  pendingDeleted: number;
  creditedRefsFreed: number;
}> {
  // Les SMS bruts sont ARCHIVÉS, pas supprimés : l'empreinte `sms_hash` reste
  // en base, donc un renvoi du téléphone ne peut pas être rejoué (anti-rejeu),
  // et le statut `test_purged` les sort du rapprochement automatique.
  const inboxArchived = await db
    .update(smsInbox)
    .set({
      parseStatus: "test_purged",
      matchedPaymentId: null,
      matchResult: null,
      matchNote: "Purge des ID de test",
    })
    .where(
      sql`NOT EXISTS (
        SELECT 1 FROM sms_payments p
        WHERE p.id = ${smsInbox.matchedPaymentId} AND p.status = 'credited'
      )`
    )
    .returning({ id: smsInbox.id });

  const pendingDeleted = await db
    .delete(smsPayments)
    .where(ne(smsPayments.status, "credited"))
    .returning({ id: smsPayments.id });

  const creditedRefsFreed = await db
    .update(smsPayments)
    .set({
      clientTxnRef: null,
      clientDeclaredAmount: null,
      failReason: null,
      updatedAt: new Date(),
    })
    .where(and(eq(smsPayments.status, "credited"), isNotNull(smsPayments.clientTxnRef)))
    .returning({ id: smsPayments.id });

  invalidateAdminPanelCache();
  return {
    inboxArchived: inboxArchived.length,
    pendingDeleted: pendingDeleted.length,
    creditedRefsFreed: creditedRefsFreed.length,
  };
}

/* ------------------------------------------------------------------ */
/* Réception des SMS du téléphone administrateur                      */
/* ------------------------------------------------------------------ */

export interface IngestMessage {
  sender: string;
  body: string;
  receivedAt: string;
}

export interface IngestResult {
  smsHash: string;
  status: "accepted" | "duplicate" | "ignored_sender" | "unrecognized" | "matched";
  matchResult?: MatchResult;
  detail?: string;
}

/**
 * Enregistre un lot de SMS envoyés par le téléphone.
 * Aucun SMS n'est jamais perdu : un SMS non reconnu ou d'un expéditeur inconnu
 * est stocké avec son statut d'analyse, visible dans l'admin.
 */
export async function ingestSmsBatch(input: {
  deviceId: string;
  messages: IngestMessage[];
}): Promise<{ results: IngestResult[] }> {
  const results: IngestResult[] = [];

  for (const message of input.messages) {
    const sender = String(message.sender ?? "").slice(0, 80);
    const body = String(message.body ?? "").slice(0, 2_000);
    const receivedAtDate = new Date(message.receivedAt);
    const receivedAt = Number.isFinite(receivedAtDate.getTime())
      ? receivedAtDate
      : new Date();
    if (!sender || !body) continue;

    const smsHash = smsFingerprint({
      sender,
      body,
      receivedAt: receivedAt.toISOString(),
    });

    const allowed = senderAllowed(sender);
    const operatorHint = operatorForSender(sender);
    const parsed = allowed
      ? parseSms({ sender, body, operatorHint })
      : { kind: "unknown" as const, operator: null, amount: null, txnRef: null, senderName: null, senderPhone: null };

    const parseStatus = !allowed
      ? "ignored_sender"
      : parsed.kind === "incoming_credit" && parsed.amount
        ? "parsed"
        : "unrecognized";

    // Une même référence de transfert n'entre qu'une seule fois, même si le
    // téléphone la renvoie avec un horodatage légèrement différent (relecture de
    // la boîte SMS) : sans ce garde-fou, une seconde copie du même SMS pourrait
    // créditer une seconde demande.
    if (parseStatus === "parsed" && parsed.txnRef) {
      const [known] = await db
        .select({ id: smsInbox.id })
        .from(smsInbox)
        .where(eq(smsInbox.parsedTxnRef, parsed.txnRef))
        .limit(1);
      if (known) {
        results.push({ smsHash, status: "duplicate", detail: "Référence déjà reçue" });
        continue;
      }
    }

    const [inserted] = await db
      .insert(smsInbox)
      .values({
        smsHash,
        deviceId: input.deviceId,
        sender,
        // Le corps conservé ne doit jamais contenir de code à usage unique :
        // l'analyse a déjà eu lieu sur le texte brut, on stocke une version masquée.
        body: redactSmsSecrets(body),
        receivedAt,
        parsedOperator: parsed.operator ?? null,
        parsedKind: parsed.kind,
        parsedAmount: parsed.amount ?? null,
        parsedTxnRef: parsed.txnRef ?? null,
        parsedSenderName: parsed.senderName ?? null,
        parsedSenderPhone: parsed.senderPhone ?? null,
        parseStatus,
        matchResult: parseStatus === "parsed" ? null : "none",
        matchNote:
          parseStatus === "ignored_sender"
            ? "Expéditeur absent de la liste blanche"
            : parseStatus === "unrecognized"
              ? "Format non reconnu — validation manuelle possible"
              : null,
      })
      .onConflictDoNothing()
      .returning();

    if (!inserted) {
      results.push({ smsHash, status: "duplicate" });
      continue;
    }
    if (parseStatus === "ignored_sender") {
      results.push({ smsHash, status: "ignored_sender" });
      continue;
    }
    if (parseStatus === "unrecognized") {
      results.push({ smsHash, status: "unrecognized" });
      continue;
    }

    // Un SMS plus vieux que la fenêtre ne peut plus créditer automatiquement :
    // on le signale à l'admin au lieu de le laisser en « aucun paiement ».
    if (
      receivedAt.getTime() <
      Date.now() - smsPaymentSettings().windowMinutes * 60_000 - CLOCK_SKEW_MS
    ) {
      await db
        .update(smsInbox)
        .set({
          matchResult: "expired",
          matchNote: "SMS plus ancien que la fenêtre de validité — validation manuelle possible",
        })
        .where(eq(smsInbox.id, inserted.id));
      results.push({ smsHash, status: "accepted", matchResult: "expired" });
      continue;
    }

    const candidates = await candidatePaymentsFor(inserted);
    if (candidates.length === 0) {
      await db
        .update(smsInbox)
        .set({ matchResult: "none", matchNote: "Aucun paiement en attente ne correspond" })
        .where(eq(smsInbox.id, inserted.id));
      results.push({ smsHash, status: "accepted", matchResult: "none" });
      continue;
    }

    // Deux paiements du même montant: pas de crédit automatique (risque d'inversion).
    const exact = inserted.parsedTxnRef
      ? candidates.find(
          (c) => normalizeTxnRef(c.clientTxnRef) === normalizeTxnRef(inserted.parsedTxnRef)
        )
      : undefined;
    const ambiguous = !exact && candidates.length > 1;
    const target = exact ?? candidates[0];

    if (ambiguous) {
      await db
        .update(smsInbox)
        .set({
          matchResult: "ambiguous",
          matchNote: `${candidates.length} paiements du même montant en attente — validation manuelle requise`,
        })
        .where(eq(smsInbox.id, inserted.id));
      results.push({ smsHash, status: "accepted", matchResult: "ambiguous" });
      continue;
    }

    const outcome = await evaluatePair(target, inserted, {
      // Sans référence saisie par le joueur, on s'appuie sur le montant exact
      // et l'unicité du candidat ; l'opérateur déclaré ne bloque pas.
      requireSubmittedTxn: Boolean(target.clientTxnRef),
      ignoreOperator: !target.clientTxnRef,
      requireSmsAfterCreation: !target.clientTxnRef,
    });
    await db
      .update(smsInbox)
      .set({
        matchedPaymentId: outcome.result === "matched" ? target.id : null,
        matchResult: outcome.result,
        matchNote: outcome.note ?? null,
      })
      .where(eq(smsInbox.id, inserted.id));
    results.push({
      smsHash,
      status: outcome.result === "matched" ? "matched" : "accepted",
      matchResult: outcome.result,
      detail: outcome.note,
    });
  }

  return { results };
}

/* ------------------------------------------------------------------ */
/* Signal de vie du téléphone                                         */
/* ------------------------------------------------------------------ */

export async function recordDeviceHeartbeat(input: {
  deviceId: string;
  label?: string | null;
  appVersion?: string | null;
  batteryLevel?: number | null;
  pendingCount?: number | null;
}): Promise<void> {
  const battery =
    input.batteryLevel != null && Number.isFinite(input.batteryLevel)
      ? Math.max(0, Math.min(100, Math.round(input.batteryLevel)))
      : null;
  const pending =
    input.pendingCount != null && Number.isFinite(input.pendingCount)
      ? Math.max(0, Math.round(input.pendingCount))
      : 0;

  await db
    .insert(smsDevices)
    .values({
      deviceId: input.deviceId,
      label: input.label?.slice(0, 80) ?? "Téléphone admin",
      appVersion: input.appVersion?.slice(0, 40) ?? null,
      batteryLevel: battery,
      pendingCount: pending,
      lastSeenAt: new Date(),
    })
    .onConflictDoUpdate({
      target: smsDevices.deviceId,
      set: {
        label: input.label?.slice(0, 80) ?? sql`${smsDevices.label}`,
        appVersion: input.appVersion?.slice(0, 40) ?? sql`${smsDevices.appVersion}`,
        batteryLevel: battery ?? sql`${smsDevices.batteryLevel}`,
        pendingCount: pending,
        lastSeenAt: new Date(),
      },
    });
}

/* ------------------------------------------------------------------ */
/* Statut joueur                                                      */
/* ------------------------------------------------------------------ */

/**
 * Relit une demande de paiement **en tentant le rapprochement** si elle est
 * encore ouverte.
 *
 * Appelée à chaque lecture de statut (toutes les 5 s), elle rattrape les SMS
 * arrivés avant la création de la demande, ceux relayés avec du retard, et les
 * cas où l'écran affichait « vérification » sans qu'aucun rapprochement n'ait
 * été retenté. Les règles de sûreté restent celles de `evaluatePair` : montant
 * exact, candidat unique, référence identique prioritaire.
 */
export async function resolveSmsPayment(input: {
  userId: number;
  ref: string;
}): Promise<PublicSmsPayment | null> {
  const [row] = await db
    .select()
    .from(smsPayments)
    .where(and(eq(smsPayments.ref, input.ref), eq(smsPayments.userId, input.userId)))
    .limit(1);
  if (!row) return null;

  if (row.status === "awaiting_transfer" || row.status === "submitted") {
    try {
      await matchPaymentAgainstInbox(row);
    } catch {
      // Un rapprochement en échec ne doit jamais empêcher l'affichage du statut.
    }
  }
  return getSmsPaymentByRef(input);
}

export async function getSmsPaymentByRef(input: {
  userId: number;
  ref: string;
}): Promise<PublicSmsPayment | null> {
  const [row] = await db
    .select()
    .from(smsPayments)
    .where(and(eq(smsPayments.ref, input.ref), eq(smsPayments.userId, input.userId)))
    .limit(1);
  if (!row) return null;

  // Expiration paresseuse : évite d'attendre le cron pour un affichage juste.
  if (
    (row.status === "awaiting_transfer" || row.status === "submitted") &&
    row.expiresAt.getTime() < Date.now()
  ) {
    const [expired] = await db
      .update(smsPayments)
      .set({ status: "expired", updatedAt: new Date() })
      .where(and(eq(smsPayments.id, row.id), eq(smsPayments.status, row.status)))
      .returning();
    if (expired) return publicSmsPayment(expired);
  }
  return publicSmsPayment(row);
}

/** Liste des paiements par SMS du joueur (écran « transactions »). */
export async function listUserSmsPayments(userId: number, limit = 20) {
  const rows = await db
    .select()
    .from(smsPayments)
    .where(eq(smsPayments.userId, userId))
    .orderBy(desc(smsPayments.createdAt))
    .limit(Math.min(50, Math.max(1, limit)));
  return rows.map((r) => publicSmsPayment(r));
}

/* ------------------------------------------------------------------ */
/* Expiration                                                         */
/* ------------------------------------------------------------------ */

/** Passe en `expired` les demandes dont la fenêtre est dépassée (cron). */
export async function expireStaleSmsPayments(): Promise<number> {
  const rows = await db
    .update(smsPayments)
    .set({ status: "expired", updatedAt: new Date() })
    .where(
      and(
        inArray(smsPayments.status, ["awaiting_transfer", "submitted"]),
        sql`${smsPayments.expiresAt} < now() - interval '5 minutes'`
      )
    )
    .returning({ id: smsPayments.id });
  return rows.length;
}

/* ------------------------------------------------------------------ */
/* Administration                                                     */
/* ------------------------------------------------------------------ */

export interface AdminSmsOverview {
  config: {
    enabled: boolean;
    accounts: Array<{
      operator: SmsPaymentOperator;
      label: string;
      number: string;
      ussd: string;
      senders: string[];
    }>;
    senderWhitelist: string[];
    windowMinutes: number;
    maxOpenPerUser: number;
    maxSubmitsPerHour: number;
    gatewayConfigured: boolean;
  };
  stats: {
    todayCredited: number;
    todayAmountLocal: number;
    pending: number;
    unmatchedSms: number;
    unrecognizedSms: number;
  };
  device: {
    deviceId: string;
    label: string | null;
    appVersion: string | null;
    batteryLevel: number | null;
    pendingCount: number;
    lastSeenAt: string | null;
    lastSmsAt: string | null;
    smsCount: number;
    online: boolean;
    minutesOffline: number | null;
  } | null;
  payments: Array<{
    id: number;
    ref: string;
    user: string;
    userId: number;
    operator: string;
    amountLocal: number;
    status: SmsPaymentStatus;
    clientTxnRef: string | null;
    attempts: number;
    failReason: string | null;
    reviewNote: string | null;
    createdAt: string;
    expiresAt: string;
    smsId: number | null;
  }>;
  inbox: Array<{
    id: number;
    sender: string;
    body: string;
    receivedAt: string;
    parseStatus: string;
    parsedAmount: number | null;
    parsedTxnRef: string | null;
    parsedOperator: string | null;
    parsedSenderName: string | null;
    matchResult: string | null;
    matchNote: string | null;
    matchedPaymentId: number | null;
  }>;
}

const OFFLINE_ALERT_MS = 5 * 60_000;

export async function getAdminSmsOverview(): Promise<AdminSmsOverview> {
  // Aperçu renvoyé après « Enregistrer » : il doit refléter la valeur écrite.
  await ensureAdminSettingsWarm({ keys: ["sms_payment"] });
  const settings = smsPaymentSettings();

  const [device] = await db
    .select()
    .from(smsDevices)
    .orderBy(desc(smsDevices.lastSeenAt))
    .limit(1);

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  const [paidToday] = await db
    .select({
      total: count(),
      amount: sql<number>`COALESCE(SUM(${smsPayments.amountLocal}), 0)::int`,
    })
    .from(smsPayments)
    .where(
      and(
        eq(smsPayments.status, "credited"),
        gte(smsPayments.updatedAt, todayStart)
      )
    );

  const [pendingRow] = await db
    .select({ total: count() })
    .from(smsPayments)
    .where(inArray(smsPayments.status, ["awaiting_transfer", "submitted"]));

  const [unmatchedRow] = await db
    .select({ total: count() })
    .from(smsInbox)
    .where(and(eq(smsInbox.parseStatus, "parsed"), isNull(smsInbox.matchedPaymentId)));

  const [unrecognizedRow] = await db
    .select({ total: count() })
    .from(smsInbox)
    .where(eq(smsInbox.parseStatus, "unrecognized"));

  const paymentRows = await db
    .select({
      id: smsPayments.id,
      ref: smsPayments.ref,
      userId: smsPayments.userId,
      user: appUser.name,
      operator: smsPayments.operator,
      amountLocal: smsPayments.amountLocal,
      status: smsPayments.status,
      clientTxnRef: smsPayments.clientTxnRef,
      attempts: smsPayments.attempts,
      failReason: smsPayments.failReason,
      reviewNote: smsPayments.reviewNote,
      createdAt: smsPayments.createdAt,
      expiresAt: smsPayments.expiresAt,
      smsId: smsPayments.smsId,
    })
    .from(smsPayments)
    .leftJoin(appUser, eq(appUser.id, smsPayments.userId))
    .orderBy(desc(smsPayments.createdAt))
    .limit(100);

  const inboxRows = await db
    .select()
    .from(smsInbox)
    .orderBy(desc(smsInbox.receivedAt))
    .limit(100);

  const lastSeen = device?.lastSeenAt ?? null;
  const minutesOffline = lastSeen
    ? Math.floor((Date.now() - lastSeen.getTime()) / 60_000)
    : null;

  return {
    config: {
      enabled: settings.enabled,
      accounts: settings.accounts.map((a) => ({
        operator: a.operator,
        label: a.label,
        number: a.number,
        ussd: a.ussd,
        senders: a.senders ?? [],
      })),
      senderWhitelist: settings.senderWhitelist ?? [],
      windowMinutes: settings.windowMinutes,
      maxOpenPerUser: settings.maxOpenPerUser,
      maxSubmitsPerHour: settings.maxSubmitsPerHour,
      gatewayConfigured: (process.env.SMS_GATEWAY_SECRET ?? "").trim().length >= 16,
    },
    stats: {
      todayCredited: Number(paidToday?.total ?? 0),
      todayAmountLocal: Number(paidToday?.amount ?? 0),
      pending: Number(pendingRow?.total ?? 0),
      unmatchedSms: Number(unmatchedRow?.total ?? 0),
      unrecognizedSms: Number(unrecognizedRow?.total ?? 0),
    },
    device: device
      ? {
          deviceId: device.deviceId,
          label: device.label,
          appVersion: device.appVersion,
          batteryLevel: device.batteryLevel,
          pendingCount: device.pendingCount,
          lastSeenAt: device.lastSeenAt.toISOString(),
          lastSmsAt: device.lastSmsAt ? device.lastSmsAt.toISOString() : null,
          smsCount: device.smsCount,
          online:
            lastSeen != null && Date.now() - lastSeen.getTime() <= OFFLINE_ALERT_MS,
          minutesOffline,
        }
      : null,
    payments: paymentRows.map((p) => ({
      id: p.id,
      ref: p.ref,
      user: p.user ?? `#${p.userId}`,
      userId: p.userId,
      operator: p.operator,
      amountLocal: p.amountLocal,
      status: p.status,
      clientTxnRef: p.clientTxnRef,
      attempts: p.attempts,
      failReason: p.failReason,
      reviewNote: p.reviewNote,
      createdAt: p.createdAt.toISOString(),
      expiresAt: p.expiresAt.toISOString(),
      smsId: p.smsId,
    })),
    inbox: inboxRows.map((s) => ({
      id: s.id,
      sender: s.sender,
      body: s.body,
      receivedAt: s.receivedAt.toISOString(),
      parseStatus: s.parseStatus,
      parsedAmount: s.parsedAmount,
      parsedTxnRef: s.parsedTxnRef,
      parsedOperator: s.parsedOperator,
      parsedSenderName: s.parsedSenderName,
      matchResult: s.matchResult,
      matchNote: s.matchNote,
      matchedPaymentId: s.matchedPaymentId,
    })),
  };
}

/** Validation manuelle par l'administrateur (motif obligatoire). */
export async function adminValidateSmsPayment(input: {
  paymentId: number;
  adminId: number;
  note: string;
  smsId?: number | null;
}): Promise<
  { ok: true; creditedLocal: number } | { ok: false; status: number; error: string }
> {
  const note = input.note.trim().slice(0, 400);
  if (note.length < 3) {
    return { ok: false, status: 400, error: "Un motif de validation est obligatoire" };
  }
  const [payment] = await db
    .select()
    .from(smsPayments)
    .where(eq(smsPayments.id, input.paymentId))
    .limit(1);
  if (!payment) return { ok: false, status: 404, error: "Paiement introuvable" };
  if (payment.status === "credited") {
    return { ok: false, status: 409, error: "Ce paiement est déjà crédité" };
  }

  // Le geste de l'admin est explicite : on crédite le montant réellement
  // encaissé (celui du SMS) dans les mêmes bornes que le rapprochement
  // automatique, sinon le montant demandé.
  let creditAmountLocal: number | undefined;
  let creditedLocal = payment.amountLocal;
  if (input.smsId) {
    const [sms] = await db
      .select({ parsedAmount: smsInbox.parsedAmount })
      .from(smsInbox)
      .where(eq(smsInbox.id, input.smsId))
      .limit(1);
    const parsed = sms?.parsedAmount ?? null;
    if (parsed != null && parsed !== payment.amountLocal) {
      const ratio = parsed / payment.amountLocal;
      if (ratio >= REF_CREDIT_MIN_RATIO && ratio <= REF_CREDIT_MAX_RATIO) {
        creditAmountLocal = parsed;
        creditedLocal = parsed;
      }
    }
  }

  const { creditedNow } = await creditSmsPayment(payment.id, input.smsId ?? null, {
    amountLocal: creditAmountLocal,
  });
  if (!creditedNow) {
    return { ok: false, status: 409, error: "Ce paiement a déjà été traité" };
  }

  await db
    .update(smsPayments)
    .set({ reviewedBy: input.adminId, reviewNote: note, updatedAt: new Date() })
    .where(eq(smsPayments.id, payment.id));
  if (input.smsId) {
    await db
      .update(smsInbox)
      .set({ matchedPaymentId: payment.id, matchResult: "matched", matchNote: note })
      .where(eq(smsInbox.id, input.smsId));
  }
  return { ok: true, creditedLocal };
}

/** Refus motivé (le solde n'est jamais touché). */
export async function adminRejectSmsPayment(input: {
  paymentId: number;
  adminId: number;
  note: string;
}): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const note = input.note.trim().slice(0, 400);
  if (note.length < 3) {
    return { ok: false, status: 400, error: "Un motif de refus est obligatoire" };
  }
  const [rejected] = await db
    .update(smsPayments)
    .set({
      status: "rejected",
      reviewedBy: input.adminId,
      reviewNote: note,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(smsPayments.id, input.paymentId),
        inArray(smsPayments.status, ["awaiting_transfer", "submitted", "expired"])
      )
    )
    .returning();
  if (!rejected) {
    return { ok: false, status: 409, error: "Ce paiement ne peut plus être refusé" };
  }
  return { ok: true };
}

/** Rattache manuellement un SMS à un paiement puis tente le crédit. */
export async function adminAttachSms(input: {
  smsId: number;
  paymentId: number;
  adminId: number;
}): Promise<{ ok: true; matched: boolean; note?: string } | { ok: false; status: number; error: string }> {
  const [sms] = await db.select().from(smsInbox).where(eq(smsInbox.id, input.smsId)).limit(1);
  if (!sms) return { ok: false, status: 404, error: "SMS introuvable" };
  const [payment] = await db
    .select()
    .from(smsPayments)
    .where(eq(smsPayments.id, input.paymentId))
    .limit(1);
  if (!payment) return { ok: false, status: 404, error: "Paiement introuvable" };

  // Geste explicite d'un administrateur : l'exigence d'ID soumis est levée,
  // mais le montant et la fenêtre restent contrôlés.
  const outcome = await evaluatePair(
    payment,
    {
      id: sms.id,
      parsedAmount: sms.parsedAmount,
      parsedTxnRef: sms.parsedTxnRef,
      parsedOperator: sms.parsedOperator,
      receivedAt: sms.receivedAt,
    },
    { requireSubmittedTxn: false }
  );
  await db
    .update(smsInbox)
    .set({
      matchedPaymentId: outcome.result === "matched" ? payment.id : null,
      matchResult: outcome.result,
      matchNote: outcome.note ?? `Rattachement manuel par admin #${input.adminId}`,
    })
    .where(eq(smsInbox.id, sms.id));
  return { ok: true, matched: outcome.result === "matched", note: outcome.note };
}

export type { SmsDeviceRow };
