// Module PURE — client-safe. Types, valeurs par défaut, catalogue et cache
// sync (getAdminSettingSync). Aucun import DB : l'accès DB (pg) est isolé dans
// @/lib/admin-settings-server (server-only), consommé par les routes API.

/**
 * Système central de réglages d'administration (sans redéploiement).
 *
 * Tous les paramètres fonctionnels consommés par les libs (cotes, bonus, paiements,
 * devises, branding…) sont stockés dans la table `admin_settings` sous une clé
 * JSONB. Chaque lib lit sa valeur via `getAdminSetting` ; l'admin édite via l'API
 * `/api/admin/settings` (onglet « Réglages » du backoffice).
 *
 * L'architecture repose sur :
 *  - un `SettingsCatalog` : liste des clés avec leur type + validateur
 *  - `getAdminSetting<T>(key)` : lecture tolérante (retourne le default si absent/invalide)
 *  - `saveAdminSetting<T>(key, value)` : écriture atomique (upsert)
 *  - `getAllAdminSettings()` : snapshot complet pour l'admin
 */

export type AdminSettingKey =
  | "combo_boost"
  | "market_margins"
  | "cashout"
  | "welcome_bonus"
  | "payments"
  | "currency_presets"
  | "currency_rates"
  | "markets_catalog"
  | "virtual_simulator"
  | "branding"
  | "notifications"
  | "security"
  | "players"
  | "sms_payment"
  | "crypto_payment"
  | "maintenance"
  | "player_texts";

/* ------------------------------------------------------------------ */
/* Typedefs et valeurs par défaut                                   */
/* ------------------------------------------------------------------ */

export interface ComboBoostTier {
  legs: number;
  pct: number;
}

export interface ComboBoostSettings {
  enabled: boolean;
  minEligibleOdds: number;
  tiers: ComboBoostTier[];
}

export const DEFAULT_COMBO_BOOST: ComboBoostSettings = {
  enabled: true,
  minEligibleOdds: 1.35,
  tiers: [
    { legs: 3, pct: 3 },
    { legs: 4, pct: 5 },
    { legs: 5, pct: 8 },
    { legs: 6, pct: 12 },
    { legs: 7, pct: 16 },
    { legs: 8, pct: 20 },
  ],
};

/** Mode maintenance + annonce : pilotage « boutique ouverte / fermée » sans déploiement. */
export interface MaintenanceSettings {
  /** Coupe-circuit général : affiche le bandeau et bloque les zones cochées. */
  enabled: boolean;
  /** Message affiché aux joueurs (vide = message par défaut). */
  message: string;
  blockBets: boolean;
  blockDeposits: boolean;
  blockWithdrawals: boolean;
  blockSignups: boolean;
  /** Fin prévue (ISO) affichée aux joueurs — purement informatif. */
  endsAt: string | null;
  /** Annonce libre, indépendante de la maintenance (promo, incident réseau…). */
  announceEnabled: boolean;
  announceMessage: string;
  /** `info` = bleu, `warning` = orange, `critical` = rouge. */
  announceTone: "info" | "warning" | "critical";
  /** Fin d'affichage de l'annonce (ISO) — passée, elle disparaît seule. */
  announceUntil: string | null;
}

export const DEFAULT_MAINTENANCE: MaintenanceSettings = {
  enabled: false,
  message: "",
  blockBets: true,
  blockDeposits: true,
  blockWithdrawals: true,
  blockSignups: false,
  endsAt: null,
  announceEnabled: false,
  announceMessage: "",
  announceTone: "info",
  announceUntil: null,
};


/** Textes affichés aux joueurs, modifiables par l'administrateur (sans déploiement). */
export interface PlayerTextsSettings {
  /** Contact affiché dans la messagerie / l'aide (ex. « WhatsApp +229 01 97 00 00 00, 7h–23h »). */
  supportContact: string;
  /** Message en haut de la page Dépôt (consignes, numéro à créditer…). */
  depositHelp: string;
  /** Message en haut de la page Retrait (délai, conditions…). */
  withdrawalHelp: string;
  /** Petit texte ajouté au partage d'un ticket de pari. */
  shareFooter: string;
}

export const DEFAULT_PLAYER_TEXTS: PlayerTextsSettings = {
  supportContact: "",
  depositHelp: "",
  withdrawalHelp: "",
  shareFooter: "",
};
export interface MarketMarginSettings {
  default: number;
  markets: Record<string, number>;
}

export const DEFAULT_MARKET_MARGINS: MarketMarginSettings = {
  default: 0.075,
  markets: {
    result: 0.15,
    dnb: 0.15,
    double_chance: 0.15,
    handicap_euro: 0.15,
    btts: 0.078,
    odd_even: 0.078,
    total_ou: 0.15,
    ht_total_ou: 0.15,
    ht_result: 0.15,
    home_total: 0.15,
    away_total: 0.15,
    first_team_to_score: 0.085,
    highest_scoring_half: 0.086,
    goal_range: 0.088,
    result_total: 0.092,
    result_btts: 0.098,
    result_total_lines: 0.094,
    total_three_way: 0.15,
    team_total_exact: 0.1,
    btts_total_lines: 0.098,
    team_goal_band: 0.1,
    score_group: 0.11,
    draw_with_goals: 0.1,
    ht_total_at_least: 0.09,
    h2_total_at_least: 0.09,
    ht_home_total: 0.098,
    ht_away_total: 0.098,
    ht_team_odd_even: 0.098,
    ht_both_teams_over: 0.098,
    ht_score_group: 0.098,
    h2_home_total: 0.098,
    h2_away_total: 0.098,
    h2_team_odd_even: 0.098,
    h2_both_teams_over: 0.098,
    h2_score_group: 0.098,
    home_first_goal_interval: 0.1,
    away_first_goal_interval: 0.1,
    home_last_goal_interval: 0.1,
    away_last_goal_interval: 0.1,
    nth_goal_interval: 0.1,
    goals_by_interval_exact: 0.1,
    result_total_exact: 0.098,
    btts_total_exact: 0.098,
    handicap_total: 0.098,
    ht_team_exact_goals: 0.098,
    ht_clean_sheet: 0.098,
    ht_btts_total: 0.098,
    ht_team_win_to_nil: 0.098,
    h2_team_exact_goals: 0.098,
    h2_clean_sheet: 0.098,
    h2_btts_total: 0.098,
    h2_team_win_to_nil: 0.098,
    goals_in_both_halves: 0.098,
    same_result_halves: 0.098,
    same_total_halves: 0.098,
    btts_both_halves: 0.098,
    team_wins_both_halves: 0.098,
    team_wins_a_half: 0.098,
    halves_total_combo: 0.098,
    odd_even_total_combo: 0.098,
    total_at_least: 0.098,
    btts_and_win: 0.098,
    team_scores_at_least: 0.098,
    dc_total: 0.098,
    result_odd_even: 0.098,
    team_total_odd_even: 0.098,
    both_teams_over_line: 0.098,
    ht_result_total: 0.098,
    h2_result_total: 0.098,
    ht_dc_total: 0.098,
    h2_dc_total: 0.098,
    goal_diff: 0.1,
    win_margin: 0.096,
    team_over_line: 0.096,
    team_scores_both_halves: 0.1,
    first_goal_interval: 0.1,
    last_goal_interval: 0.1,
    goal_in_interval: 0.1,
    team_goal_in_interval: 0.1,
    nth_goal_team: 0.1,
    score_after_goals: 0.1,
    ht_double_chance: 0.096,
    ht_btts: 0.096,
    ht_exact_goals: 0.096,
    ht_odd_even: 0.096,
    ht_handicap: 0.096,
    ht_team_total: 0.096,
    ht_score_exact: 0.096,
    h2_double_chance: 0.096,
    h2_btts: 0.096,
    h2_exact_goals: 0.096,
    h2_odd_even: 0.096,
    h2_handicap: 0.096,
    h2_team_total: 0.096,
    h2_score_exact: 0.096,
    winning_margin: 0.125,
    home_to_nil: 0.13,
    away_to_nil: 0.13,
    home_clean_sheet: 0.13,
    away_clean_sheet: 0.13,
    total_exact: 0.14,
    ht_ft: 0.145,
    score_exact: 0.19,
  },
};

export interface CashoutSettings {
  enabled: boolean;
  baseFactor: number;
  maxCapPct: number;
  minMinute: number;
  maxMinute: number;
  disabledMarkets: string[];
  disabledMatchIds: number[];
}

export const DEFAULT_CASHOUT: CashoutSettings = {
  enabled: false,
  baseFactor: 0.9,
  maxCapPct: 0.94,
  minMinute: 0,
  maxMinute: 90,
  disabledMarkets: [],
  disabledMatchIds: [],
};

/**
 * Bonus de dépôt : trois paliers seulement (1er dépôt 50 %, 2e 75 %, 3e 100 %),
 * puis plus aucun bonus. Le montant est crédité sur le solde et reste verrouillé
 * jusqu'à ce que le joueur ait misé `wagerMultiplier × bonus` à cote suffisante.
 */
export interface WelcomeBonusSettings {
  enabled: boolean;
  /** Plafond du bonus par dépôt en euros (0 = aucun plafond). 152,449 € ≈ 100 000 FCFA. */
  maxBonus: number;
  wagerMultiplier: number;
  minOddsSingle: number;
  minOddsCombo: number;
  /** Anciens champs conservés pour relire les réglages déjà enregistrés. */
  amount?: number;
  validityDays?: number;
}

/** Paliers de bonus par dépôt, dans l'ordre : 1er, 2e, 3e dépôt. */
export const DEPOSIT_BONUS_PERCENTS = [50, 75, 100] as const;

export const DEFAULT_WELCOME_BONUS: WelcomeBonusSettings = {
  enabled: true,
  /** 152,449 € = 100 000 FCFA (pivot 655,957). */
  maxBonus: 152.449,
  wagerMultiplier: 4,
  minOddsSingle: 1.3,
  minOddsCombo: 1.4,
};

export type PaymentMethodId =
  | "stripe"
  | "paypal"
  | "mobile_money"
  | "sepa"
  | "gift_card";

export interface MobileMoneyAccount {
  country: string;
  label: string;
  number: string;
}

export interface PaymentFeeConfig {
  percent: number;
  fixed: number;
}

export interface PaymentSettings {
  enabledMethods: PaymentMethodId[];
  mobileMoneyAccounts: MobileMoneyAccount[];
  fees: Record<PaymentMethodId, PaymentFeeConfig>;
  minMax: Record<PaymentMethodId, { min: number; max: number }>;
}

export const DEFAULT_PAYMENTS: PaymentSettings = {
  enabledMethods: ["mobile_money", "sepa", "gift_card"],
  mobileMoneyAccounts: [
    { country: "BJ", label: "MoMo Bénin", number: "" },
  ],
  fees: {
    stripe: { percent: 0, fixed: 0 },
    paypal: { percent: 0, fixed: 0 },
    mobile_money: { percent: 0, fixed: 0 },
    sepa: { percent: 0, fixed: 0 },
    gift_card: { percent: 0, fixed: 0 },
  },
  minMax: {
    stripe: { min: 0, max: 0 },
    paypal: { min: 0, max: 0 },
    mobile_money: { min: 0, max: 0 },
    sepa: { min: 0, max: 0 },
    gift_card: { min: 0, max: 0 },
  },
};

/* ------------------------------------------------------------------ */
/* Paiement par SMS (Bénin)                                           */
/* ------------------------------------------------------------------ */

export type SmsPaymentOperator = "mtn" | "moov" | "celtiis";

export interface SmsPaymentAccount {
  operator: SmsPaymentOperator;
  label: string;
  /** Numéro Mobile Money qui reçoit l'argent (format international, +229…). */
  number: string;
  /** Code USSD à composer pour payer. */
  ussd: string;
  /** Expéditeurs SMS autorisés pour cet opérateur (ex. « Moov Money »). */
  senders: string[];
}

export interface SmsPaymentSettings {
  /** Active l'affichage du moyen de paiement côté joueur. */
  enabled: boolean;
  /** Fenêtre d'acceptation d'un SMS après création du paiement (30 min). */
  windowMinutes: number;
  /** Paiements simultanés maximum par joueur. */
  maxOpenPerUser: number;
  /** Soumissions d'ID maximum par joueur et par heure. */
  maxSubmitsPerHour: number;
  /** Expéditeurs supplémentaires autorisés, tous opérateurs confondus. */
  senderWhitelist: string[];
  accounts: SmsPaymentAccount[];
}

export const DEFAULT_SMS_PAYMENT: SmsPaymentSettings = {
  enabled: false,
  // 30 jours : un SMS de confirmation peut arriver longtemps après la demande,
  // et l'opérateur n'annonce sa référence que dans ce SMS.
  windowMinutes: 30 * 24 * 60,
  maxOpenPerUser: 3,
  maxSubmitsPerHour: 6,
  senderWhitelist: [],
  accounts: [
    {
      operator: "mtn",
      label: "MTN Mobile Money",
      number: "",
      ussd: "*880#",
      senders: ["MTN MoMo", "MoMo", "MTN"],
    },
    {
      operator: "moov",
      label: "Moov Money",
      number: "",
      ussd: "*855#",
      senders: ["Moov Money", "MoovMoney", "Moov"],
    },
    {
      operator: "celtiis",
      label: "Celtiis Cash",
      number: "",
      ussd: "*889#",
      senders: ["Celtiis Cash", "Celtiis"],
    },
  ],
};

/** Comptes réellement utilisables : ceux dont le numéro est renseigné. */
export function activeSmsPaymentAccounts(
  settings: SmsPaymentSettings
): SmsPaymentAccount[] {
  return settings.accounts.filter((a) => (a.number ?? "").replace(/\s+/g, "").length >= 8);
}

/* ------------------------------------------------------------------ */
/* Dépôt USDT (TRON / TRC20)                                          */
/* ------------------------------------------------------------------ */

/**
 * Réglages du canal de dépôt USDT/TRC20. L'adresse de réception vit dans
 * l'environnement (`CRYPTO_TRON_RECEIVING_ADDRESS`) et non en base : la faire
 * pivoter impose un redéploiement explicite et ne peut pas être déclenchée
 * par une simple écriture admin en pleine fenêtre de dépôt.
 */
export interface CryptoPaymentSettings {
  /** Active l'affichage du moyen de paiement côté joueur. */
  enabled: boolean;
  /** Fenêtre d'acceptation d'un transfert après création de la demande (minutes). */
  windowMinutes: number;
  /** Demandes simultanées maximum par joueur. */
  maxOpenPerUser: number;
  /** Soumissions de TXID maximum par joueur et par heure. */
  maxSubmitsPerHour: number;
  /** Nombre maximal de vérifications par demande avant échec définitif. */
  maxAttemptsPerDeposit: number;
  /** Montant minimal d'un dépôt, en USDT. */
  minUsdt: number;
  /** Montant maximal d'un dépôt, en USDT. */
  maxUsdt: number;
  /** Taux de conversion figé à la création de chaque demande (1 USDT = x EUR). */
  usdtEurRate: number;
  /** Confirmations TRON exigées avant crédit (19 blocs ≈ 57 s, plafond SR). */
  requiredConfirmations: number;
}

export const DEFAULT_CRYPTO_PAYMENT: CryptoPaymentSettings = {
  enabled: false,
  // 24 h : largement de quoi envoyer le transfert et soumettre le TXID,
  // sans laisser des demandes ouvertes indéfiniment.
  windowMinutes: 24 * 60,
  maxOpenPerUser: 3,
  maxSubmitsPerHour: 6,
  maxAttemptsPerDeposit: 5,
  minUsdt: 5,
  maxUsdt: 2000,
  // Valeur de repli (≈ parité EUR/USD) : à aligner sur le cours réel par l'admin.
  usdtEurRate: 0.92,
  requiredConfirmations: 19,
};

/** Liste blanche effective des expéditeurs SMS (comptes + extras admin). */
export function smsSenderWhitelist(settings: SmsPaymentSettings): string[] {
  const all = [
    ...settings.senderWhitelist,
    ...settings.accounts.flatMap((a) => a.senders ?? []),
  ];
  return Array.from(new Set(all.map((s) => s.trim()).filter(Boolean)));
}

export interface CurrencyPreset {
  stakePresets: number[];
  depositPresets: number[];
  withdrawalPresets: number[];
  defaultStake: number;
  defaultDeposit: number;
  defaultWithdrawal: number;
  minDeposit: number;
  maxDeposit: number;
  minWithdrawal: number;
  maxWithdrawal: number;
  minStake: number;
  maxStake: number;
}

export interface CurrencyPresetsSettings {
  presets: Record<string, CurrencyPreset>;
}

export interface CurrencyRatesSettings {
  rates: Record<string, number>;
}

export const DEFAULT_CURRENCY_RATES: CurrencyRatesSettings = {
  rates: {
    EUR: 1,
    XOF: 655.957,
    XAF: 655.957,
    USD: 1.08,
    CAD: 1.47,
    GBP: 0.86,
    CHF: 0.94,
    MAD: 10.8,
    DZD: 134,
    TND: 3.1,
    CDF: 2800,
    GNF: 9700,
    NGN: 1500,
    GHS: 6,
    KES: 128,
    RWF: 1300,
    MGA: 4600,
    ZAR: 18.5,
    EGP: 48,
  },
};

export interface MarketsCatalogSettings {
  activeMarkets: string[];
  activeLeagues: string[];
  /** Version du catalogue au moment de l'enregistrement (migration des nouveaux marchés). */
  version?: number;
}

/**
 * Marchés définitivement retirés de l'offre : ils ne sont plus générés ni
 * proposés à l'activation, mais leur définition reste disponible pour régler
 * les paris déjà pris.
 */
export const RETIRED_MARKETS: readonly string[] = [
  "dnb",
  "handicap_euro",
  "winning_margin",
];

/** Version courante du catalogue : à incrémenter à chaque nouveau marché livré. */
export const MARKETS_CATALOG_VERSION = 18;

/**
 * Marchés activés par défaut à partir d'une version du catalogue : ils sont ajoutés
 * automatiquement aux réglages enregistrés avant leur livraison, sans réactiver un
 * marché que l'admin a volontairement décoché après coup (la version est alors à jour).
 */
const MARKET_ACTIVATIONS: ReadonlyArray<{ version: number; markets: readonly string[] }> = [
  { version: 2, markets: ["handicap_asian"] },
  // Familles servies uniquement quand le book les cote (2ème mi-temps, corners).
  {
    version: 3,
    markets: [
      "h2_result",
      "h2_total_ou",
      "corners_total_ou",
      "corners_handicap",
      "cards_total_ou",
      "shots_on_target_total_ou",
    ],
  },
  // Fautes, tirs et handicap de la 2ème mi-temps (book uniquement).
  { version: 4, markets: ["fouls_total_ou", "shots_total_ou", "h2_handicap"] },
  // Handicaps des familles statistiques + hors-jeu (book uniquement).
  {
    version: 5,
    markets: [
      "cards_handicap",
      "shots_on_target_handicap",
      "fouls_handicap",
      "offsides_total_ou",
      "offsides_handicap",
    ],
  },
  // Handicap des tirs vers le but (book uniquement).
  { version: 6, markets: ["shots_total_handicap"] },
  // Combiné double chance + les deux équipes vont marquer (book uniquement).
  { version: 7, markets: ["dc_btts"] },
  // Résultat + Total multi-lignes (1.5 → 5.5), comme le book.
  { version: 8, markets: ["result_total_lines"] },
  // Seuils de buts par période.
  { version: 18, markets: ["ht_total_at_least", "h2_total_at_least"] },
  // Totaux par équipe, parités, les 2 marquent et groupes de scores par période.
  { version: 17, markets: ["ht_home_total", "ht_away_total", "ht_team_odd_even", "ht_both_teams_over", "ht_score_group", "h2_home_total", "h2_away_total", "h2_team_odd_even", "h2_both_teams_over", "h2_score_group"] },
  // Temps des buts par équipe (1er / dernier but, n-ième but, buts exacts par tranche).
  { version: 16, markets: ["home_first_goal_interval", "away_first_goal_interval", "home_last_goal_interval", "away_last_goal_interval", "nth_goal_interval", "goals_by_interval_exact"] },
  // Total exact combiné, buts par équipe et cage inviolée par période.
  { version: 15, markets: ["result_total_exact", "btts_total_exact", "handicap_total", "ht_team_exact_goals", "ht_clean_sheet", "ht_btts_total", "ht_team_win_to_nil", "h2_team_exact_goals", "h2_clean_sheet", "h2_btts_total", "h2_team_win_to_nil"] },
  // Mi-temps comparées, parités combinées, seuils de buts, vainqueur + les 2 marquent.
  { version: 14, markets: ["goals_in_both_halves", "same_result_halves", "same_total_halves", "btts_both_halves", "team_wins_both_halves", "team_wins_a_half", "halves_total_combo", "odd_even_total_combo", "total_at_least", "btts_and_win", "team_scores_at_least"] },
  // Combinés résultatif × total × parité, lignes par équipe, résultat+total par période.
  { version: 13, markets: ["dc_total", "result_odd_even", "team_total_odd_even", "both_teams_over_line", "ht_result_total", "h2_result_total", "ht_dc_total", "h2_dc_total"] },
  // Écart de buts, marge de victoire, ligne par équipe, marque dans les 2 mi-temps.
  { version: 12, markets: ["goal_diff", "win_margin", "team_over_line", "team_scores_both_halves"] },
  // Temps des buts : tranche du 1er / dernier but, but par tranche, n-ième but, score après N buts.
  { version: 11, markets: ["first_goal_interval", "last_goal_interval", "goal_in_interval", "team_goal_in_interval", "nth_goal_team", "score_after_goals"] },
  // Sept familles de période (1ère et 2ème mi-temps) : double chance, les 2 marquent, buts
  // exacts, pair/impair, handicap, total par équipe, score exact.
  { version: 10, markets: ["ht_double_chance", "ht_btts", "ht_exact_goals", "ht_odd_even", "ht_handicap", "ht_team_total", "ht_score_exact", "h2_double_chance", "h2_btts", "h2_exact_goals", "h2_odd_even", "h2_handicap", "h2_team_total", "h2_score_exact"] },
  // Familles dérivées du score (Total 3 issues, buts exacts par équipe, bandes, groupes de scores).
  {
    version: 9,
    markets: [
      "total_three_way",
      "team_total_exact",
      "btts_total_lines",
      "team_goal_band",
      "score_group",
      "draw_with_goals",
    ],
  },
];

/** Applique les activations de version sur des réglages lus en base (ou leurs defaults). */
export function normalizeMarketsCatalog(raw: unknown): MarketsCatalogSettings {
  const stored = (raw ?? {}) as Partial<MarketsCatalogSettings>;
  const active = new Set<string>(
    Array.isArray(stored.activeMarkets)
      ? stored.activeMarkets.filter((key): key is string => typeof key === "string")
      : DEFAULT_MARKETS_CATALOG.activeMarkets,
  );
  const version = typeof stored.version === "number" ? stored.version : 0;
  for (const entry of MARKET_ACTIVATIONS) {
    if (version >= entry.version) continue;
    for (const key of entry.markets) active.add(key);
  }
  for (const key of RETIRED_MARKETS) active.delete(key);
  return {
    activeMarkets: [...active],
    activeLeagues: Array.isArray(stored.activeLeagues)
      ? stored.activeLeagues.filter((key): key is string => typeof key === "string")
      : DEFAULT_MARKETS_CATALOG.activeLeagues,
    version: Math.max(version, MARKETS_CATALOG_VERSION),
  };
}

export const DEFAULT_MARKETS_CATALOG: MarketsCatalogSettings = {
  activeMarkets: [
    "result", "double_chance", "btts",
    "odd_even", "total_ou", "ht_total_ou", "ht_result",
    "home_total", "away_total", "first_team_to_score",
    "highest_scoring_half", "goal_range", "result_total",
    "result_btts", "dc_btts", "result_total_lines", "total_three_way",
    "team_total_exact", "btts_total_lines", "team_goal_band", "score_group",
    "draw_with_goals", "home_to_nil", "away_to_nil",
    "ht_total_at_least",
    "h2_total_at_least",
    "ht_home_total",
    "ht_away_total",
    "ht_team_odd_even",
    "ht_both_teams_over",
    "ht_score_group",
    "h2_home_total",
    "h2_away_total",
    "h2_team_odd_even",
    "h2_both_teams_over",
    "h2_score_group",
    "home_first_goal_interval",
    "away_first_goal_interval",
    "home_last_goal_interval",
    "away_last_goal_interval",
    "nth_goal_interval",
    "goals_by_interval_exact",
    "result_total_exact",
    "btts_total_exact",
    "handicap_total",
    "ht_team_exact_goals",
    "ht_clean_sheet",
    "ht_btts_total",
    "ht_team_win_to_nil",
    "h2_team_exact_goals",
    "h2_clean_sheet",
    "h2_btts_total",
    "h2_team_win_to_nil",
    "goals_in_both_halves",
    "same_result_halves",
    "same_total_halves",
    "btts_both_halves",
    "team_wins_both_halves",
    "team_wins_a_half",
    "halves_total_combo",
    "odd_even_total_combo",
    "total_at_least",
    "btts_and_win",
    "team_scores_at_least",
    "dc_total",
    "result_odd_even",
    "team_total_odd_even",
    "both_teams_over_line",
    "ht_result_total",
    "h2_result_total",
    "ht_dc_total",
    "h2_dc_total",
    "goal_diff",
    "win_margin",
    "team_over_line",
    "team_scores_both_halves",
    "first_goal_interval",
    "last_goal_interval",
    "goal_in_interval",
    "team_goal_in_interval",
    "nth_goal_team",
    "score_after_goals",
    "ht_double_chance",
    "ht_btts",
    "ht_exact_goals",
    "ht_odd_even",
    "ht_handicap",
    "ht_team_total",
    "ht_score_exact",
    "h2_double_chance",
    "h2_btts",
    "h2_exact_goals",
    "h2_odd_even",
    "h2_handicap",
    "h2_team_total",
    "h2_score_exact",
    "home_clean_sheet", "away_clean_sheet", "total_exact", "ht_ft", "score_exact",
    "handicap_asian",
    "h2_result",
    "h2_total_ou",
    "corners_total_ou",
    "corners_handicap",
    "cards_total_ou",
    "shots_on_target_total_ou",
    "fouls_total_ou",
    "shots_total_ou",
    "h2_handicap",
    "cards_handicap",
    "shots_on_target_handicap",
    "fouls_handicap",
    "offsides_total_ou",
    "offsides_handicap",
    "shots_total_handicap",
  ],
  activeLeagues: [],
  version: MARKETS_CATALOG_VERSION,
};

export interface VirtualSimulatorSettings {
  enabled: boolean;
  maxLive: number;
  kickoffGapMs: number;
}

export const DEFAULT_VIRTUAL_SIMULATOR: VirtualSimulatorSettings = {
  enabled: true,
  // Les nouveaux matchs durent 5 min ; 50 départs réguliers par journée UTC.
  maxLive: 1,
  kickoffGapMs: 1_728_000,
};

export interface BrandingSettings {
  siteName: string;
  shortName: string;
  tagline: string;
  heroTitle: string;
  heroSubtitle: string;
  primaryColor: string;
  banners: Array<{ title: string; subtitle: string; image: string; href: string }>;
}

export const DEFAULT_BRANDING: BrandingSettings = {
  siteName: "Pulse Bet",
  shortName: "Pulse Bet",
  tagline: "Paris sportifs & Prédictions Live",
  heroTitle: "",
  heroSubtitle: "",
  primaryColor: "#e10600",
  banners: [],
};

export interface NotificationSettings {
  enabled: boolean;
  categories: string[];
  pushSubjectPrefix: string;
  emailFooter: string;
}

export const DEFAULT_NOTIFICATIONS: NotificationSettings = {
  enabled: true,
  categories: ["bet_won", "bet_lost", "match_live", "payment", "security"],
  pushSubjectPrefix: "Pulse Bet",
  emailFooter: "",
};

export interface SecuritySettings {
  minPasswordLength: number;
  requireMixedCase: boolean;
  requireDigit: boolean;
  maxPasswordLength: number;
  transferCodesEnabled: boolean;
  transferCodeMinAmount: number;
  transferCodeMaxAmount: number;
  transferCodeTtlMinutes: number;
  maxLoginAttempts: number;
  sessionTimeoutHours: number;
  require2FA: boolean;
}

export const DEFAULT_SECURITY: SecuritySettings = {
  minPasswordLength: 8,
  requireMixedCase: false,
  requireDigit: true,
  maxPasswordLength: 128,
  transferCodesEnabled: true,
  transferCodeMinAmount: 0,
  transferCodeMaxAmount: 0,
  transferCodeTtlMinutes: 30,
  maxLoginAttempts: 5,
  sessionTimeoutHours: 72,
  require2FA: false,
};

export interface PlayerManagementSettings {
  defaultManualStakeLimit: number;
  vipThresholdNetProfit: number;
}

export const DEFAULT_PLAYERS: PlayerManagementSettings = {
  defaultManualStakeLimit: 0,
  vipThresholdNetProfit: 1000,
};

/* ------------------------------------------------------------------ */
/* Catalogue des clés avec validateurs                              */
/* ------------------------------------------------------------------ */

export const ADMIN_SETTINGS_CATALOG: Record<
  AdminSettingKey,
  { label: string; description: string; default: Record<string, unknown>; validate: (v: unknown) => boolean }
> = {
  combo_boost: {
    label: "Bonus Combiné",
    description: "Paliers de gain des combinés et cote min éligible",
    default: DEFAULT_COMBO_BOOST as unknown as Record<string, unknown>,
    validate: (v) => {
      if (!v || typeof v !== "object") return false;
      const t = (v as ComboBoostSettings).tiers;
      return Array.isArray(t) && t.every((x) => typeof x.legs === "number" && typeof x.pct === "number");
    },
  },
  market_margins: {
    label: "Marges bookmaker",
    description: "Marge par type de marché et par défaut",
    default: DEFAULT_MARKET_MARGINS as unknown as Record<string, unknown>,
    validate: (v) => !!v && typeof v === "object" && typeof (v as MarketMarginSettings).default === "number",
  },
  cashout: {
    label: "Cash Out",
    description: "Activation, marge, plafond et matchs exclus",
    default: DEFAULT_CASHOUT as unknown as Record<string, unknown>,
    validate: (v) => !!v && typeof v === "object",
  },
  welcome_bonus: {
    label: "Bonus de bienvenue",
    description: "Montant, wager et conditions de déblocage",
    default: DEFAULT_WELCOME_BONUS as unknown as Record<string, unknown>,
    validate: (v) => !!v && typeof v === "object",
  },
  payments: {
    label: "Moyens de paiement",
    description: "Méthodes actives, numéros MoMo, frais et seuils",
    default: DEFAULT_PAYMENTS as unknown as Record<string, unknown>,
    validate: (v) => !!v && typeof v === "object",
  },
  currency_presets: {
    label: "Paliers par devise",
    description: "Paliers rapides et bornes dépôt/retrait par devise",
    default: { presets: {} } as unknown as Record<string, unknown>,
    validate: (v) => !!v && typeof v === "object",
  },
  currency_rates: {
    label: "Taux de change",
    description: "1 EUR = rate pour chaque devise",
    default: DEFAULT_CURRENCY_RATES as unknown as Record<string, unknown>,
    validate: (v) => !!v && typeof v === "object" && !!(v as CurrencyRatesSettings).rates,
  },
  markets_catalog: {
    label: "Marchés & ligues",
    description: "Marchés actifs et compétitions proposées",
    default: DEFAULT_MARKETS_CATALOG as unknown as Record<string, unknown>,
    validate: (v) => !!v && typeof v === "object",
  },
  virtual_simulator: {
    label: "Simulateur virtuel",
    description: "Activation du simulateur virtuel ; durée et cadence fixées par le contrat produit",
    default: DEFAULT_VIRTUAL_SIMULATOR as unknown as Record<string, unknown>,
    validate: (v) => !!v && typeof v === "object",
  },
  branding: {
    label: "Branding",
    description: "Nom, couleurs, hero et bannières promo",
    default: DEFAULT_BRANDING as unknown as Record<string, unknown>,
    validate: (v) => !!v && typeof v === "object",
  },
  notifications: {
    label: "Notifications",
    description: "Catégories actives, prefix push et footer e-mail",
    default: DEFAULT_NOTIFICATIONS as unknown as Record<string, unknown>,
    validate: (v) => !!v && typeof v === "object",
  },
  security: {
    label: "Sécurité",
    description: "Mot de passe, codes de transfert, sessions, 2FA",
    default: DEFAULT_SECURITY as unknown as Record<string, unknown>,
    validate: (v) => !!v && typeof v === "object",
  },
  maintenance: {
    label: "Maintenance & annonce",
    description: "Fermer les paris/dépôts en un clic et afficher un message aux joueurs",
    default: DEFAULT_MAINTENANCE as unknown as Record<string, unknown>,
    validate: (v: unknown) => {
      if (!v || typeof v !== "object") return false;
      const m = v as MaintenanceSettings;
      return (
        typeof m.enabled === "boolean" &&
        typeof m.blockBets === "boolean" &&
        typeof m.blockDeposits === "boolean" &&
        typeof m.blockWithdrawals === "boolean" &&
        typeof m.blockSignups === "boolean" &&
        typeof m.announceEnabled === "boolean" &&
        ["info", "warning", "critical"].includes(m.announceTone)
      );
    },
  },
  sms_payment: {
    label: "Paiement par SMS",
    description: "Numéros Mobile Money, codes USSD et expéditeurs SMS autorisés",
    default: DEFAULT_SMS_PAYMENT as unknown as Record<string, unknown>,
    validate: (v) => !!v && typeof v === "object" && Array.isArray((v as SmsPaymentSettings).accounts),
  },
  crypto_payment: {
    label: "Dépôt USDT (TRON)",
    description: "Taux EUR/USDT, seuils, confirmations et fenêtre du dépôt TRC20",
    default: DEFAULT_CRYPTO_PAYMENT as unknown as Record<string, unknown>,
    validate: (v) => !!v && typeof v === "object" && typeof (v as CryptoPaymentSettings).usdtEurRate === "number",
  },
  player_texts: {
    label: "Textes pour les joueurs",
    description: "Contact du support, consignes de dépôt et de retrait, texte de partage",
    default: DEFAULT_PLAYER_TEXTS as unknown as Record<string, unknown>,
    validate: (v: unknown) =>
      !!v &&
      typeof v === "object" &&
      ["supportContact", "depositHelp", "withdrawalHelp", "shareFooter"].every(
        (k) => typeof (v as Record<string, unknown>)[k] === "string"
      ),
  },
  players: {
    label: "Gestion joueurs",
    description: "Plafonds manuels et seuil VIP",
    default: DEFAULT_PLAYERS as unknown as Record<string, unknown>,
    validate: (v) => !!v && typeof v === "object",
  },
};

/* ------------------------------------------------------------------ */
/* Cache en mémoire (0 requête DB par lecture dans le hot path)       */
/* ------------------------------------------------------------------ */

const SETTINGS_CACHE_TTL_MS = 30_000;
export const settingsCache = new Map<AdminSettingKey, { at: number; value: Record<string, unknown> }>();
export let settingsAllCache: { at: number; value: Record<AdminSettingKey, Record<string, unknown>> } | null = null;

/** Invalide le cache (appelé après chaque écriture admin). */
export function invalidateAdminSettingsCache(): void {
  settingsCache.clear();
  settingsAllCache = null;
}

/**
 * Setter pour le cache snapshot (la réaffectation directe d'un binding importé
 * est interdite par Turbopack/ESM ; la mutation passe par cette fonction).
 */
export function setSettingsAllCache(
  value: { at: number; value: Record<AdminSettingKey, Record<string, unknown>> } | null
): void {
  settingsAllCache = value;
}


/**
 * Lecture tolérante SYNC du cache (0 requête DB). Retourne la valeur chaudée
 * si disponible, sinon le default. Les fonctions sync en hot path (calcul des
 * cotes, marges, marchés actifs…) l'utilisent ; le cache est réchauffé côté
 * serveur par `warmAdminSettingsCache` (admin-settings-server) et invalidé
 * par `saveAdminSetting`.
 */
export function cachedOrDefault<K extends AdminSettingKey>(key: K): Record<string, unknown> {
  const hit = settingsCache.get(key);
  if (hit) return hit.value;
  return ADMIN_SETTINGS_CATALOG[key].default;
}

export function defaultForKey<K extends AdminSettingKey>(key: K): Record<string, unknown> {
  return ADMIN_SETTINGS_CATALOG[key].default;
}

/** Lecture SYNC du cache (0 requête DB). Consommée côté client (markets.ts). */
export function getAdminSettingSync<K extends AdminSettingKey>(key: K): Record<string, unknown> {
  return cachedOrDefault(key);
}
