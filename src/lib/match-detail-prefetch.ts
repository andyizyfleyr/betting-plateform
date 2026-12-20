import type { QueryClient } from "@tanstack/react-query";
import { api, type ClientMatch } from "@/lib/api";
import { rememberSingleMatch } from "@/lib/client-entity-cache";
import { preferNewerServerTime, pulseQueryKeys, writeMatchEverywhere } from "@/lib/query-client";

type MatchDetail = { match: ClientMatch; serverTime?: string };

/** Même lecture et même garde de fraîcheur pour le préchargement et la fiche. */
export async function fetchMatchDetail(queryClient: QueryClient, matchId: number): Promise<MatchDetail> {
  const incoming = await api.matchById(matchId);
  const payload = preferNewerServerTime(
    queryClient.getQueryData<MatchDetail>(pulseQueryKeys.matchDetail(matchId)),
    incoming,
  );
  if (payload?.match) {
    rememberSingleMatch(payload.match);
    writeMatchEverywhere(queryClient, payload);
  }
  return payload;
}

/** Une seule fiche à l'intention, jamais toute la liste ; Query déduplique les appels. */
export function prefetchMatchDetail(queryClient: QueryClient, matchId: number): void {
  if (!Number.isInteger(matchId) || matchId <= 0) return;
  const current = queryClient.getQueryData<MatchDetail>(pulseQueryKeys.matchDetail(matchId));
  const hasFullDetail = current?.match.status === "finished" || (current?.match.markets?.length ?? 0) > 1;
  void queryClient.prefetchQuery({
    queryKey: pulseQueryKeys.matchDetail(matchId),
    queryFn: () => fetchMatchDetail(queryClient, matchId),
    staleTime: hasFullDetail ? 1_200 : 0,
    retry: false,
  });
}
