/** Une lecture SQL ne remplace une copie live que si sa synchro est plus récente. */
export function hasNewerFeedSync(
  incoming: { feedSyncedAt?: Date | null },
  current: { feedSyncedAt?: Date | null },
  now: number,
): boolean {
  const next = incoming.feedSyncedAt?.getTime() ?? 0;
  const previous = current.feedSyncedAt?.getTime() ?? 0;
  return Number.isFinite(next) && next > 0 && next <= now + 5_000 &&
    (!Number.isFinite(previous) || next > previous);
}
