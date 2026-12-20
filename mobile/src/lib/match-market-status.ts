/** Un état vide ne distingue pas, à lui seul, fermeture, panne ou chargement. */
export function emptyMarketMessage(input: {
  status: "live" | "upcoming" | "finished";
  fetching: boolean;
  error: boolean;
  suspended: boolean;
  suspendReason?: string | null;
}): string {
  if (input.status === "finished") return "Rencontre terminée — marchés clôturés.";
  if (input.fetching) return "Chargement des marchés…";
  if (input.error) return "Impossible de charger les marchés. Vérifiez votre connexion et réessayez.";
  if (input.suspendReason === "feed_stale") return "Les marchés sont temporairement suspendus : les informations du match doivent être actualisées.";
  if (input.suspendReason === "provider_unavailable") return "Les cotes sont temporairement indisponibles. Les marchés reviendront dès leur confirmation.";
  if (input.suspended) return "Les marchés sont temporairement suspendus. Réessayez dans quelques instants.";
  return "Aucun marché disponible pour le moment. Réessayez dans quelques instants.";
}
