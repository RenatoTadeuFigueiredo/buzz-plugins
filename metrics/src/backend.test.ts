import { expect, it, vi } from "vitest";
import { hostBackend } from "./backend.ts";
import { protectedHostCapability, type ProtectedHost } from "./contract.ts";
import { endpoint } from "./config.ts";
import { ORIGINS, PERSONAL, TARGET, TEXT } from "./testkit.ts";

it("uses only protected host requests to a manifest-declared TLS origin", async () => {
  const request = vi.fn();
  expect(
    hostBackend(protectedHostCapability({ request }), ORIGINS, ORIGINS),
  ).toBeUndefined();
  expect(endpoint(TARGET, [])).toBeUndefined();
  for (const url of [
    PERSONAL,
    "http://metrics.example/ingest",
    "https://metrics.example.evil/",
    "https://user:pass@metrics.example/",
    `${TARGET}?token=secret`,
    `${TARGET}#fragment`,
  ])
    expect(endpoint(url, ORIGINS, ORIGINS)).toBeUndefined();
  const requestOnce = vi.fn<ProtectedHost["requestOnce"]>(async () => ({
    status: 204,
    headers: {},
    body: TEXT,
  }));
  const backend = hostBackend({ requestOnce }, ORIGINS, ORIGINS)!;
  const signal = new AbortController().signal;
  await expect(
    backend.send(PERSONAL, [], { signal, isEligible: () => true }),
  ).rejects.toThrow("unavailable");
  expect(requestOnce).not.toHaveBeenCalled();
  await backend.send(TARGET, [], { signal, isEligible: () => true });
  expect(requestOnce.mock.calls[0]?.[0]).toMatchObject({
    url: TARGET,
    method: "POST",
    auth: "nip98",
    timeoutMs: 10000,
    body: JSON.stringify({ schema: 1, records: [] }),
  });
  expect(request).not.toHaveBeenCalled();
});

it("requires both exact grants in settings and at dispatch, with no unsigned retry", async () => {
  const request = vi.fn();
  const requestOnce = vi.fn<ProtectedHost["requestOnce"]>(async () => { throw new Error("unsupported auth"); });
  const host = protectedHostCapability({ request, requestOnce })!;
  for (const [network, signing] of [[ORIGINS, []], [[], ORIGINS], [ORIGINS, [PERSONAL]]] as const) {
    expect(hostBackend(host, network, signing)).toBeUndefined();
    expect(endpoint(TARGET, network, signing)).toBeUndefined();
  }
  expect(hostBackend(host, ORIGINS)).toBeUndefined();
  expect(endpoint(TARGET, ORIGINS, ORIGINS)).toBe(TARGET);
  for (const invalid of ["http://metrics.example", "https://*.example", "https://metrics.example/", "https://user@metrics.example"]) {
    expect(hostBackend(host, [invalid], [invalid])).toBeUndefined();
  }
  const signing = [...ORIGINS];
  const backend = hostBackend(host, ORIGINS, signing)!;
  const context = { signal: new AbortController().signal, isEligible: () => true };
  signing.length = 0;
  await expect(backend.send(TARGET, [], context)).rejects.toThrow("unavailable");
  expect(requestOnce).not.toHaveBeenCalled();
  signing.push(...ORIGINS);
  await expect(backend.send(TARGET, [], context)).rejects.toThrow("unsupported auth");
  expect(requestOnce).toHaveBeenCalledOnce();
  expect(requestOnce.mock.calls[0]?.[0].auth).toBe("nip98");
  expect(request).not.toHaveBeenCalled();
});

it("passes opt-out eligibility to the host before dispatch and drops stale/error responses without echoing them", async () => {
  let eligible = true,
    finish!: (value: { status: number; headers: {}; body: string }) => void;
  const requestOnce = vi.fn<ProtectedHost["requestOnce"]>(
    () =>
      new Promise<{ status: number; headers: {}; body: string }>((resolve) => {
        finish = resolve;
      }),
  );
  const backend = hostBackend({ requestOnce }, ORIGINS, ORIGINS)!;
  const controller = new AbortController();
  const work = backend.send(TARGET, [], {
    signal: controller.signal,
    isEligible: () => eligible,
  });
  const guard = requestOnce.mock.calls[0]?.[1] as unknown as {
    callId: string;
    isEligible(): boolean;
  };
  expect(guard.callId).toMatch(/^[a-f0-9-]{36}$/);
  expect(guard.isEligible()).toBe(true);
  eligible = false;
  controller.abort();
  expect(guard.isEligible()).toBe(false);
  finish({ status: 500, headers: {}, body: TEXT });
  await expect(work).rejects.toThrow("Export dropped");
  await expect(
    backend.send(TARGET, [], {
      signal: controller.signal,
      isEligible: () => true,
    }),
  ).rejects.toThrow("unavailable");
  expect(requestOnce).toHaveBeenCalledOnce();
});
