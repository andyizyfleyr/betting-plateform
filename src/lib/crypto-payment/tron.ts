import {
  normalizeTxHash,
  tronBase58ToHex,
  tronHexToBase58,
  USDT_TRC20_CONTRACT_BASE58,
} from "./config";

/**
 * Client TronGrid (lecture seule) et parseurs purs des réponses TRON.
 *
 * - `getTransactionById` / `getTransactionInfoById` : la transaction et sa
 *   preuve d'exécution (statut, bloc, timestamp) ;
 * - `getNowBlockNumber` : tête de chaîne, pour compter les confirmations ;
 * - `getTrc20TransfersTo` : transferts TRC20 reçus sur l'adresse du dépôt
 *   (surveillance / rapprochement, équivalent du SMS reçu sur le téléphone).
 *
 * Toute panne réseau lève `TronNetworkError` : elle n'est JAMAIS confondue
 * avec « transaction introuvable » (qui renvoie `null`).
 */

export class TronNetworkError extends Error {
  readonly causeStatus?: number;
  constructor(message: string, causeStatus?: number) {
    super(message);
    this.name = "TronNetworkError";
    this.causeStatus = causeStatus;
  }
}

/** Transfert TRC20 normalisé, produit par les parseurs purs ci-dessous. */
export interface ParsedTronTransfer {
  txHash: string;
  /** `false` si l'exécution on-chain a échoué (`contractRet`/`receipt` ≠ SUCCESS). */
  success: boolean;
  fromAddress: string | null;
  toAddress: string | null;
  contractAddress: string | null;
  /** Valeur transférée, en micro-USDT entiers (déjà décodée). */
  amountMicro: number | null;
  /** Sélecteur de la fonction appelée (`a9059cbb` = `transfer(address,uint256)`). */
  functionSelector: string | null;
  blockNumber: number | null;
  /** Horodatage du bloc, en millisecondes Unix. */
  blockTimestampMs: number | null;
  tokenSymbol: string | null;
}

/* ------------------------------------------------------------------ */
/* Parseurs purs (testables sans réseau)                              */
/* ------------------------------------------------------------------ */

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

/** Entier on-chain hexadécimal (uint256) → nombre sûr, ou `null` si hors limites. */
function uint256FromHex(hex: string): number | null {
  const clean = hex.trim().toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]+$/.test(clean)) return null;
  try {
    const value = BigInt(`0x${clean}`);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    return Number(value);
  } catch {
    return null;
  }
}

/** Valeur décimale TRC20 (`value` TronGrid, chaîne d'entiers) → nombre sûr. */
function microFromDecimalString(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) return null;
  try {
    const parsed = BigInt(text);
    if (parsed > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    return Number(parsed);
  } catch {
    return null;
  }
}

/**
 * Parse la réponse de `/wallet/gettransactionbyid` (+ son info) en transfert
 * TRC20 normalisé. Ne reconnaît que les `TriggerSmartContract` : un transfert
 * TRX natif ou tout autre contrat donne `contractAddress`/`toAddress` nuls,
 * ce que le vérificateur rejettera comme mauvais token/réseau.
 */
export function parseTransactionById(
  rawResponse: unknown,
  infoResponse?: unknown
): ParsedTronTransfer | null {
  const raw = asRecord(rawResponse);
  if (!raw) return null;
  const txId = normalizeTxHash(raw.txID);
  if (!txId) return null;

  const retList = Array.isArray(raw.ret) ? (raw.ret as unknown[]) : [];
  const firstRet = asRecord(retList[0]);
  let success = typeof raw.ret === "undefined" || retList.length === 0;
  if (firstRet && typeof firstRet.contractRet === "string") {
    success = firstRet.contractRet === "SUCCESS";
  }

  const rawData = asRecord(raw.raw_data);
  const contracts = Array.isArray(rawData?.contract) ? (rawData.contract as unknown[]) : [];
  const contract = asRecord(contracts[0]);
  const parameter = asRecord(contract?.parameter);
  const value = asRecord(parameter?.value);

  const info = asRecord(infoResponse);
  const receipt = asRecord(info?.receipt);
  if (receipt && typeof receipt.result === "string") {
    success = success && receipt.result === "SUCCESS";
  }
  const blockNumber =
    typeof info?.blockNumber === "number" && Number.isFinite(info.blockNumber)
      ? Math.trunc(info.blockNumber)
      : null;
  const blockTimestampMs =
    typeof info?.blockTime === "number" && Number.isFinite(info.blockTime)
      ? Math.trunc(info.blockTime)
      : typeof rawData?.timestamp === "number" && Number.isFinite(rawData.timestamp)
        ? Math.trunc(rawData.timestamp as number)
        : null;

  let fromAddress: string | null = null;
  if (typeof rawData?.ref_block_bytes === "string") {
    // L'émetteur n'est pas dans `gettransactionbyid` : il viendra de
    // `gettransactioninfobyid` (`contractResult` ne le contient pas non plus).
    // On le laisse donc à `null` ici ; TronGrid TRC20 le fournit via la liste.
    fromAddress = null;
  }

  let contractAddress: string | null = null;
  let toAddress: string | null = null;
  let amountMicro: number | null = null;
  let functionSelector: string | null = null;

  const contractType = typeof contract?.type === "string" ? contract.type : "";
  const contractHex =
    typeof value?.contract_address === "string" ? value.contract_address : null;
  if (contractType === "TriggerSmartContract" && contractHex) {
    contractAddress = tronHexToBase58(contractHex);
    const data = typeof value?.data === "string" ? value.data.toLowerCase() : "";
    if (/^[0-9a-f]+$/.test(data) && data.length >= 8) {
      functionSelector = data.slice(0, 8);
      // `transfer(address,uint256)` : mot 1 = adresse (12 octets de padding +
      // 20 octets), mot 2 = montant. On exige la forme complète (136 hex).
      if (data.length >= 136) {
        const toWord = data.slice(8, 72);
        const amountWord = data.slice(72, 136);
        const toHex = `41${toWord.slice(-40)}`;
        toAddress = tronHexToBase58(toHex);
        amountMicro = uint256FromHex(amountWord);
      }
    }
    if (fromAddress === null && typeof value?.owner_address === "string") {
      fromAddress = tronHexToBase58(value.owner_address);
    }
  } else if (contractType === "TransferContract") {
    // TRX natif : mauvais réseau/token pour un dépôt USDT — on laisse les
    // champs token à `null`, le vérificateur conclura WRONG_TOKEN.
    contractAddress = null;
  }

  return {
    txHash: txId,
    success,
    fromAddress: fromAddress ?? ownerAddressOf(raw),
    toAddress,
    contractAddress,
    amountMicro,
    functionSelector,
    blockNumber,
    blockTimestampMs,
    tokenSymbol: contractAddress === USDT_TRC20_CONTRACT_BASE58 ? "USDT" : null,
  };
}

/** Adresse émettrice portée par `raw_data.contract[0].parameter.value.owner_address`. */
function ownerAddressOf(raw: JsonRecord): string | null {
  const rawData = asRecord(raw.raw_data);
  const contracts = Array.isArray(rawData?.contract) ? (rawData.contract as unknown[]) : [];
  const parameter = asRecord(asRecord(contracts[0])?.parameter);
  const value = asRecord(parameter?.value);
  const owner = value?.owner_address;
  return typeof owner === "string" ? tronHexToBase58(owner) : null;
}

/** Parse la liste TronGrid `/v1/accounts/{address}/transactions/trc20`. */
export function parseTrc20TransferList(response: unknown): ParsedTronTransfer[] {
  const root = asRecord(response);
  const data = Array.isArray(root?.data) ? (root.data as unknown[]) : [];
  const out: ParsedTronTransfer[] = [];
  for (const item of data) {
    const tx = asRecord(item);
    if (!tx) continue;
    const txHash = normalizeTxHash(tx.transaction_id);
    if (!txHash) continue;
    const tokenInfo = asRecord(tx.token_info);
    const contractAddress =
      typeof tokenInfo?.address === "string" ? tokenInfo.address : null;
    out.push({
      txHash,
      success: true,
      fromAddress: typeof tx.from === "string" ? tx.from : null,
      toAddress: typeof tx.to === "string" ? tx.to : null,
      contractAddress,
      amountMicro: microFromDecimalString(tx.value),
      functionSelector: "a9059cbb",
      blockNumber: null,
      blockTimestampMs:
        typeof tx.block_timestamp === "number" && Number.isFinite(tx.block_timestamp)
          ? Math.trunc(tx.block_timestamp)
          : null,
      tokenSymbol:
        typeof tokenInfo?.symbol === "string" ? tokenInfo.symbol.toUpperCase() : null,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Client HTTP TronGrid                                               */
/* ------------------------------------------------------------------ */

export interface TronClient {
  getTransactionById(txHash: string): Promise<ParsedTronTransfer | null>;
  getNowBlockNumber(): Promise<number | null>;
  getTrc20TransfersTo(
    address: string,
    opts?: { limit?: number; minTimestampMs?: number }
  ): Promise<ParsedTronTransfer[]>;
}

const TRONGRID_BASE = (process.env.TRONGRID_API_BASE ?? "https://api.trongrid.io").replace(/\/$/, "");
const REQUEST_TIMEOUT_MS = 8_000;

async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  const apiKey = (process.env.TRONGRID_API_KEY ?? "").trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...(apiKey ? { "TRON-PRO-API-KEY": apiKey } : {}),
        ...(init?.headers ?? {}),
      },
      cache: "no-store",
    });
    if (!res.ok) {
      throw new TronNetworkError(`TronGrid ${res.status}`, res.status);
    }
    return await res.json();
  } catch (err) {
    if (err instanceof TronNetworkError) throw err;
    throw new TronNetworkError(
      err instanceof Error ? err.message : "Échec de connexion à TronGrid"
    );
  } finally {
    clearTimeout(timer);
  }
}

/** Client TronGrid réel (défaut). En test, injecter un faux `TronClient`. */
export const tronGridClient: TronClient = {
  async getTransactionById(txHash) {
    const hash = normalizeTxHash(txHash);
    if (!hash) throw new TronNetworkError("TXID invalide");
    const [raw, info] = await Promise.all([
      fetchJson(`${TRONGRID_BASE}/wallet/gettransactionbyid`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: hash }),
      }),
      fetchJson(`${TRONGRID_BASE}/wallet/gettransactioninfobyid`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: hash }),
      }).catch((err) => {
        // L'info peut manquer sur une transaction très récente : on s'en
        // passe plutôt que de déclarer le réseau injoignable.
        if (err instanceof TronNetworkError && err.causeStatus === 404) return null;
        throw err;
      }),
    ]);
    // TronGrid répond `{}` (ou un champ `Error`) quand le TXID est inconnu.
    const rawRecord = asRecord(raw);
    if (!rawRecord || typeof rawRecord.txID !== "string") return null;
    return parseTransactionById(raw, info ?? undefined);
  },

  async getNowBlockNumber() {
    const body = await fetchJson(`${TRONGRID_BASE}/wallet/getnowblock`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const record = asRecord(body);
    const header = asRecord(record?.block_header);
    const numbered = asRecord(header?.raw_data);
    return typeof numbered?.number === "number" && Number.isFinite(numbered.number)
      ? Math.trunc(numbered.number)
      : null;
  },

  async getTrc20TransfersTo(address, opts) {
    const hex = tronBase58ToHex(address);
    if (!hex) throw new TronNetworkError("Adresse de réception invalide");
    const params = new URLSearchParams({
      only_to: "true",
      limit: String(Math.min(200, Math.max(1, opts?.limit ?? 50))),
    });
    if (opts?.minTimestampMs) params.set("min_timestamp", String(Math.trunc(opts.minTimestampMs)));
    const body = await fetchJson(`${TRONGRID_BASE}/v1/accounts/${address}/transactions/trc20?${params}`);
    return parseTrc20TransferList(body);
  },
};
