import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createSearchAggregator,
  MAX_SESSION_RECORDS,
  MAX_SESSIONS,
  RELATION_MS,
  SETTLE_MS,
} from "./search.ts";
import { messageMetrics, type MetricsRecord } from "./records.ts";
import {
  click,
  end,
  fakeClock,
  PERSONAL,
  query,
  results,
  sid,
  start,
  TEXT,
  WORK,
} from "./testkit.ts";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(() => vi.useRealTimers());
function setup(level: 1 | 2 = 2) {
  const records: MetricsRecord[] = [];
  const dropped = vi.fn();
  const search = createSearchAggregator({
    level,
    allowed: new Set([WORK]),
    appVersion: "unknown",
    clock: fakeClock,
    emit: (batch) => records.push(...batch),
    dropped,
  });
  return { search, records, dropped };
}

it.each([SETTLE_MS - 1, SETTLE_MS])(
  "requires finished results to remain for 2s or be acted on (%i)",
  async (wait) => {
    const { search, records } = setup();
    search.receive(start());
    search.receive(query());
    search.receive(results());
    await vi.advanceTimersByTimeAsync(wait);
    expect(records).toEqual([]); // Nothing can escape before the navigation-session flag is known.
    search.receive(end());
    const summary = records.find((record) => record.type === "search_session");
    expect(summary).toMatchObject({
      eligible: wait < SETTLE_MS ? 0 : 1,
      eligible_empty: 0,
      eligible_failed: 0,
      eligible_opened: 0,
    });
    expect(
      records.find((record) => record.type === "search_query"),
    ).toMatchObject({ outcome: wait < SETTLE_MS ? "unsettled" : "results" });
    expect(JSON.stringify(records)).not.toContain(TEXT);
    search.dispose();
    expect(vi.getTimerCount()).toBe(0);
  },
);

it.each([
  { level: 1 as const, wait: 500 },
  { level: 1 as const, wait: 2500 },
  { level: 2 as const, wait: 500 },
  { level: 2 as const, wait: 2500 },
])(
  "coalesces host re-evaluations of one query at Level $level after $wait ms",
  async ({ level, wait }) => {
    const { search, records } = setup(level);
    search.receive(start());
    search.receive(query());
    search.receive(results());
    await vi.advanceTimersByTimeAsync(wait);
    search.receive(query(sid(2), TEXT, { attempt: 2 }));
    expect(vi.getTimerCount()).toBe(level === 2 ? 1 : 0); // Raw expiry only; old settle wait is retired.
    search.receive(results(sid(2), { attempt: 2 }));
    search.receive(click(sid(2), { attempt: 2 }));
    search.receive(end());
    expect(
      records.filter((record) => record.type === "search_session"),
    ).toEqual([
      expect.objectContaining({
        queries: 1,
        eligible: 1,
        eligible_opened: 1,
        superseded: 0,
      }),
    ]);
    expect(messageMetrics(records)).toMatchObject({
      eligible: 1,
      opened: 1,
      open_rate: 1,
      session_success: 1,
    });
    const queries = records.filter((record) => record.type === "search_query");
    if (level === 2)
      expect(queries).toEqual([
        expect.objectContaining({
          query_id: sid(2),
          attempt: 2,
          seq: 1,
          relation: "new",
          previous_query_id: null,
        }),
      ]);
    else expect(queries).toEqual([]);
    search.dispose();
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("does not settle a re-evaluation from an old attempt's late result", async () => {
  const { search, records } = setup();
  search.receive(start());
  search.receive(query());
  search.receive(results());
  await vi.advanceTimersByTimeAsync(500);
  search.receive(query(sid(2), TEXT, { attempt: 2 }));
  search.receive(results()); // Late attempt 1 must not mark attempt 2 finished.
  await vi.advanceTimersByTimeAsync(SETTLE_MS);
  search.receive(end());
  expect(
    records.find((record) => record.type === "search_session"),
  ).toMatchObject({ queries: 1, eligible: 0, superseded: 0, unsettled: 1 });
  expect(
    records.find((record) => record.type === "search_query"),
  ).toMatchObject({ attempt: 2, outcome: "unsettled" });
  search.dispose();
});

it("settles an opened message immediately and preserves exact ephemeral joins with bucketed counts", () => {
  const { search, records } = setup();
  search.receive(start());
  search.receive(query(sid(2), TEXT, { attempt: 3 }));
  search.receive(results(sid(2), { attempt: 3 }));
  search.receive(click(sid(2), { attempt: 3, position: 5 }));
  search.receive(end());
  expect(
    records.find((record) => record.type === "search_click"),
  ).toMatchObject({
    session_id: sid(1),
    query_id: sid(2),
    attempt: 3,
    kind: "open",
    position: 5,
    relay_rank: 1,
  });
  expect(
    records.find((record) => record.type === "search_query"),
  ).toMatchObject({ query_id: sid(2), attempt: 3, outcome: "results" });
  expect(
    records.find((record) => record.type === "search_session"),
  ).toMatchObject({
    eligible: 1,
    eligible_opened: 1,
    opens: [{ group: "messages", position: "4-5", count: 1 }],
  });
  search.dispose();
});

it.each(["empty", "failed"] as const)(
  "counts proven %s dispatches but never guesses dispatch for today's unmarked empty host events",
  async (kind) => {
    const { search, records } = setup();
    search.receive(start());
    search.receive(query(sid(2), TEXT, { messageSearch: true }));
    search.receive(
      results(sid(2), {
        outcome: kind === "failed" ? "error" : "ok",
        groups: [],
      }),
    );
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    search.receive(end());
    expect(
      records.find((record) => record.type === "search_session"),
    ).toMatchObject({
      eligible: 1,
      eligible_empty: kind === "empty" ? 1 : 0,
      eligible_failed: kind === "failed" ? 1 : 0,
    });
    expect(
      records.find((record) => record.type === "search_query"),
    ).toMatchObject({ outcome: kind });
    records.length = 0;
    search.receive(start(sid(3)));
    search.receive(query(sid(4), TEXT, { sessionId: sid(3) }));
    search.receive(
      results(sid(4), {
        sessionId: sid(3),
        outcome: kind === "failed" ? "error" : "ok",
        groups: [],
      }),
    );
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    search.receive(end(sid(3)));
    expect(
      records.find((record) => record.type === "search_session"),
    ).toMatchObject({ eligible: 0, eligible_empty: 0, eligible_failed: 0 });
    expect(records.some((record) => record.type === "search_query")).toBe(
      false,
    );
    search.dispose();
  },
);

it("excludes no-query dialogs and flags navigation-only sessions without losing their opens", async () => {
  const { search, records } = setup();
  search.receive(start());
  search.receive(end());
  expect(records).toEqual([]);
  search.receive(start());
  search.receive(
    query(sid(2), "from:me", { filters: { from: "me" }, messageSearch: true }),
  );
  search.receive(end());
  expect(records).toEqual([
    expect.objectContaining({ type: "search_session", eligible: 0 }),
  ]);
  records.length = 0;
  search.receive(start());
  search.receive(query());
  search.receive(results());
  search.receive(query(sid(3), `${TEXT} more`, { messageSearch: true }));
  search.receive(results(sid(3)));
  await vi.advanceTimersByTimeAsync(SETTLE_MS);
  search.receive(
    click(sid(3), {
      kind: "channel",
      eventId: null,
      relayRank: null,
      group: "Channels",
      belowMessages: true,
    }),
  );
  search.receive(end());
  expect(
    records.find((record) => record.type === "search_session"),
  ).toMatchObject({
    navigation_session: true,
    opens: [{ group: "channels", position: "1", count: 1 }],
  });
  expect(
    records.find((record) => record.type === "search_click"),
  ).toMatchObject({ kind: "open", group: "channels", below_messages: true });
  expect(messageMetrics(records)).toMatchObject({
    eligible: 0,
    sessions: 0,
    open_rate: null,
    session_success: null,
  });
  records.length = 0;
  search.receive(start());
  search.receive(query());
  search.receive(results());
  search.receive(
    click(sid(2), {
      kind: "action",
      group: "Pages",
      eventId: null,
      relayRank: null,
      belowMessages: true,
    }),
  );
  search.receive(click());
  search.receive(end());
  expect(
    records.find((record) => record.type === "search_session"),
  ).toMatchObject({
    eligible: 1,
    eligible_opened: 1,
    actions: 1,
    navigation_session: false,
  });
  expect(messageMetrics(records)).toMatchObject({
    eligible: 1,
    opened: 1,
    sessions: 1,
    successful: 1,
    open_rate: 1,
    session_success: 1,
  });
  search.dispose();
});

it("classifies query relations across dialogs for only 30s and never exports filter values", async () => {
  const { search, records } = setup();
  const issue = async (n: number, text: string, filters = {}) => {
    search.receive(start(sid(n)));
    search.receive(
      query(sid(n + 100), text, {
        sessionId: sid(n),
        filters,
        messageSearch: true,
      }),
    );
    search.receive(results(sid(n + 100), { sessionId: sid(n) }));
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    search.receive(end(sid(n)));
  };
  await issue(1, "deploy");
  await issue(2, "deploy production");
  await issue(3, "deploy");
  await issue(4, "again deploy");
  await issue(5, "other words");
  await issue(6, "other words");
  await issue(7, "from:SECRET_FILTER other words", { from: "SECRET_FILTER" });
  const queries = records.filter((record) => record.type === "search_query");
  expect(queries.map((record) => record.relation)).toEqual([
    "new",
    "extends",
    "shortens",
    "edits",
    "new",
    "same",
    "refilter",
  ]);
  expect(queries[1]).toMatchObject({
    previous_query_id: sid(101),
    since_previous: SETTLE_MS,
  });
  expect(JSON.stringify(records)).not.toContain("SECRET_FILTER");
  expect(queries.at(-1)).toMatchObject({ operators: ["from"] });
  await vi.advanceTimersByTimeAsync(RELATION_MS + 1);
  await issue(8, "other words");
  expect(
    records.filter((record) => record.type === "search_query").at(-1),
  ).toMatchObject({
    relation: "new",
    previous_query_id: null,
    since_previous: null,
  });
  search.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it("checks the 30s relation age even when background expiry callbacks are delayed", () => {
  const { search, records } = setup();
  search.receive(start());
  search.receive(query());
  search.receive(results());
  search.receive(click());
  search.receive(end());
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  vi.setSystemTime(RELATION_MS + 1); // Advance the clock without delivering timer callbacks.
  search.receive(start(sid(3)));
  search.receive(query(sid(4), TEXT, { sessionId: sid(3) }));
  search.receive(results(sid(4), { sessionId: sid(3) }));
  search.receive(click(sid(4), { sessionId: sid(3) }));
  search.receive(end(sid(3)));
  expect(
    records.filter((record) => record.type === "search_query").at(-1),
  ).toMatchObject({
    relation: "new",
    previous_query_id: null,
    since_previous: null,
  });
  search.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps Level 1 to counts with no IDs, order, timings or per-query records", async () => {
  const { search, records } = setup(1);
  search.receive(start());
  search.receive(query());
  search.receive(results());
  await vi.advanceTimersByTimeAsync(SETTLE_MS);
  search.receive(click());
  search.receive(end());
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({
    type: "search_session",
    level: 1,
    eligible: 1,
    eligible_opened: 1,
  });
  expect(JSON.stringify(records)).not.toMatch(
    /query_id|session_id|event_count|truncated|duration|since_previous|relay_rank|"seq"/,
  );
  expect(JSON.stringify(records)).not.toContain(TEXT);
  search.dispose();
});

it("rejects personal/conflicting communities and stale query tuples, and drops all raw state on dispose", async () => {
  const { search, records } = setup();
  search.receive(start(sid(1), PERSONAL));
  search.receive(query(sid(2), TEXT, { community: PERSONAL }));
  search.receive(results());
  search.receive(click());
  search.receive(end());
  expect(records).toEqual([]);
  search.receive(start());
  search.receive(query());
  search.receive(results());
  search.receive(start(sid(1), PERSONAL)); // Retire the old identity even when the replacement is denied.
  search.receive(click());
  search.receive(end());
  expect(records).toEqual([]);
  search.receive(start());
  search.receive(query());
  search.receive(results(sid(999)));
  search.receive(click(sid(2), { attempt: 2 }));
  expect(vi.getTimerCount()).toBe(1); // Only the bounded raw-relation expiry, no settle clock.
  search.receive(results());
  expect(vi.getTimerCount()).toBe(2);
  search.dispose();
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(60_000);
  search.receive(end());
  expect(records).toEqual([]);
});

it("preserves bounded session-end reasons without copying arbitrary host strings", () => {
  const { search, records } = setup();
  search.receive(start());
  search.receive(query());
  search.receive(results());
  search.receive(click());
  search.receive({ ...end(), reason: TEXT });
  expect(
    records.find((record) => record.type === "search_session"),
  ).toMatchObject({ reason: "other" });
  expect(JSON.stringify(records)).not.toContain(TEXT);
  search.dispose();
});

it("expires raw relation state after 30s without losing eligibility for a slow response", async () => {
  const { search, records } = setup();
  search.receive(start());
  search.receive(query());
  await vi.advanceTimersByTimeAsync(RELATION_MS + 1);
  expect(vi.getTimerCount()).toBe(0);
  search.receive(results());
  search.receive(click());
  search.receive(end());
  expect(
    records.find((record) => record.type === "search_session"),
  ).toMatchObject({ eligible: 1, eligible_opened: 1 });
  expect(JSON.stringify(records)).not.toContain(TEXT);
  search.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it("bounds simultaneous sessions, linked records, and teardown even under a long query stream", () => {
  const { search, records, dropped } = setup();
  for (let i = 1; i <= MAX_SESSIONS + 3; i++) search.receive(start(sid(i)));
  expect(dropped).toHaveBeenCalledTimes(3);
  search.receive(start());
  for (let i = 0; i < MAX_SESSION_RECORDS + 20; i++) {
    const queryId = sid(100 + i);
    search.receive(query(queryId));
    search.receive(results(queryId));
    search.receive(click(queryId));
  }
  search.receive(end());
  const summary = records.find((record) => record.type === "search_session");
  expect(summary).toMatchObject({
    truncated: true,
    event_count: MAX_SESSION_RECORDS + 1,
  });
  expect(records).toHaveLength(MAX_SESSION_RECORDS + 1);
  expect(JSON.stringify(records)).not.toContain(TEXT);
  search.dispose();
  expect(vi.getTimerCount()).toBe(0);
});
