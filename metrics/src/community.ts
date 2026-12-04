import { community, object } from "./contract.ts";

export type CommunityReader = Readonly<{
  current(): string | undefined;
  subscribe(listener: () => void): () => void;
}>;
/** Controls subscription admission, never attribution of a completed sample.
 * Ready RelayData snapshots bind origin:viewer; reject stale/unknown shapes. */
export function communityReaderCapability(
  value: unknown,
): CommunityReader | undefined {
  const relay = value as
    | { snapshot?(): unknown; subscribe?(listener: () => void): () => void }
    | undefined;
  if (
    !relay ||
    typeof relay.snapshot !== "function" ||
    typeof relay.subscribe !== "function"
  )
    return;
  return {
    current() {
      const snapshot = object(relay.snapshot!());
      if (
        snapshot?.status !== "ready" ||
        typeof snapshot.scope !== "string" ||
        typeof snapshot.viewer !== "string" ||
        !/^[0-9a-f]{64}$/.test(snapshot.viewer)
      )
        return;
      const at = snapshot.scope.lastIndexOf(":");
      if (at < 0 || snapshot.scope.slice(at + 1) !== snapshot.viewer) return;
      return community(snapshot.scope.slice(0, at));
    },
    subscribe(listener) {
      return relay.subscribe!(listener);
    },
  };
}
