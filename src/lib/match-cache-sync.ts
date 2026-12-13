import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { ClientMatch } from "@/lib/api";

type Feed = { matches: ClientMatch[]; serverTime?: string };
type Detail = { match: ClientMatch; serverTime?: string };
type Merge = (existing: ClientMatch, incoming: ClientMatch) => ClientMatch;

/** Compare only explicit, valid server timestamps. An unknown version must not
 * be used to overwrite a different cache. */
function compareTimes(a?: string, b?: string): number | null {
  const left = a ? Date.parse(a) : NaN;
  const right = b ? Date.parse(b) : NaN;
  return Number.isFinite(left) && Number.isFinite(right) ? left - right : null;
}

/** Reconcile a feed response with detail entries, without assigning the feed's
 * timestamp to an entire unrelated cache or creating extra detail entries. */
export function reconcileFeedDetails(
  client: QueryClient, detailKey: (id: number) => QueryKey,
  feed: Feed, merge: Merge, syncDetails = true,
): Feed {
  let changed = false;
  const matches = feed.matches.map((match) => {
    const key = detailKey(match.id);
    const detail = client.getQueryData<Detail>(key);
    if (!detail) return match;
    const order = compareTimes(feed.serverTime, detail.serverTime);
    if (order === null) return match;
    if (order < 0) {
      changed = true;
      return detail.match;
    }
    if (order > 0 && syncDetails) {
      client.setQueryData<Detail>(key, {
        match: merge(detail.match, match), serverTime: feed.serverTime,
      });
    }
    return match;
  });
  return changed ? { ...feed, matches } : feed;
}

/** Publish one fetched detail into the list without changing the list-wide
 * timestamp (other matches did not receive a new snapshot). */
export function reconcileDetailFeed(
  client: QueryClient, feedKey: QueryKey, detail: Detail, merge: Merge,
): Detail {
  const feed = client.getQueryData<Feed>(feedKey);
  if (!feed) return detail;
  const match = feed.matches.find((entry) => entry.id === detail.match.id);
  if (!match) return detail;
  const order = compareTimes(detail.serverTime, feed.serverTime);
  if (order === null) return detail;
  if (order < 0) {
    return { match: merge(detail.match, match), serverTime: feed.serverTime };
  }
  if (order > 0) {
    client.setQueryData<Feed>(feedKey, {
      ...feed,
      matches: feed.matches.map((entry) => entry.id === detail.match.id ? detail.match : entry),
    });
  }
  return detail;
}
