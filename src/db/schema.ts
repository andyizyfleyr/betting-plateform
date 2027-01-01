import {
  bigint,
  boolean,
  check,
  doublePrecision,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export interface RealStatSnapshot {
  sec: number;
  sotH: number;
  sotA: number;
  shH: number;
  shA: number;
  corH: number;
  corA: number;
}

export interface RealLiveFeedProbs {
  pHome: number;
  pDraw: number;
  pAway: number;
  source: "bookmaker_live" | "espn_live" | "blended";
  updatedAtSec: number | null;
  /** Heure de mise à jour fournie par la source, pas l’heure de réception. */
  sourceUpdatedAt?: string | null;
  scoreHome?: number | null;
  scoreAway?: number | null;
}

/** Statistiques officielles d'un match réel récupérées gratuitement depuis le flux sportif public. */
export interface RealMatchStats {
  possessionHome: number | null;
  possessionAway: number | null;
  shotsTotalHome: number | null;
  shotsTotalAway: number | null;
  shotsOnTargetHome: number | null;
  shotsOnTargetAway: number | null;
  cornersHome: number | null;
  cornersAway: number | null;
  foulsHome: number | null;
  foulsAway: number | null;
  offsidesHome: number | null;
  offsidesAway: number | null;
  savesHome: number | null;
  savesAway: number | null;
  yellowCardsHome: number | null;
  yellowCardsAway: number | null;
  htHomeScore: number | null;
  htAwayScore: number | null;
  clockSeconds?: number | null;
  clockPeriod?: number | null;
  /** Fenêtre glissante de snapshots stats pour mesurer la pression offensive des 10–15 dernières minutes. */
  statSnapshots?: RealStatSnapshot[];
  /** Probabilités live 1X2 officielles (cotes `current` bookmaker et/ou modèle live ESPN). */
  liveFeedProbs?: RealLiveFeedProbs | null;
  /** Espérance de buts totale issue de la ligne Over/Under bookmaker ou du modèle Elo ligue. */
  feedTotalGoalsExpected?: number | null;
  updatedAt: string;
}

/**
 * Matchs de football.
 * status: "live" | "upcoming" | "finished"
 * regime: "open" | "closed" | "balanced" — ouverture du match (effet de terrain, pression).
 */
export const matches = pgTable("matches", {
  id: serial("id").primaryKey(),
  sport: text("sport").notNull(),
  league: text("league").notNull(),
  homeTeam: text("home_team").notNull(),
  awayTeam: text("away_team").notNull(),
  homeScore: integer("home_score"),
  awayScore: integer("away_score"),
  status: text("status").notNull().default("upcoming"),
  minute: text("minute"),
  startsAt: timestamp("starts_at", { mode: "date" }).notNull(),
  oddsHome: doublePrecision("odds_home").notNull(),
  oddsDraw: doublePrecision("odds_draw"),
  oddsAway: doublePrecision("odds_away").notNull(),
  /**
   * Cote d'ouverture archivée (prix avant-match au coup d'envoi).
   * N'est jamais modifiée par le moteur live : sert à l'historique / Résultats.
   */
  openOddsHome: doublePrecision("open_odds_home"),
  openOddsDraw: doublePrecision("open_odds_draw"),
  openOddsAway: doublePrecision("open_odds_away"),
  /**
   * Cote de clôture archivée (dernier prix tant que les marchés sont ouverts).
   * Figée définitivement à la fermeture des marchés (~85'), jamais écrasée au coup de sifflet.
   */
  closeOddsHome: doublePrecision("close_odds_home"),
  closeOddsDraw: doublePrecision("close_odds_draw"),
  closeOddsAway: doublePrecision("close_odds_away"),
  suspended: boolean("suspended").notNull().default(false),
  /** Horodatage réel du dernier but : blocage du marché 3 s après un but. */
  lastGoalAt: timestamp("last_goal_at", { mode: "date" }),
  /** Horodatage de fin du match (pour le nettoyage). */
  finishedAt: timestamp("finished_at", { mode: "date" }),
  /** Cartons rouges reçus (0 ou 1 par équipe en pratique). */
  redHome: integer("red_home").notNull().default(0),
  redAway: integer("red_away").notNull().default(0),
  /** Journal d'événements : [{type:"goal","team":"home","minute":23,"player":"O. Dembélé"},…]. */
  events: jsonb("events").$type<
    Array<{ type: string; team: string; minute: number; player?: string; atSecond?: number }>
  >().default([]),
  /** Historique des mouvements de cote : [{minute,market,selection,from,to}] */
  tickHistory: jsonb("tick_history").$type<Array<{ minute: number; market: string; selection: string; from: number; to: number }>>().default([]),
  /** Régime de match : "open" (match ouvert), "closed" (match fermé), "balanced". */
  regime: text("regime").notNull().default("balanced"),
  /** Facteur de forme EWMA : 1 = neutre, >1 équipe en forme, <1 en difficulté. */
  homeForm: doublePrecision("home_form").notNull().default(1),
  awayForm: doublePrecision("away_form").notNull().default(1),
  /** Ligne de handicap asiatique courante (null = pas de handicap). */
  asianHandicapLine: doublePrecision("asian_handicap_line"),
  /** Logo du club à domicile (URL d'image, optionnel). */
  homeLogo: text("home_logo"),
  /** Logo du club à l'extérieur (URL d'image, optionnel). */
  awayLogo: text("away_logo"),
  /**
   * Marchés personnalisés (source = "manual") saisis par l'admin :
   * cotes libres sur des marchés existants. Si présent, ce tableau est
   * servi tel quel au client — sinon on construit les marchés au Poisson.
   */
  markets: jsonb("markets").$type<
    Array<{
      key: string;
      label: string;
      short: string;
      outcomes: Array<{ key: string; label: string; short: string; odds: number }>;
      rows?: Array<{ label: string; outcomes: Array<{ key: string; label: string; short: string; odds: number }> }>;
    }>
  >(),
  /** Marqueur du moteur virtuel : seules les lignes "virtual" sont affichées. */
  source: text("source").notNull().default("virtual"),
  /** Durée contractuelle enregistrée pour compatibilité des matchs existants. */
  virtualDurationSeconds: integer("virtual_duration_seconds").notNull().default(60),
  /** Verrouillage individuel du scénario final (Mode 1 verrouillé ou score forcé par l'admin). */
  scenarioLocked: boolean("scenario_locked").notNull().default(false),
  /** Nonce incrémenté lorsque l'admin relance un tirage de scénario avant/pendant le match. */
  scenarioNonce: integer("scenario_nonce").notNull().default(0),
  /** Chronologie pré-calculée ou forcée (buts & cartons rouges minute par minute, strictement serveur). */
  scriptedEvents: jsonb("scripted_events").$type<
    Array<{ type: string; team: string; minute: number; player?: string; atSecond?: number; planVersion?: 2 }>
  >(),
  /** Identifiant officiel externe du match réel (ex. événement ESPN public sans clé API). */
  externalId: text("external_id"),
  /** Code ligue externe officiel (ex. "uefa.champions", "eng.1", "fra.1"). */
  externalLeague: text("external_league"),
  /** Active la synchronisation automatique du direct, des stats et du score final sur un match réel. */
  autoSync: boolean("auto_sync").notNull().default(true),
  /** Score officiel à la mi-temps (lorsqu'il est connu / remonté par le flux réel). */
  htHomeScore: integer("ht_home_score"),
  htAwayScore: integer("ht_away_score"),
  /** Vraies statistiques officielles du match réel (possession, tirs, corners, fautes, arrêts…). */
  realStats: jsonb("real_stats").$type<RealMatchStats | null>(),
  /** Horodatage de la dernière synchronisation réussie depuis le flux sportif public. */
  feedSyncedAt: timestamp("feed_synced_at", { mode: "date" }),
  /** Premier horodatage où la fin officielle du match a été détectée (fenêtre anti-VAR). */
  feedFinishedAt: timestamp("feed_finished_at", { mode: "date" }),
  /** Note d'état du flux officiel affichée dans l'administration. */
  feedStatusNote: text("feed_status_note"),
});

/**
 * Paris placés par l'utilisateur.
 * status: "pending" | "won" | "lost" | "cashed"
 */
export const bets = pgTable("bets", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().default(1),
  matchId: integer("match_id").references(() => matches.id),
  sport: text("sport").notNull(),
  league: text("league").notNull(),
  homeTeam: text("home_team").notNull(),
  awayTeam: text("away_team").notNull(),
  market: text("market").notNull().default("result"), // clé du marché (résultat, O/U, BTTS, …)
  selection: text("selection").notNull(), // "home" | "draw" | "away" | clé d'issue du marché
  selectionLabel: text("selection_label").notNull(),
  odds: doublePrecision("odds").notNull(),
  stake: doublePrecision("stake").notNull(),
  potentialWin: doublePrecision("potential_win").notNull(),
  status: text("status").notNull().default("pending"),
  cashOutAmount: doublePrecision("cash_out_amount"),
  /** Multiplicateur de payout pour handicap asiatique (1 = gain, 0.5 = demi-gain, 0 = perte, push = 0 + remboursement). */
  payoutMultiplier: doublePrecision("payout_multiplier").notNull().default(1),
  /** Mise remboursée sur push (handicap asiatique quarter-ball). */
  stakeReturned: doublePrecision("stake_returned").notNull().default(0),
  /** Cote de clôture du marché au moment du règlement (CLV tracking). */
  closingOdds: doublePrecision("closing_odds"),
  /** Flag risque (latence admin-clic, marché quasi décidé…) pour revue manuelle. */
  riskFlag: text("risk_flag"),
  /** Clé d'idempotence client unique par joueur (empêche tout double débit sur double clic / retry réseau). */
  idempotencyKey: text("idempotency_key"),
  /** Clé d'idempotence dédiée au Cash Out de ce pari. */
  cashoutIdempotencyKey: text("cashout_idempotency_key"),
  placedAt: timestamp("placed_at", { mode: "date" }).notNull().defaultNow(),
  settledAt: timestamp("settled_at", { mode: "date" }),
});

export interface PredictionOption {
  key: string;
  label: string;
  odds: number;
}

/**
 * Questions de prédiction (marchés Oui/Non ou Choix multiples à cotes fixes).
 * status: "open" | "resolved"
 * resolution: "yes" | "no" | clé d'option gagnante | null (null tant que non résolue)
 * seedValue: graine déterministe utilisée à la résolution (jamais exposée au client).
 */
export const predictionQuestions = pgTable("prediction_questions", {
  id: serial("id").primaryKey(),
  question: text("question").notNull(),
  category: text("category").notNull(),
  status: text("status").notNull().default("open"),
  resolution: text("resolution"),
  seedValue: integer("seed_value").notNull().default(0),
  /**
   * Source d'autorité de l'issue : "draw" (tirage serveur historique, questions
   * manuelles/legacy), "espn_match" (match réel suivi), "espn_league_goals"
   * (comparaison de buts entre ligues) ou "binance_price" (prix de référence).
   */
  source: text("source").notNull().default("draw"),
  /** Référence source : externalId ESPN (espn_match) ou symbole Binance (binance_price). */
  sourceRef: text("source_ref"),
  /** Slug de ligue ESPN associé (espn_match uniquement, pour le repli summary). */
  sourceLeague: text("source_league"),
  /** Règle d'évaluation : "over25" | "home_win" | "most_goals" | "price_up". */
  rule: text("rule").notNull().default(""),
  /** Valeur de référence figée à la création (prix Binance à l'ouverture). */
  referenceValue: doublePrecision("reference_value"),
  /** Preuve lisible de la valeur observée à la résolution (audit/litiges). */
  resolutionEvidence: text("resolution_evidence"),
  oddsYes: doublePrecision("odds_yes").notNull(),
  oddsNo: doublePrecision("odds_no").notNull(),
  /** Options pour les questions à choix multiples (null = question binaire Oui/Non). */
  options: jsonb("options").$type<PredictionOption[] | null>(),
  volume: doublePrecision("volume").notNull().default(0),
  yesCount: integer("yes_count").notNull().default(0),
  noCount: integer("no_count").notNull().default(0),
  resolvesAt: timestamp("resolves_at", { mode: "date" }).notNull(),
  resolvedAt: timestamp("resolved_at", { mode: "date" }),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

/**
 * Paris placés sur les questions de prédiction.
 * status: "pending" | "won" | "lost"
 */
export const predictionBets = pgTable("prediction_bets", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().default(1),
  questionId: integer("question_id")
    .notNull()
    .references(() => predictionQuestions.id),
  selection: text("selection").notNull(), // "yes" | "no"
  selectionLabel: text("selection_label").notNull(), // "Oui" | "Non"
  /** Instantané de la question (texte + catégorie) à la prise du pari. */
  question: text("question").notNull(),
  category: text("category").notNull(),
  odds: doublePrecision("odds").notNull(),
  stake: doublePrecision("stake").notNull(),
  potentialWin: doublePrecision("potential_win").notNull(),
  status: text("status").notNull().default("pending"),
  cashOutAmount: doublePrecision("cash_out_amount"),
  idempotencyKey: text("idempotency_key"),
  cashoutIdempotencyKey: text("cashout_idempotency_key"),
  placedAt: timestamp("placed_at", { mode: "date" }).notNull().defaultNow(),
  settledAt: timestamp("settled_at", { mode: "date" }),
});

/**
 * Profil + préférences utilisateur.
 * Contrainte SQL stricte `CHECK ("balance" >= 0)` empêchant tout solde négatif au niveau moteur PostgreSQL.
 */
export const appUser = pgTable(
  "app_user",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull().default("Joueur"),
    balance: doublePrecision("balance").notNull().default(0),
    notifications: boolean("notifications").notNull().default(true),
    notifyMatches: boolean("notify_matches").notNull().default(true),
    notifyBets: boolean("notify_bets").notNull().default(true),
    notifyPayments: boolean("notify_payments").notNull().default(true),
    notifyDisputes: boolean("notify_disputes").notNull().default(true),
    sound: boolean("sound").notNull().default(false),
    haptics: boolean("haptics").notNull().default(true),
    oddsFormat: text("odds_format").notNull().default("decimal"), // "decimal" | "fractional"
    language: text("language").notNull().default("fr"),
    /** Pays ISO 3166-1 alpha-2 choisi à l'inscription et verrouillé ensuite (ex: "BJ", "FR", "CA"). */
    countryCode: text("country_code").notNull().default("FR"),
    /** Devise officielle ISO 4217 liée automatiquement au pays (ex: "XOF", "EUR", "CAD"). */
    currency: text("currency").notNull().default("EUR"),
    liveSim: boolean("live_sim").notNull().default(true), // moteur de matchs en direct
    /** Rôle du compte : "user" (joueur) ou "admin" (espace d'administration). */
    role: text("role").notNull().default("user"),
    /**
     * Bonus de dépôt encore verrouillé (non retirable) tant que l'exigence de mise
     * (multiplicateur × bonus, cote ≥ 1,30 / 1,40) n'est pas remplie.
     */
    bonusLocked: doublePrecision("bonus_locked").notNull().default(0),
    /** Nombre de bonus de dépôt déjà accordés (0 à 3 : 50 %, 75 %, puis 100 % du dépôt). */
    bonusStage: integer("bonus_stage").notNull().default(0),
    /** Total des bonus de dépôt crédités, base de calcul de l'exigence de mise. */
    bonusGranted: doublePrecision("bonus_granted").notNull().default(0),
    /** Début du comptage des mises éligibles au déblocage (premier bonus accordé). */
    bonusWagerStart: timestamp("bonus_wager_start", { mode: "date" }),
    /** Version du jeton JWT : incrémentée à la déconnexion pour invalider les anciens cookies partout. */
    tokenVersion: integer("token_version").notNull().default(0),
    /** Suspension/banniment administrateur : le compte ne peut plus se connecter ni parier. */
    suspended: boolean("suspended").notNull().default(false),
    /** Date de fin de suspension (null = suspension à vie jusqu'à désactivation). */
    suspendedUntil: timestamp("suspended_until", { mode: "date" }),
    /** Plafond de mise manuel par l'admin (0 = aucun plafond, hormis les limites globales). */
    stakeLimit: doublePrecision("stake_limit").notNull().default(0),
    /** Authentification JWT. `email` est unique ; `passwordHash` = scrypt. */
    email: text("email").unique(),
    passwordHash: text("password_hash"),
    createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    check("app_user_balance_nonneg_chk", sql`${table.balance} >= 0`),
    check("app_user_bonus_nonneg_chk", sql`${table.bonusLocked} >= 0`),
  ]
);

/**
 * Dépôts (rechargements) effectués via un prestataire : Stripe ou PayPal.
 * status: "pending" | "paid" | "credited" | "failed" | "expired"
 * providerRef = session Stripe (cs_...) ou PayPal order id (8-...).
 * Le crédit du solde est idempotent (status "credited" pivoté une seule fois).
 */
export const deposits = pgTable("deposits", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().default(1),
  provider: text("provider").notNull(), // "stripe" | "paypal" | "mobile_money" | "sepa"
  providerRef: text("provider_ref").notNull(),
  amount: doublePrecision("amount").notNull(),
  currency: text("currency").notNull().default("EUR"),
  status: text("status").notNull().default("pending"),
  idempotencyKey: text("idempotency_key"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { mode: "date" }).notNull().defaultNow(),
});

export interface ComboLeg {
  kind: "sport" | "prediction";
  matchId?: number | null;
  questionId?: number | null;
  sport: string;
  league: string;
  title: string;
  homeTeam?: string;
  awayTeam?: string;
  homeLogo?: string | null;
  awayLogo?: string | null;
  market: string;
  selection: string;
  selectionLabel: string;
  odds: number;
  status: "pending" | "won" | "lost" | "void";
}

/**
 * Paris combinés (2 à 8 sélections : matchs sportifs et/ou questions de prédiction).
 * status: "pending" | "won" | "lost" | "cashed"
 */
export const comboBets = pgTable("combo_bets", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().default(1),
  legs: jsonb("legs").$type<ComboLeg[]>().notNull(),
  baseOdds: doublePrecision("base_odds").notNull(),
  boostPct: doublePrecision("boost_pct").notNull().default(0),
  totalOdds: doublePrecision("total_odds").notNull(),
  stake: doublePrecision("stake").notNull(),
  potentialWin: doublePrecision("potential_win").notNull(),
  status: text("status").notNull().default("pending"),
  cashOutAmount: doublePrecision("cash_out_amount"),
  idempotencyKey: text("idempotency_key"),
  cashoutIdempotencyKey: text("cashout_idempotency_key"),
  placedAt: timestamp("placed_at", { mode: "date" }).notNull().defaultNow(),
  settledAt: timestamp("settled_at", { mode: "date" }),
});

/**
 * Demandes de retrait effectuées par les joueurs.
 * status: "pending" | "approved" | "rejected" | "cancelled"
 */
export const withdrawals = pgTable("withdrawals", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().default(1),
  method: text("method").notNull(), // "iban" | "paypal" | "card" | "mobile_money"
  destination: text("destination").notNull(),
  amount: doublePrecision("amount").notNull(),
  status: text("status").notNull().default("pending"),
  adminNote: text("admin_note"),
  idempotencyKey: text("idempotency_key"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
  processedAt: timestamp("processed_at", { mode: "date" }),
});

/**
 * Registre transactionnel d'idempotence (paris, Cash Out, retraits, dépôts).
 * Garantit l'unicité `(user_id, scope, idempotency_key)`, rejette en `409` toute réutilisation
 * d'une même clé avec une empreinte SHA-256 (`request_hash`) différente, et gère les pannes
 * mid-flight via `status` (`'processing' | 'completed'`) et `expires_at` (TTL court en cours,
 * TTL 24 h une fois complété).
 */
export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    userId: integer("user_id").notNull(),
    scope: text("scope").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(),
    status: text("status").notNull().default("completed"), // "processing" | "completed"
    statusCode: integer("status_code").notNull().default(200),
    responseBody: jsonb("response_body")
      .$type<Record<string, unknown>>()
      .notNull(),
    expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
    createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "idempotency_keys_pk",
      columns: [table.userId, table.scope, table.idempotencyKey],
    }),
  ]
);

/**
 * Registre persistant de dédoublonnage des webhooks entrants par `(provider, event_id)`.
 * Garantit qu'un événement Stripe/PayPal rejoué n'exécute jamais deux fois son traitement.
 */
export const webhookEvents = pgTable(
  "webhook_events",
  {
    provider: text("provider").notNull(),
    eventId: text("event_id").notNull(),
    eventType: text("event_type").notNull(),
    objectId: text("object_id"),
    processedAt: timestamp("processed_at", { mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "webhook_events_pk",
      columns: [table.provider, table.eventId],
    }),
  ]
);

/**
 * Journal des ajustements manuels de solde par l'administration (traçabilité portefeuille).
 */
export const walletAdjustments = pgTable("wallet_adjustments", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  amount: doublePrecision("amount").notNull(), // positif = crédit, négatif = débit
  reason: text("reason").notNull(),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

/**
 * Persistance des modèles de Machine Learning auto-apprenants :
 * - "sharp_detector"    : Régression logistique en ligne + Z-score ajusté de la chance
 * - "market_calibrator" : Calibration bayésienne empirique & auto-correction de marge par segment
 * - "glicko_clubs"      : Forces dynamiques Attaque / Défense / Volatilité (Glicko-2 Poisson)
 * - "recommender_meta"  : Statistiques globales d'affinité & popularité pour la recommandation IA
 */
export const mlModels = pgTable("ml_models", {
  modelKey: text("model_key").primaryKey(),
  version: integer("version").notNull().default(1),
  samplesCount: integer("samples_count").notNull().default(0),
  brierScore: doublePrecision("brier_score").notNull().default(0.21),
  logLoss: doublePrecision("log_loss").notNull().default(0.61),
  state: jsonb("state").$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp("updated_at", { mode: "date" }).notNull().defaultNow(),
});

/**
 * Paramètres globaux d'administration (ex. mode des scénarios de matchs : "dynamic" | "locked").
 */
export const adminSettings = pgTable("admin_settings", {
  settingKey: text("setting_key").primaryKey(),
  value: jsonb("value").$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp("updated_at", { mode: "date" }).notNull().defaultNow(),
});

/**
 * Codes courts de partage de coupons (« Enregistrer / Charger le coupon » type 1xBet, ex. BX-84K2).
 */
export interface SavedCouponLegRecord {
  uid: string;
  kind: "sport" | "prediction";
  matchId?: number;
  matchSource?: "virtual" | "manual";
  questionId?: number;
  title: string;
  homeTeam?: string;
  awayTeam?: string;
  homeLogo?: string | null;
  awayLogo?: string | null;
  league: string;
  market: string;
  selection: string;
  selectionLabel: string;
  odds: number;
  startsAt?: string | null;
  isLive?: boolean;
}

/** Les nouveaux codes ne stockent que l'identifiant de l'événement et le choix ;
 * les champs supplémentaires restent facultatifs pour les anciens coupons. */
export type StoredCouponLeg = Pick<SavedCouponLegRecord, "kind" | "market" | "selection"> & Partial<Omit<SavedCouponLegRecord, "kind" | "market" | "selection">>;
export const savedCoupons = pgTable("saved_coupons", {
  code: text("code").primaryKey(),
  legs: jsonb("legs").$type<StoredCouponLeg[]>().notNull(),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

/**
 * Codes de réinitialisation de mot de passe à usage unique (hachés SHA-256, TTL 15 min).
 */
export const passwordResetTokens = pgTable("password_reset_tokens", {
  id: serial("id").primaryKey(),
  userId: integer("user_id")
    .notNull()
    .references(() => appUser.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  codeHash: text("code_hash").notNull(),
  attempts: integer("attempts").notNull().default(0),
  usedAt: timestamp("used_at", { mode: "date" }),
  expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

export type MatchRow = typeof matches.$inferSelect;
export type BetRow = typeof bets.$inferSelect;
export type PredictionQuestionRow = typeof predictionQuestions.$inferSelect;
export type PredictionBetRow = typeof predictionBets.$inferSelect;
export type ComboBetRow = typeof comboBets.$inferSelect;
export type WithdrawalRow = typeof withdrawals.$inferSelect;
export type WalletAdjustmentRow = typeof walletAdjustments.$inferSelect;
export type MlModelRow = typeof mlModels.$inferSelect;
export type AppUserRow = typeof appUser.$inferSelect;
export type DepositRow = typeof deposits.$inferSelect;
export type PasswordResetTokenRow = typeof passwordResetTokens.$inferSelect;

/** Réclamations liées à un ticket ; elles ne modifient jamais les soldes. */
export const betDisputes = pgTable("bet_disputes", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => appUser.id),
  betKind: text("bet_kind").notNull(),
  betId: integer("bet_id").notNull(),
  message: text("message").notNull(),
  status: text("status").notNull().default("open"),
  adminReply: text("admin_reply"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { mode: "date" }).notNull().defaultNow(),
});

/* ------------------------------------------------------------------------- */
/* Paiement par SMS (Bénin) — Mobile Money USSD + confirmation SMS du phone   */
/* ------------------------------------------------------------------------- */

/** Opérateurs Mobile Money pris en charge (Bénin uniquement). */
export type SmsPaymentOperator = "mtn" | "moov" | "celtiis";

/**
 * Statuts d'un paiement par SMS :
 * - `awaiting_transfer` : créé, le joueur doit encore payer par USSD ;
 * - `submitted`         : ID de transaction + montant déclarés, en attente du SMS ;
 * - `credited`          : SMS rapproché, solde crédité (fin de vie) ;
 * - `rejected`          : refusé par un administrateur (motif conservé) ;
 * - `expired`           : fenêtre de 30 min dépassée sans SMS.
 */
export type SmsPaymentStatus =
  | "awaiting_transfer"
  | "submitted"
  | "credited"
  | "rejected"
  | "expired";

/** Paiement initié par un joueur, réglé par un transfert Mobile Money vérifié par SMS. */
export const smsPayments = pgTable("sms_payments", {
  id: serial("id").primaryKey(),
  /** Référence publique opaque (`SMS-XXXXXXXXXX`) utilisée pour le suivi. */
  ref: text("ref").notNull().unique(),
  userId: integer("user_id").notNull(),
  operator: text("operator").notNull().$type<SmsPaymentOperator>(),
  /** Numéro Mobile Money qui doit recevoir l'argent. */
  payToNumber: text("pay_to_number").notNull(),
  ussdCode: text("ussd_code").notNull(),
  /** Montant exact à envoyer, en devise locale (entier, FCFA). */
  amountLocal: integer("amount_local").notNull(),
  currency: text("currency").notNull().default("XOF"),
  /** Contre-valeur créditée en pivot EUR, figée à la création. */
  amountEur: doublePrecision("amount_eur").notNull(),
  status: text("status").notNull().default("awaiting_transfer").$type<SmsPaymentStatus>(),
  /** ID de transaction saisi par le joueur (normalisé en majuscules). */
  clientTxnRef: text("client_txn_ref"),
  clientDeclaredAmount: integer("client_declared_amount"),
  /** SMS de confirmation qui a validé le paiement. */
  smsId: integer("sms_id"),
  /** Dépôt effectif inséré dans `deposits` au moment du crédit. */
  depositId: integer("deposit_id"),
  attempts: integer("attempts").notNull().default(0),
  failReason: text("fail_reason"),
  reviewedBy: integer("reviewed_by"),
  reviewNote: text("review_note"),
  idempotencyKey: text("idempotency_key"),
  expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { mode: "date" }).notNull().defaultNow(),
});

/**
 * Boîte de réception brute des SMS envoyés par le téléphone administrateur.
 * Un SMS est TOUJOURS conservé, même non reconnu ou expéditeur non autorisé :
 * c'est la seule trace exploitable si un joueur conteste.
 */
export const smsInbox = pgTable("sms_inbox", {
  id: serial("id").primaryKey(),
  /** SHA-256 de (expéditeur|corps|horodatage) : anti-doublon des renvois du téléphone. */
  smsHash: text("sms_hash").notNull().unique(),
  deviceId: text("device_id").notNull(),
  sender: text("sender").notNull(),
  body: text("body").notNull(),
  /** Horodatage de réception sur le téléphone. */
  receivedAt: timestamp("received_at", { mode: "date" }).notNull(),
  parsedOperator: text("parsed_operator"),
  /** `incoming_credit` (argent reçu) ou `unknown`. */
  parsedKind: text("parsed_kind"),
  parsedAmount: integer("parsed_amount"),
  parsedTxnRef: text("parsed_txn_ref"),
  parsedSenderName: text("parsed_sender_name"),
  parsedSenderPhone: text("parsed_sender_phone"),
  /** `parsed` | `unrecognized` | `ignored_sender` */
  parseStatus: text("parse_status").notNull().default("unrecognized"),
  matchedPaymentId: integer("matched_payment_id"),
  /** `matched` | `amount_mismatch` | `txn_mismatch` | `expired` | `duplicate_use` | `none` */
  matchResult: text("match_result"),
  matchNote: text("match_note"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

/** Signal de vie du téléphone Android administrateur (une ligne par appareil). */
export const smsDevices = pgTable("sms_devices", {
  deviceId: text("device_id").primaryKey(),
  label: text("label"),
  appVersion: text("app_version"),
  batteryLevel: integer("battery_level"),
  /** Nombre de SMS encore en file d'attente locale sur le téléphone. */
  pendingCount: integer("pending_count").notNull().default(0),
  lastSeenAt: timestamp("last_seen_at", { mode: "date" }).notNull().defaultNow(),
  lastSmsAt: timestamp("last_sms_at", { mode: "date" }),
  smsCount: integer("sms_count").notNull().default(0),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

/* ------------------------------------------------------------------------- */
/* Dépôt USDT (TRON / TRC20) — vérification on-chain du TXID                  */
/* ------------------------------------------------------------------------- */

/** Token pris en charge par le module de dépôt crypto. */
export type CryptoDepositToken = "USDT";

/** Réseau pris en charge par le module de dépôt crypto. */
export type CryptoDepositNetwork = "TRON";

/**
 * Statuts d'un dépôt USDT :
 * - `awaiting_transfer` : créé, le joueur doit encore envoyer les USDT ;
 * - `verifying`         : TXID soumis, vérification on-chain en cours ;
 * - `detected`          : transfert valide détecté, confirmations insuffisantes ;
 * - `credited`          : confirmé on-chain, solde crédité (fin de vie) ;
 * - `invalid`           : dernière vérification rejetée (motif dans `fail_code`) ;
 * - `already_used`      : TXID déjà rattaché à un autre dépôt ;
 * - `expired`           : fenêtre de validité dépassée ;
 * - `failed`            : nombre maximal de vérifications atteintes.
 */
export type CryptoDepositStatus =
  | "awaiting_transfer"
  | "verifying"
  | "detected"
  | "credited"
  | "invalid"
  | "already_used"
  | "expired"
  | "failed";

/** Demande de dépôt USDT : montant attendu **en micro-USDT entiers** (1 USDT = 1e6). */
export const cryptoDeposits = pgTable("crypto_deposits", {
  id: serial("id").primaryKey(),
  /** Référence publique opaque (`CRY-XXXXXXXXXX`) utilisée pour le suivi. */
  ref: text("ref").notNull().unique(),
  userId: integer("user_id").notNull().references(() => appUser.id),
  network: text("network").notNull().default("TRON").$type<CryptoDepositNetwork>(),
  token: text("token").notNull().default("USDT").$type<CryptoDepositToken>(),
  /** Contrat TRC20 attendu (adresse Base58, figée à la création). */
  contractAddress: text("contract_address").notNull(),
  /** Adresse de réception affichée au joueur (figée à la création). */
  receivingAddress: text("receiving_address").notNull(),
  /** Montant attendu par le joueur, en micro-USDT (exact, sans flottant). */
  expectedAmountMicro: bigint("expected_amount_micro", { mode: "number" }).notNull(),
  /** Montant attendu en USDT (décimal, pour l'affichage). */
  expectedAmountUsdt: doublePrecision("expected_amount_usdt").notNull(),
  /** Taux EUR/USDT figé à la création : seul ce taux sert au crédit. */
  rateEurPerUsdt: doublePrecision("rate_eur_per_usdt").notNull(),
  /** Contre-valeur EUR attendue (pivot 6 décimales), figée à la création. */
  amountEur: doublePrecision("amount_eur").notNull(),
  /** Montant réellement reçu on-chain (micro-USDT), rempli après vérification. */
  receivedAmountMicro: bigint("received_amount_micro", { mode: "number" }),
  /** Montant EUR réellement crédité, rempli uniquement au crédit. */
  creditedAmountEur: doublePrecision("credited_amount_eur"),
  status: text("status").notNull().default("awaiting_transfer").$type<CryptoDepositStatus>(),
  /** TXID soumis par le joueur (normalisé en hex minuscules, 64 caractères). */
  txHash: text("tx_hash"),
  /** Expéditeur on-chain du transfert vérifié. */
  fromAddress: text("from_address"),
  blockNumber: integer("block_number"),
  confirmations: integer("confirmations"),
  attempts: integer("attempts").notNull().default(0),
  /** Code du dernier rejet : `TX_NOT_FOUND`, `WRONG_TOKEN`, `AMOUNT_MISMATCH`… */
  failCode: text("fail_code"),
  failReason: text("fail_reason"),
  /** Dépôt effectif inséré dans `deposits` au moment du crédit. */
  depositId: integer("deposit_id"),
  idempotencyKey: text("idempotency_key"),
  expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
  verifiedAt: timestamp("verified_at", { mode: "date" }),
  creditedAt: timestamp("credited_at", { mode: "date" }),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { mode: "date" }).notNull().defaultNow(),
});

/**
 * Journal append-only des transferts TRC20 observés sur l'adresse de réception :
 * chaque TXID vu sur la chaîne est conservé une seule fois (index unique), même
 * s'il ne correspond à aucune demande — c'est la trace exploitable en litige.
 */
export const cryptoBlockchainEvents = pgTable("crypto_blockchain_events", {
  id: serial("id").primaryKey(),
  txHash: text("tx_hash").notNull().unique(),
  network: text("network").notNull().default("TRON"),
  blockNumber: integer("block_number"),
  blockTimestamp: timestamp("block_timestamp", { mode: "date" }),
  fromAddress: text("from_address"),
  toAddress: text("to_address"),
  contractAddress: text("contract_address"),
  amountMicro: bigint("amount_micro", { mode: "number" }),
  tokenSymbol: text("token_symbol").notNull().default("USDT"),
  confirmed: integer("confirmed").notNull().default(0),
  raw: jsonb("raw"),
  /** Demande crypto rattachée à ce transfert, si elle a été identifiée. */
  cryptoDepositId: integer("crypto_deposit_id"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { mode: "date" }).notNull().defaultNow(),
});

/**
 * Écritures comptables immuables du module crypto : une ligne par crédit,
 * jamais modifiée ni supprimée. `crypto_deposit_id` est unique : un dépôt ne
 * peut produire qu'une seule écriture, donc qu'un seul crédit de solde.
 */
export const cryptoLedgerEntries = pgTable("crypto_ledger_entries", {
  id: serial("id").primaryKey(),
  cryptoDepositId: integer("crypto_deposit_id").notNull().unique(),
  userId: integer("user_id").notNull(),
  /** Ligne `deposits` correspondante (`provider = 'crypto'`). */
  depositId: integer("deposit_id"),
  txHash: text("tx_hash").notNull(),
  /** Montant reçu on-chain, en micro-USDT (source de vérité du crédit). */
  amountMicro: bigint("amount_micro", { mode: "number" }).notNull(),
  rateEurPerUsdt: doublePrecision("rate_eur_per_usdt").notNull(),
  /** Montant crédité sur le solde (pivot EUR). */
  amountEur: doublePrecision("amount_eur").notNull(),
  /** Bonus de dépôt accordé dans la même transaction (0 si aucun). */
  bonusEur: doublePrecision("bonus_eur").notNull().default(0),
  /** Solde du joueur après crédit (et bonus), sous verrou. */
  balanceAfter: doublePrecision("balance_after"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

/**
 * Historique immuable des transitions d'un dépôt crypto : une ligne append-only
 * par événement (création, soumission, détection, rejet, crédit, expiration).
 */
export const cryptoDepositEvents = pgTable("crypto_deposit_events", {
  id: serial("id").primaryKey(),
  cryptoDepositId: integer("crypto_deposit_id").notNull(),
  userId: integer("user_id").notNull(),
  eventType: text("event_type").notNull(),
  fromStatus: text("from_status"),
  toStatus: text("to_status"),
  details: jsonb("details"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

/**
 * Journal d'audit de l'administration : une ligne par action sensible.
 * Aucune donnée bancaire, uniquement de quoi savoir qui a fait quoi et quand.
 */
export const adminAuditLog = pgTable("admin_audit_log", {
  id: serial("id").primaryKey(),
  /** Auteur de l'action. */
  actorId: integer("actor_id").notNull(),
  actorLabel: text("actor_label").notNull().default(""),
  /** Code technique : `setBalance`, `suspendUser`, `approveDeposit`, … */
  action: text("action").notNull(),
  /** `user` | `match` | `question` | `deposit` | `withdrawal` | `sms` | `setting` | `database` | `admin` */
  targetType: text("target_type").notNull().default(""),
  targetId: text("target_id").notNull().default(""),
  /** Phrase lisible affichée dans le journal. */
  summary: text("summary").notNull().default(""),
  /** Détails bruts (avant/après, montants) pour l'enquête. */
  details: jsonb("details"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

export type AdminAuditRow = typeof adminAuditLog.$inferSelect;

export type SmsPaymentRow = typeof smsPayments.$inferSelect;
export type SmsInboxRow = typeof smsInbox.$inferSelect;
export type SmsDeviceRow = typeof smsDevices.$inferSelect;
export type CryptoDepositRow = typeof cryptoDeposits.$inferSelect;
export type CryptoBlockchainEventRow = typeof cryptoBlockchainEvents.$inferSelect;
export type CryptoLedgerEntryRow = typeof cryptoLedgerEntries.$inferSelect;
export type CryptoDepositEventRow = typeof cryptoDepositEvents.$inferSelect;
