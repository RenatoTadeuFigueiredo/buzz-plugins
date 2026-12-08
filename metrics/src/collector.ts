import {
  community,
  object,
  oneOf,
  type Own,
  type Telemetry,
  type Topic,
  type TraceContext,
  type TraceRequest,
} from "./contract.ts";
import { DEFAULTS, settings, type Settings } from "./config.ts";
import { clock, createSearchAggregator, type Clock } from "./search.ts";
import {
  freeze,
  projectRequest,
  projectUi,
  type MetricsRecord,
  type RequestCount,
} from "./records.ts";

export const MAX_RECORDS = 200;
export const BATCH_SIZE = 25;
export const FLUSH_MS = 10_000;
export type MetricsBackend = Readonly<{
  send(
    endpoint: string,
    records: readonly MetricsRecord[],
    context: { signal: AbortSignal; isEligible(): boolean },
  ): Promise<void>;
}>;
export type Snapshot = Readonly<{
  config: Settings;
  active: boolean;
  tracing: boolean;
  topics: readonly Topic[];
  records: readonly MetricsRecord[];
  dropped: number;
  exported: number;
  exporting: boolean;
  error: "settings" | "export" | undefined;
}>;
export type CollectorOptions = {
  telemetry?: Telemetry;
  communityReader?: import("./community.ts").CommunityReader;
  own: Own;
  declaredOrigins: readonly string[];
  declaredNip98Origins?: readonly string[];
  backend?: MetricsBackend;
  appVersion?: string;
  clock?: Clock;
};

function trace(): TraceContext | undefined {
  try {
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    if (bytes.slice(0, 16).every((byte) => byte === 0)) bytes[0] = 1;
    if (bytes.slice(16).every((byte) => byte === 0)) bytes[16] = 1;
    const hex = (part: Uint8Array) =>
      [...part].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    // Do not request server sampling. The receiving relay owns its sampler.
    return Object.freeze({
      traceparent: `00-${hex(bytes.slice(0, 16))}-${hex(bytes.slice(16))}-00`,
    });
  } catch {
    return undefined;
  }
}

export function createCollector(options: CollectorOptions) {
  const time = options.clock ?? clock;
  const appVersion =
    options.appVersion && /^[a-zA-Z0-9.+_-]{1,64}$/.test(options.appVersion)
      ? options.appVersion
      : "unknown";
  let config = DEFAULTS,
    allowed = new Set<string>();
  let generation = 0,
    disposed = false,
    tracing = false,
    exporting = false;
  let dropped = 0,
    exported = 0;
  let error: Snapshot["error"];
  const queue: MetricsRecord[] = [];
  const counts = new Map<string, RequestCount>();
  const issuedTraces = new Map<string, string>();
  const topics = new Set<Topic>();
  const listeners = new Set<() => void>();
  let stops: (() => void)[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: AbortController | undefined;
  let search: ReturnType<typeof createSearchAggregator> | undefined;
  let searchStop: (() => void) | undefined;
  let searchOrigin: string | undefined;
  let searchGeneration = 0;
  let state: Snapshot = Object.freeze({
    config,
    active: false,
    tracing: false,
    topics: Object.freeze([]),
    records: Object.freeze([]),
    dropped: 0,
    exported: 0,
    exporting: false,
    error: undefined,
  });
  const publish = () => {
    state = Object.freeze({
      config,
      active: topics.size > 0,
      tracing,
      topics: Object.freeze([...topics]),
      records: Object.freeze([
        ...queue,
        ...[...counts.values()].sort((a, b) =>
          `${a.operation}/${a.outcome}`.localeCompare(
            `${b.operation}/${b.outcome}`,
          ),
        ),
      ]),
      dropped,
      exported,
      exporting,
      error,
    });
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        /* Inspection cannot break collection. */
      }
    }
  };
  const room = () => {
    while (queue.length + counts.size >= MAX_RECORDS) {
      if (queue.length) queue.shift();
      else {
        const first = counts.keys().next().value;
        if (first !== undefined) counts.delete(first);
      }
      dropped++;
    }
  };
  const enqueue = (records: readonly MetricsRecord[]) => {
    for (const record of records) {
      room();
      queue.push(record);
    }
    publish();
  };
  const stopSearch = () => {
    searchGeneration++;
    const off = searchStop;
    searchStop = undefined;
    try {
      off?.();
    } catch {
      /* Old-host teardown still fails closed. */
    }
    search?.dispose();
    search = undefined;
    searchOrigin = undefined;
    topics.delete("search");
  };
  const stop = () => {
    generation++;
    stopSearch();
    if (timer !== undefined) time.clear(timer);
    timer = undefined;
    pending?.abort();
    pending = undefined;
    exporting = false;
    const owned = stops;
    stops = [];
    for (const dispose of owned) {
      try {
        dispose();
      } catch {
        /* Fail closed even on old hosts. */
      }
    }
    topics.clear();
    tracing = false;
    queue.length = 0;
    counts.clear();
    issuedTraces.clear();
  };
  const flush = async () => {
    if (
      disposed ||
      !config.enabled ||
      !config.exportEnabled ||
      !options.backend ||
      exporting
    )
      return;
    // Counts have no individual event order or timing. Materialize only their
    // bounded, projected aggregates, never raw request events.
    const aggregated = [...counts.values()].sort((a, b) =>
      `${a.operation}/${a.outcome}`.localeCompare(
        `${b.operation}/${b.outcome}`,
      ),
    );
    counts.clear();
    for (const record of aggregated) queue.push(record);
    if (!queue.length) return;
    const epoch = generation;
    const batch = Object.freeze(queue.splice(0, BATCH_SIZE));
    const controller = new AbortController();
    pending = controller;
    const target = config.endpoint;
    const eligible = () =>
      !disposed &&
      config.enabled &&
      config.exportEnabled &&
      generation === epoch &&
      !controller.signal.aborted;
    exporting = true;
    error = undefined;
    publish();
    try {
      if (!eligible()) return;
      await options.backend.send(target, batch, {
        signal: controller.signal,
        isEligible: eligible,
      });
      if (eligible()) exported += batch.length;
    } catch {
      if (eligible()) {
        dropped += batch.length;
        error = "export";
      }
    } finally {
      // Never restore records or publish an old completion after opt-out/reload.
      if (generation === epoch && !disposed) {
        exporting = false;
        pending = undefined;
        publish();
      }
    }
  };
  const start = () => {
    if (!config.enabled || !options.telemetry || !allowed.size) return;
    const epoch = generation;
    const receive = (topic: Topic, raw: unknown) => {
      if (disposed || !config.enabled || generation !== epoch) return;
      try {
        if (topic === "search") search?.receive(raw);
        else if (topic === "ui") {
          const record = projectUi(raw, allowed, appVersion);
          if (record && config.level === 2) enqueue([record]);
        } else {
          const value = object(raw),
            context = object(value?.traceContext);
          const parent =
            typeof context?.traceparent === "string" &&
            issuedTraces.get(context.traceparent) ===
              community(value?.community)
              ? context.traceparent
              : undefined;
          if (parent) issuedTraces.delete(parent);
          const record = projectRequest(raw, allowed, appVersion, parent);
          if (record) {
            if (config.level === 2) enqueue([record]);
            else {
              const key = `${record.operation}/${record.outcome}`;
              const old = counts.get(key);
              if (!old) room();
              counts.set(
                key,
                freeze({
                  schema: 1,
                  type: "request_count",
                  level: 1,
                  app_version: appVersion,
                  operation: record.operation,
                  outcome: record.outcome,
                  count: Math.min(1_000_000_000, (old?.count ?? 0) + 1),
                }),
              );
            }
          }
        }
        publish();
      } catch {
        dropped++;
        publish();
      }
    };
    for (const topic of ["requests", "ui"] as const) {
      try {
        stops.push(
          options.own(() =>
            options.telemetry!.subscribe(topic, (event) =>
              receive(topic, event),
            ),
          ),
        );
        topics.add(topic);
      } catch {
        /* Missing/newer topics do not prevent supported collection. */
      }
    }
    // Registering a search observer itself enables host join fields. Admit
    // that observer only while the ready selected community is allowlisted.
    const syncSearch = () => {
      if (disposed || !config.enabled || generation !== epoch) return;
      let origin: string | undefined;
      try {
        origin = community(options.communityReader?.current());
      } catch {
        /* Unknown scope is not consent. */
      }
      if (!origin || !allowed.has(origin)) {
        stopSearch();
        publish();
        return;
      }
      if (searchOrigin === origin) return;
      stopSearch();
      searchOrigin = origin;
      const searchEpoch = searchGeneration;
      search = createSearchAggregator({
        level: config.level,
        allowed,
        appVersion,
        clock: time,
        emit: enqueue,
        dropped: () => {
          dropped++;
        },
      });
      try {
        searchStop = options.own(() =>
          options.telemetry!.subscribe("search", (event) => {
            if (searchGeneration === searchEpoch) receive("search", event);
          }),
        );
        topics.add("search");
      } catch {
        search.dispose();
        search = undefined;
      }
      publish();
    };
    if (options.communityReader) {
      try {
        stops.push(
          options.own(() => options.communityReader!.subscribe(syncSearch)),
        );
        syncSearch();
      } catch {
        stopSearch();
      }
    }
    if (config.tracing && options.telemetry.registerTraceContextProvider) {
      try {
        stops.push(
          options.own(() =>
            options.telemetry!.registerTraceContextProvider!(
              (request: TraceRequest) => {
                if (
                  disposed ||
                  generation !== epoch ||
                  !config.enabled ||
                  !config.tracing
                )
                  return;
                const origin = community(request.community);
                if (
                  !origin ||
                  !allowed.has(origin) ||
                  !oneOf(request.operation, [
                    "query",
                    "search",
                    "publish",
                    "auth",
                    "media",
                    "other",
                  ] as const) ||
                  !oneOf(request.priority, [
                    "foreground",
                    "background",
                  ] as const)
                )
                  return;
                const context = trace();
                if (context) {
                  if (issuedTraces.size >= MAX_RECORDS) {
                    const first = issuedTraces.keys().next().value;
                    if (first) issuedTraces.delete(first);
                  }
                  issuedTraces.set(context.traceparent, origin);
                }
                return context;
              },
            ),
          ),
        );
        tracing = true;
      } catch {
        /* Optional context provider fails open. */
      }
    }
    if (config.exportEnabled && options.backend) {
      const schedule = () => {
        if (
          disposed ||
          generation !== epoch ||
          !config.enabled ||
          !config.exportEnabled
        )
          return;
        timer = time.set(() => {
          if (disposed || generation !== epoch || !config.enabled) return;
          void flush();
          schedule();
        }, FLUSH_MS);
      };
      schedule();
    }
  };
  return {
    snapshot: () => state,
    subscribe(listener: () => void) {
      if (disposed) return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    configure(input: Settings): boolean {
      if (disposed) return false;
      let next: Settings | undefined;
      try {
        next = settings(input, options.declaredOrigins, options.declaredNip98Origins);
      } catch {
        /* Bad UI/config input is not consent. */
      }
      if (!next) {
        // A malformed privacy change must not leave the previous collection,
        // trace provider or export target running behind an error message.
        stop();
        config = DEFAULTS;
        allowed = new Set();
        error = "settings";
        publish();
        return false;
      }
      stop();
      config = next;
      allowed = new Set(next.communities);
      dropped = 0;
      exported = 0;
      error = undefined;
      start();
      publish();
      return true;
    },
    flush,
    clear() {
      if (disposed) return;
      stop();
      start();
      publish();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stop();
      config = DEFAULTS;
      publish();
      listeners.clear();
    },
  };
}
export type Collector = ReturnType<typeof createCollector>;
