/**
 * Types des deux écrans admin qui n'existaient pas dans l'app mobile
 * (onglets « Paiement SMS » et « Base de données »), alignés sur les
 * réponses de `/api/admin/sms-payments` et `/api/admin/database`.
 */

/* ─────────────────────────── Paiement par SMS ─────────────────────────── */

export type SmsPaymentStatus =
  | "awaiting_transfer"
  | "submitted"
  | "validated"
  | "rejected"
  | "expired";

export interface AdminSmsAccount {
  operator: string;
  label: string;
  number: string;
  ussd: string;
  senders: string[];
}

export interface AdminSmsDevice {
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
}

export interface AdminSmsPayment {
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
}

export interface AdminSmsInboxItem {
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
}

export interface AdminSmsOverviewResponse {
  ok: boolean;
  config: {
    enabled: boolean;
    accounts: AdminSmsAccount[];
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
  device: AdminSmsDevice | null;
  payments: AdminSmsPayment[];
  inbox: AdminSmsInboxItem[];
}

/* ─────────────────────────── Base de données ─────────────────────────── */

export interface AdminDbColumn {
  name: string;
  dataType: string;
  nullable: boolean;
}

export interface AdminDbTable {
  name: string;
  rows: number;
  sizeBytes: number;
  columns: AdminDbColumn[];
  timestampColumn: string | null;
}

export interface AdminDbEgressRoute {
  route: string;
  queries: number;
  rows: number;
  bytes: number;
  bytesPerHour: number;
  share: number;
  windowBytes: number;
  windowQueries: number;
}

/** Photographie mémoire du compteur d'octets (`src/lib/db-egress-meter.ts`). */
export interface AdminDbEgressSnapshot {
  startedAt: string;
  uptimeMs: number;
  windowMs: number;
  totalQueries: number;
  totalRows: number;
  totalBytes: number;
  bytesPerHour: number;
  monthlyEstimateBytes: number;
  routeEnters: number;
  hintAttributions: number;
  routes: AdminDbEgressRoute[];
}

/** Dernier passage d'archivage R2 (`src/lib/archive-history.ts`). */
export interface AdminDbArchiveStatus {
  ok: boolean;
  reason?: string;
  at: string;
  retentionDays: number;
  durationMs: number;
  tables: Array<{
    table: string;
    archivedRows: number;
    deletedRows: number;
    remaining: number;
    ok: boolean;
    error?: string;
  }>;
  remaining: Record<string, number>;
  totalRows: number;
  totalDeleted: number;
  trigger?: string;
}

export interface AdminDbTargetProbe {
  ok: boolean;
  error?: string;
  host?: string;
  version?: string;
  tables?: number;
  hasSchema?: boolean;
}

export interface AdminDbTransferResult {
  ok: boolean;
  error?: string;
  targetHost?: string;
  sourceHost?: string;
  direction?: "push" | "pull";
  copied: Array<{ table: string; rows: number; error?: string }>;
  skipped: string[];
}

export interface AdminDbEnvSwitchResult {
  ok: boolean;
  host: string;
  previousHost: string;
  redeployStarted: boolean;
  deploymentId: string | null;
  warning?: string;
  tables: number | null;
  hasSchema: boolean;
}

export interface AdminDbEnvStatus {
  ok: boolean;
  configured: boolean;
  projectId: string;
  teamId: string;
  databaseUrlManaged: boolean;
  databaseVarId: string | null;
}

export interface AdminDbOverviewResponse {
  host: string;
  database: string;
  serverVersion: string;
  usesPooler: boolean;
  sizeBytes: number;
  activeEnvKey: string;
  tables: AdminDbTable[];
  purgeable: string[];
  envEditable: boolean;
  /** Bascule Vercel disponible (VERCEL_TOKEN configuré ou non). */
  envSwitch?: { configured: boolean };
  archive: AdminDbArchiveStatus | null;
  egress: AdminDbEgressSnapshot;
}
