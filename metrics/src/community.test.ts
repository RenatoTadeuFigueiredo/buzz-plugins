import { expect, it, vi } from "vitest";
import { communityReaderCapability } from "./community.ts";
import { WORK } from "./testkit.ts";

it("feature-detects a ready origin:viewer scope rather than guessing from a selected label", () => {
  expect(communityReaderCapability(undefined)).toBeUndefined();
  expect(communityReaderCapability({ snapshot() {} })).toBeUndefined();
  const viewer = "a".repeat(64);
  let value: unknown = { status: "ready", scope: `${WORK}:${viewer}`, viewer };
  const subscribe = vi.fn(() => () => {});
  const reader = communityReaderCapability({
    snapshot: () => value,
    subscribe,
  })!;
  expect(reader.current()).toBe(WORK);
  for (const invalid of [
    { status: "connecting", scope: `${WORK}:${viewer}`, viewer },
    { status: "ready", scope: WORK, viewer },
    { status: "ready", scope: `${WORK}:${"b".repeat(64)}`, viewer },
    { status: "ready", scope: `http://work.example:${viewer}`, viewer },
    { status: "ready", scope: `${WORK}/personal:${viewer}`, viewer },
    { status: "ready", scope: `${WORK}:${viewer}` },
    { status: "ready", selected: WORK },
  ]) {
    value = invalid;
    expect(reader.current()).toBeUndefined();
  }
  const change = () => {};
  const off = reader.subscribe(change);
  expect(subscribe).toHaveBeenCalledWith(change);
  off();
});
