import type { QueryClient } from "@tanstack/react-query";
import { api, type ClientMatch } from "@/lib/api";
import { seedMatchSnapshot } from "@/lib/entity-cache";
import { mobileQueryKeys, preferNewerServerTime, writeMatchEverywhere } from "@/lib/query-client";

type MatchDetail = { match: ClientMatch; serverTime?: string };

/** Même lecture et même garde de fraîcheur pour le préchargement et la fiche. */
export async function fetchMobileMatchDetail(queryClient: QueryClient, matchId: number): Promise<MatchDetail> {
  const incoming = await api.matchById(matchId);
  const payload = preferNewerServerTime(
    queryClient.getQueryData<MatchDetail>(mobileQueryKeys.matchDetail(matchId)),
    incoming,
  );
  if (payload?.match) {
    seedMatchSnapshot(payload.match);
    writeMatchEverywhere(queryClient, payload);
  }
  return payload;
}

/** Une seule fiche à l'appui ; Query partage la requête avec l'écran ouvert. */
export function prefetchMobileMatchDetail(queryClient: QueryClient, matchId: number): void {
  if (!Number.isInteger(matchId) || matchId <= 0) return;
  const current = queryClient.getQueryData<MatchDetail>(mobileQueryKeys.matchDetail(matchId));
  const hasFullDetail = current?.match.status === "finished" || (current?.match.markets?.length ?? 0) > 1;
  void queryClient.prefetchQuery({
    queryKey: mobileQueryKeys.matchDetail(matchId),
    queryFn: () => fetchMobileMatchDetail(queryClient, matchId),
    staleTime: hasFullDetail ? 1_200 : 0,
    retry: false,
  });
}
