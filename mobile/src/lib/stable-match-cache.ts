import { replaceEqualDeep } from "@tanstack/react-query";

/** React Query may commit a fetch after a WebSocket write, even when the query
 * function checked freshness. Compare again atomically at the cache write. */
export function shareNewestMatchPayload(oldData: unknown, newData: unknown): unknown {
  if (oldData && newData && typeof oldData === "object" && typeof newData === "object") {
    const oldTime = (oldData as { serverTime?: unknown }).serverTime;
    const newTime = (newData as { serverTime?: unknown }).serverTime;
    const oldMs = typeof oldTime === "string" ? Date.parse(oldTime) : NaN;
    const newMs = typeof newTime === "string" ? Date.parse(newTime) : NaN;
    if (Number.isFinite(oldMs) && (!Number.isFinite(newMs) || oldMs > newMs)) {
      return oldData;
    }
  }
  return replaceEqualDeep(oldData, newData);
}
