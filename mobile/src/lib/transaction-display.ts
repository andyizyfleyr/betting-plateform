export type TransactionFilter = "all" | "credits" | "debits" | "withdrawals" | "deposits" | "stakes" | "wins";
export type TransactionSummary = { type: string; status: string; amount: number; createdAt: string };

export const TRANSACTION_FILTERS: ReadonlyArray<{ value: TransactionFilter; label: string }> = [
  { value: "all", label: "Tout" },
  { value: "deposits", label: "Dépôts" },
  { value: "withdrawals", label: "Retraits" },
  { value: "stakes", label: "Mises" },
  { value: "wins", label: "Gains" },
  { value: "credits", label: "Crédits" },
  { value: "debits", label: "Débits" },
];

export function isPendingPayment(t: TransactionSummary): boolean {
  return (t.type === "deposit" && (t.status === "pending" || t.status === "pending_review")) ||
    (t.type === "withdrawal" && t.status === "pending");
}

/** Libellés uniquement pour les paiements : pas de supposition sur les autres mouvements. */
export function paymentStatus(t: TransactionSummary): string | null {
  if (isPendingPayment(t)) return "En attente";
  if (t.type !== "deposit" && t.type !== "withdrawal") return null;
  if (t.status === "rejected") return "Refusé";
  if (t.status === "cancelled") return "Annulé";
  return null;
}

export function filterTransactions<T extends TransactionSummary>(entries: readonly T[], filter: TransactionFilter): T[] {
  return entries.filter(t => {
    switch (filter) {
      case "credits": return t.amount > 0;
      case "debits": return t.amount < 0;
      case "deposits": return t.type === "deposit";
      case "withdrawals": return t.type === "withdrawal";
      case "stakes": return t.type === "stake";
      case "wins": return t.type === "win";
      default: return true;
    }
  }).sort((a, b) => {
    const pending = Number(isPendingPayment(b)) - Number(isPendingPayment(a));
    if (pending) return pending;
    const ad = Date.parse(a.createdAt), bd = Date.parse(b.createdAt);
    return (Number.isFinite(bd) ? bd : -Infinity) - (Number.isFinite(ad) ? ad : -Infinity) || 0;
  });
}

export function transactionGroup(t: TransactionSummary, now: number): string {
  if (isPendingPayment(t)) return "En attente";
  const date = new Date(t.createdAt);
  if (!Number.isFinite(date.getTime())) return "Date inconnue";
  const today = new Date(now);
  if (date.toDateString() === today.toDateString()) return "Aujourd’hui";
  return date.toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: date.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}
