import { vi } from "vitest";
import type {
  Telemetry,
  Topic,
  TraceContext,
  TraceRequest,
} from "./contract.ts";
import type { Clock } from "./search.ts";
import type { Settings } from "./config.ts";

export const WORK = "https://work.example";
export const PERSONAL = "https://personal.example";
export const ORIGINS = ["https://metrics.example"];
export const TARGET = "https://metrics.example/ingest";
export const TEXT = "sensitive query text must never leave private memory";
export const EVENT = "a".repeat(64);
export const sid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const fakeClock: Clock = {
  now: () => Date.now(),
  set: (run, ms) => setTimeout(run, ms),
  clear: (timer) => clearTimeout(timer),
};
export const enabled = (level: 1 | 2 = 2): Settings => ({
  enabled: true,
  level,
  communities: [WORK],
  tracing: false,
  exportEnabled: false,
  endpoint: "",
});
export const request = (community = WORK, durationMs = 12) => ({
  version: 1,
  type: "request",
  community,
  operation: "search",
  priority: "background",
  durationMs,
  bytes: 42,
  outcome: "ok",
  queryText: TEXT,
  url: TEXT,
  error: TEXT,
  filters: { secret: TEXT },
  traceContext: { correlationId: TEXT },
});
export function selection(initial: string | undefined = WORK) {
  let origin: string | undefined = initial;
  const listeners = new Set<() => void>();
  const current = vi.fn(() => origin);
  return {
    reader: {
      current,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    current,
    listeners,
    select(next: string | undefined) {
      origin = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

export function host(
  supported: readonly Topic[] = ["requests", "ui", "search"],
) {
  const listeners = new Map<Topic, Set<(event: unknown) => void>>();
  const providers = new Set<
    (request: TraceRequest) => TraceContext | undefined
  >();
  const subscribe = vi.fn(
    (topic: Topic, listener: (event: unknown) => void) => {
      if (!supported.includes(topic)) throw new Error("unsupported");
      const entries = listeners.get(topic) ?? new Set();
      listeners.set(topic, entries);
      entries.add(listener);
      return () => {
        entries.delete(listener);
      };
    },
  );
  const telemetry: Telemetry = {
    subscribe,
    registerTraceContextProvider: (provider) => {
      providers.add(provider);
      return () => {
        providers.delete(provider);
      };
    },
  };
  return {
    telemetry,
    subscribe,
    listeners,
    providers,
    send(topic: Topic, event: unknown) {
      for (const listener of [...(listeners.get(topic) ?? [])]) listener(event);
    },
    active() {
      return [...listeners.values()].reduce(
        (sum, entries) => sum + entries.size,
        0,
      );
    },
  };
}
export function start(session = sid(1), community = WORK) {
  return {
    version: 1,
    type: "sessionStart",
    sessionId: session,
    community,
    scope: "global",
  };
}
export function query(queryId = sid(2), queryText = TEXT, extras = {}) {
  return {
    version: 1,
    type: "queryIssued",
    sessionId: sid(1),
    queryId,
    attempt: 1,
    community: WORK,
    scope: "global",
    queryText,
    filters: {},
    sort: "relevance",
    ...extras,
  };
}
export function results(queryId = sid(2), extras = {}) {
  return {
    version: 1,
    type: "resultsUpdated",
    sessionId: sid(1),
    queryId,
    attempt: 1,
    outcome: "ok",
    durationMs: 42,
    groups: [
      {
        group: "Messages",
        results: [
          {
            key: EVENT,
            kind: "message",
            eventId: EVENT,
            relayRank: 1,
            source: "relay",
            label: TEXT,
          },
        ],
      },
    ],
    ...extras,
  };
}
export function click(queryId = sid(2), extras = {}) {
  return {
    version: 1,
    type: "resultActivated",
    sessionId: sid(1),
    queryId,
    attempt: 1,
    kind: "message",
    group: "Messages",
    position: 1,
    belowMessages: false,
    eventId: EVENT,
    relayRank: 1,
    source: "relay",
    label: TEXT,
    queryText: TEXT,
    ...extras,
  };
}
export function end(sessionId = sid(1)) {
  return {
    version: 1,
    type: "sessionEnd",
    sessionId,
    reason: "closed",
    queryText: TEXT,
  };
}
