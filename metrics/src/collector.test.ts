import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createCollector,
  BATCH_SIZE,
  FLUSH_MS,
  MAX_RECORDS,
  type MetricsBackend,
} from "./collector.ts";
import { DEFAULTS } from "./config.ts";
import {
  click,
  enabled,
  end,
  EVENT,
  fakeClock,
  host,
  ORIGINS,
  PERSONAL,
  query,
  request,
  results,
  selection,
  start,
  TARGET,
  TEXT,
  WORK,
} from "./testkit.ts";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
const setup = (extra: Partial<Parameters<typeof createCollector>[0]> = {}) => {
  const h = host();
  const scope = selection();
  const collector = createCollector({
    telemetry: h.telemetry,
    communityReader: scope.reader,
    own: (run) => run(),
    declaredOrigins: ORIGINS,
    declaredNip98Origins: ORIGINS,
    clock: fakeClock,
    ...extra,
  });
  return { h, collector, scope };
};

it("defaults off, activates nothing without explicit consent and an allowlist, and tolerates old hosts/topics", () => {
  const { h, collector, scope } = setup();
  expect(scope.current).not.toHaveBeenCalled();
  expect(scope.listeners.size).toBe(0);
  expect(collector.snapshot().config).toEqual(DEFAULTS);
  expect(h.subscribe).not.toHaveBeenCalled();
  expect(h.providers.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  expect(collector.configure({ ...enabled(), communities: [] })).toBe(false);
  expect(h.active()).toBe(0);
  const old = createCollector({ own: (run) => run(), declaredOrigins: [] });
  old.configure(enabled());
  expect(old.snapshot().active).toBe(false);
  old.dispose();
  const partial = host(["requests"]);
  const one = createCollector({
    telemetry: partial.telemetry,
    own: (run) => run(),
    declaredOrigins: [],
  });
  expect(one.configure(enabled())).toBe(true);
  expect(one.snapshot().topics).toEqual(["requests"]);
  one.dispose();
  collector.dispose();
  expect(partial.active()).toBe(0);
});

it("keeps export unavailable with only one manifest grant, even with a backend", () => {
  const send = vi.fn<MetricsBackend["send"]>(async () => {});
  for (const grants of [
    { declaredOrigins: ORIGINS, declaredNip98Origins: [] },
    { declaredOrigins: [], declaredNip98Origins: ORIGINS },
    { declaredOrigins: ORIGINS, declaredNip98Origins: [PERSONAL] },
  ]) {
    const { collector } = setup({ ...grants, backend: { send } });
    expect(collector.configure({ ...enabled(), exportEnabled: true, endpoint: TARGET })).toBe(false);
    expect(collector.snapshot().config.exportEnabled).toBe(false);
    collector.dispose();
  }
  expect(send).not.toHaveBeenCalled();
});

it.each(["allowlist", "endpoint"] as const)(
  "invalid %s privacy changes stop the old configuration instead of leaving it active",
  async (invalid) => {
    const send = vi.fn<MetricsBackend["send"]>(async () => {});
    const { h, collector, scope } = setup({ backend: { send } });
    const initial = {
      ...enabled(),
      tracing: true,
      exportEnabled: true,
      endpoint: TARGET,
    };
    collector.configure(initial);
    h.send("requests", request());
    h.send("search", start());
    h.send("search", query());
    h.send("search", results());
    expect(h.providers.size).toBe(1);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    const candidate =
      invalid === "allowlist"
        ? { ...initial, communities: [] }
        : { ...initial, endpoint: PERSONAL };
    expect(collector.configure(candidate)).toBe(false);
    expect(collector.snapshot().config).toEqual(DEFAULTS);
    expect(collector.snapshot().active).toBe(false);
    expect(collector.snapshot().records).toEqual([]);
    expect(h.active()).toBe(0);
    expect(h.providers.size).toBe(0);
    expect(scope.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    // Re-enabling cannot accidentally reuse the revoked old origins/target.
    expect(
      collector.configure({ ...collector.snapshot().config, enabled: true }),
    ).toBe(false);
    await vi.advanceTimersByTimeAsync(FLUSH_MS * 2);
    expect(send).not.toHaveBeenCalled();
    collector.dispose();
  },
);

it("admits the search subscription only for a ready allowlisted selection and fences scope changes", () => {
  const scope = selection(PERSONAL);
  const { h, collector } = setup({ communityReader: scope.reader });
  expect(scope.listeners.size).toBe(0);
  collector.configure({ ...enabled(), tracing: true });
  expect(scope.listeners.size).toBe(1);
  expect(collector.snapshot().topics).not.toContain("search");
  expect(h.listeners.get("search")?.size ?? 0).toBe(0);
  scope.select(WORK);
  expect(collector.snapshot().topics).toContain("search");
  const stale = [...h.listeners.get("search")!][0];
  h.send("search", start());
  h.send("search", query());
  h.send("search", results());
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  scope.select(PERSONAL);
  expect(collector.snapshot().topics).not.toContain("search");
  expect(h.listeners.get("search")?.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  scope.select(WORK);
  const read = vi.fn();
  stale({
    get version() {
      read();
      return 1;
    },
  });
  expect(read).not.toHaveBeenCalled();
  h.send("search", start(undefined, PERSONAL));
  h.send("search", query(undefined, TEXT, { community: PERSONAL }));
  h.send("search", results());
  h.send("search", click());
  h.send("search", end());
  expect(collector.snapshot().records).toEqual([]);
  scope.select(undefined);
  expect(collector.snapshot().topics).not.toContain("search");
  collector.configure({ ...enabled(), enabled: false });
  expect(scope.listeners.size).toBe(0);
  expect(h.active()).toBe(0);
  expect(h.providers.size).toBe(0);
  scope.select(WORK);
  expect(h.active()).toBe(0);
  collector.dispose();
});

it("keeps search unsubscribed without an authoritative selection capability", () => {
  const { h, collector } = setup({ communityReader: undefined });
  collector.configure(enabled());
  expect(collector.snapshot().topics).toEqual(["requests", "ui"]);
  expect(h.listeners.get("search")).toBeUndefined();
  collector.dispose();
});

it("projects only allowed fields/communities, drops current unscoped UI events, and never queues raw text", () => {
  const { h, collector } = setup();
  collector.configure(enabled());
  h.send("requests", request(PERSONAL));
  h.send("requests", request(`${WORK}.evil`));
  h.send("requests", request(`${WORK}/private-path`));
  h.send("requests", request());
  h.send("ui", {
    version: 1,
    type: "uiTiming",
    operation: "channel_open_to_visible_rows",
    trigger: "click",
    durationMs: 20,
    outcome: "ok",
    queryText: TEXT,
  });
  h.send("ui", {
    version: 1,
    type: "uiTiming",
    community: PERSONAL,
    operation: "channel_open_to_visible_rows",
    trigger: "click",
    durationMs: 20,
    outcome: "ok",
  });
  h.send("ui", {
    version: 1,
    type: "uiTiming",
    community: WORK,
    operation: "channel_open_to_visible_rows",
    trigger: "click",
    durationMs: 20,
    outcome: "ok",
    nested: { queryText: TEXT },
  });
  expect(collector.snapshot().records).toHaveLength(2);
  expect(collector.snapshot().records[0]).toEqual({
    schema: 1,
    type: "request",
    level: 2,
    app_version: "unknown",
    community: WORK,
    operation: "search",
    priority: "background",
    duration_ms: 12,
    bytes: 42,
    outcome: "ok",
  });
  expect(JSON.stringify(collector.snapshot())).not.toContain(TEXT);
  expect(JSON.stringify(collector.snapshot().records)).not.toContain(PERSONAL);
  expect(Object.isFrozen(collector.snapshot().records[0])).toBe(true);
  collector.dispose();
  expect(h.active()).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it("aggregates Level 1 request counts without IDs, per-event timings or order, and clears on downgrade", () => {
  const { h, collector } = setup();
  collector.configure(enabled());
  h.send("requests", request());
  collector.configure(enabled(1));
  expect(collector.snapshot().records).toEqual([]);
  for (let i = 0; i < 10; i++) h.send("requests", request());
  expect(collector.snapshot().records).toEqual([
    {
      schema: 1,
      type: "request_count",
      level: 1,
      app_version: "unknown",
      operation: "search",
      outcome: "ok",
      count: 10,
    },
  ]);
  expect(JSON.stringify(collector.snapshot().records)).not.toMatch(
    /duration|bytes|traceparent|query_id|session_id|community|priority/,
  );
  collector.dispose();
});

it("gates synchronous W3C trace generation before crypto and retains only its own context", () => {
  const { h, collector } = setup();
  collector.configure({ ...enabled(), tracing: true });
  const provider = [...h.providers][0];
  expect(provider).toBeDefined();
  const random = vi.spyOn(crypto, "getRandomValues");
  expect(
    provider({
      community: PERSONAL,
      operation: "query",
      priority: "foreground",
    }),
  ).toBeUndefined();
  expect(
    provider({
      community: `${WORK}.evil`,
      operation: "query",
      priority: "foreground",
    }),
  ).toBeUndefined();
  expect(random).not.toHaveBeenCalled();
  const context = provider({
    community: WORK.replace("https:", "wss:"),
    operation: "query",
    priority: "foreground",
  });
  expect(context?.traceparent).toMatch(
    /^00-(?!0{32}-)[0-9a-f]{32}-(?!0{16}-)[0-9a-f]{16}-00$/,
  );
  expect(Object.isFrozen(context)).toBe(true);
  h.send("requests", {
    ...request(),
    traceContext: { ...context, queryText: TEXT },
  });
  expect(collector.snapshot().records[0]).toMatchObject({
    traceparent: context?.traceparent,
  });
  h.send("requests", {
    ...request(),
    traceContext: {
      traceparent: "00-11111111111111111111111111111111-2222222222222222-00",
      correlationId: TEXT,
    },
  });
  expect(collector.snapshot().records[1]).not.toHaveProperty("traceparent");
  collector.configure({ ...enabled(), tracing: false });
  expect(h.providers.size).toBe(0);
  expect(
    provider({ community: WORK, operation: "query", priority: "foreground" }),
  ).toBeUndefined();
  expect(collector.snapshot().records).toEqual([]);
  collector.dispose();
  random.mockRestore();
});

it("fails open when trace randomness is unavailable without leaking the failure", () => {
  const { h, collector } = setup();
  collector.configure({ ...enabled(), tracing: true });
  const provider = [...h.providers][0];
  vi.spyOn(crypto, "getRandomValues").mockImplementation(() => {
    throw new Error(TEXT);
  });
  expect(
    provider({ community: WORK, operation: "query", priority: "foreground" }),
  ).toBeUndefined();
  h.send("requests", request());
  expect(collector.snapshot().records).toHaveLength(1);
  expect(collector.snapshot().records[0]).not.toHaveProperty("traceparent");
  expect(JSON.stringify(collector.snapshot())).not.toContain(TEXT);
  collector.dispose();
});

it("bounds its ring and batch, drops export failures without retries, and tears down its clock", async () => {
  const send = vi.fn().mockRejectedValue(new Error(TEXT));
  const { h, collector } = setup({ backend: { send } });
  collector.configure({ ...enabled(), exportEnabled: true, endpoint: TARGET });
  for (let i = 0; i < MAX_RECORDS + 50; i++)
    h.send("requests", request(WORK, i));
  expect(collector.snapshot().records).toHaveLength(MAX_RECORDS);
  expect(collector.snapshot().dropped).toBe(50);
  expect(collector.snapshot().records[0]).toMatchObject({ duration_ms: 50 });
  await collector.flush();
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][1]).toHaveLength(BATCH_SIZE);
  expect(collector.snapshot().records).toHaveLength(MAX_RECORDS - BATCH_SIZE);
  expect(collector.snapshot().dropped).toBe(50 + BATCH_SIZE);
  expect(collector.snapshot().error).toBe("export");
  expect(JSON.stringify(collector.snapshot())).not.toContain(TEXT);
  collector.configure({ ...enabled(), exportEnabled: false });
  await vi.advanceTimersByTimeAsync(FLUSH_MS * 3);
  expect(send).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  collector.dispose();
});

it("does not dispatch or recreate an export timer if opt-out happens during an inspection notification", async () => {
  const send = vi.fn<MetricsBackend["send"]>(async () => {});
  const { h, collector } = setup({ backend: { send } });
  collector.configure({ ...enabled(), exportEnabled: true, endpoint: TARGET });
  const off = collector.subscribe(() => {
    if (collector.snapshot().exporting)
      collector.configure({ ...enabled(), enabled: false });
  });
  h.send("requests", request());
  await vi.advanceTimersByTimeAsync(FLUSH_MS);
  expect(send).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  expect(h.active()).toBe(0);
  expect(collector.snapshot().records).toEqual([]);
  off();
  collector.dispose();
});

it("invalidates an in-flight batch and stale callbacks on opt-out without restoring old data", async () => {
  let finish!: () => void;
  const send = vi.fn<MetricsBackend["send"]>(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const { h, collector } = setup({ backend: { send } });
  collector.configure({
    ...enabled(),
    tracing: true,
    exportEnabled: true,
    endpoint: TARGET,
  });
  h.send("requests", request());
  h.send("search", start());
  h.send("search", query());
  h.send("search", results());
  const stale = [...h.listeners.get("requests")!][0];
  const running = collector.flush();
  const context = send.mock.calls[0]?.[2] as unknown as {
    signal: AbortSignal;
    isEligible(): boolean;
  };
  expect(context.isEligible()).toBe(true);
  collector.configure({ ...enabled(), enabled: false });
  expect(context.signal.aborted).toBe(true);
  expect(context.isEligible()).toBe(false);
  expect(h.active()).toBe(0);
  expect(h.providers.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  const read = vi.fn();
  stale({
    get version() {
      read();
      return 1;
    },
  });
  expect(read).not.toHaveBeenCalled();
  finish();
  await running;
  expect(collector.snapshot().records).toEqual([]);
  expect(collector.snapshot().exported).toBe(0);
  collector.dispose();
});

it("never buffers, previews or sends raw queryText, labels, filter values or host error bodies", async () => {
  const bodies: string[] = [];
  const send = vi.fn(async (_target, records) => {
    bodies.push(JSON.stringify(records));
  });
  const { h, collector } = setup({ backend: { send } });
  collector.configure({ ...enabled(), exportEnabled: true, endpoint: TARGET });
  h.send("search", start());
  h.send(
    "search",
    query(undefined, `from:SECRET_FILTER ${TEXT}`, {
      filters: { from: "SECRET_FILTER", nested: { queryText: TEXT } },
    }),
  );
  h.send("search", results());
  h.send("search", click(undefined, { group: TEXT, label: TEXT, error: TEXT }));
  h.send("search", end());
  const records = collector.snapshot().records;
  expect(records.some((record) => record.type === "search_query")).toBe(true);
  expect(
    records.some(
      (record) => record.type === "search_click" && record.id === EVENT,
    ),
  ).toBe(true);
  const encoded = JSON.stringify(records);
  expect(encoded).not.toContain(TEXT);
  expect(encoded).not.toContain("SECRET_FILTER");
  expect(encoded).not.toContain("queryText");
  expect(encoded).not.toContain("label");
  await collector.flush();
  expect(send).toHaveBeenCalledOnce();
  expect(bodies.join("")).not.toContain(TEXT);
  expect(bodies.join("")).not.toContain("SECRET_FILTER");
  collector.dispose();
  expect(vi.getTimerCount()).toBe(0);
});
