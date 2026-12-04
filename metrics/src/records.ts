import { community, count, object, oneOf } from "./contract.ts";

export const GROUPS = [
  "messages",
  "channels",
  "people",
  "agents",
  "chats",
  "direct_messages",
  "pages",
  "recents",
  "unread",
  "settings",
  "plugins",
  "other",
] as const;
export type Group = (typeof GROUPS)[number];
export const BUCKETS = ["1", "2", "3", "4-5", "6-10", "11+"] as const;
export type Bucket = (typeof BUCKETS)[number];
export type Scope = "global" | "conversation";
export type Outcome =
  | "results"
  | "empty"
  | "failed"
  | "superseded"
  | "unsettled";
export type Relation =
  | "extends"
  | "shortens"
  | "edits"
  | "new"
  | "same"
  | "refilter";
export const OPERATORS = [
  "from",
  "in",
  "after",
  "before",
  "on",
  "during",
] as const;
export type Operator = (typeof OPERATORS)[number];
export type Shape = Readonly<{
  char_count: number;
  word_count: number;
  quoted: boolean;
  has_url: boolean;
  operators: readonly Operator[];
}>;
type Base = Readonly<{ schema: 1; app_version: string }>;
export type RequestRecord = Base &
  Readonly<{
    type: "request";
    level: 2;
    community: string;
    operation: string;
    priority: "foreground" | "background";
    duration_ms: number;
    bytes: number;
    outcome: string;
    traceparent?: string;
  }>;
export type RequestCount = Base &
  Readonly<{
    type: "request_count";
    level: 1;
    operation: string;
    outcome: string;
    count: number;
  }>;
export type UiRecord = Base &
  Readonly<{
    type: "ui";
    level: 2;
    community: string;
    operation: "channel_open_to_visible_rows";
    trigger: "click" | "keyboard";
    duration_ms: number;
    outcome: "ok" | "empty" | "error";
  }>;
export type OpenCount = Readonly<{
  group: Group;
  position: Bucket;
  count: number;
}>;
export type SessionRecord = Base &
  Readonly<{
    type: "search_session";
    level: 1 | 2;
    session_id?: string;
    eligible: number;
    eligible_empty: number;
    eligible_failed: number;
    eligible_opened: number;
    navigation_session: boolean;
    reason:
      | "closed"
      | "scope_changed"
      | "disposed"
      | "subscribers_changed"
      | "other";
    opens: readonly OpenCount[];
    event_count?: number;
    truncated?: boolean;
    queries: number;
    superseded: number;
    unsettled: number;
    actions: number;
  }>;
export type QueryRecord = Base &
  Shape &
  Readonly<{
    type: "search_query";
    level: 2;
    session_id: string;
    seq: number;
    query_id: string;
    attempt: number;
    scope: Scope;
    outcome: Outcome;
    relation: Relation;
    since_previous: number | null;
    previous_query_id: string | null;
  }>;
export type ClickRecord = Base &
  Readonly<{
    type: "search_click";
    level: 2;
    session_id: string;
    seq: number;
    query_id: string;
    attempt: number;
    kind: "open" | "action";
    group: Group;
    position: number;
    id?: string;
    relay_rank?: number;
    below_messages?: boolean;
    source?: "relay" | "device" | "local" | "unknown";
  }>;
export type MetricsRecord =
  | RequestRecord
  | RequestCount
  | UiRecord
  | SessionRecord
  | QueryRecord
  | ClickRecord;

export function messageMetrics(records: readonly MetricsRecord[]) {
  let eligible = 0,
    opened = 0,
    sessions = 0,
    successful = 0;
  for (const record of records) {
    if (
      record.type !== "search_session" ||
      record.navigation_session ||
      record.eligible === 0
    )
      continue;
    eligible += record.eligible;
    opened += record.eligible_opened;
    sessions++;
    if (record.eligible_opened > 0) successful++;
  }
  return Object.freeze({
    eligible,
    opened,
    sessions,
    successful,
    open_rate: eligible ? opened / eligible : null,
    session_success: sessions ? successful / sessions : null,
  });
}

export function uuid(value: unknown): string | undefined {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
    ? value
    : undefined;
}
export function eventId(value: unknown): string | undefined {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value)
    ? value
    : undefined;
}
export function positive(value: unknown, max = 10_000): number | undefined {
  const n = count(value, max);
  return n !== undefined && n >= 1 && n === value ? n : undefined;
}
export function group(value: unknown): Group {
  switch (value) {
    case "Messages":
      return "messages";
    case "Channels":
      return "channels";
    case "People":
      return "people";
    case "Agents":
      return "agents";
    case "Chats":
      return "chats";
    case "Direct messages":
      return "direct_messages";
    case "Pages":
      return "pages";
    case "Recents":
      return "recents";
    case "Unread":
      return "unread";
    case "Settings":
      return "settings";
    case "Plugins":
      return "plugins";
    default:
      return "other";
  }
}
export function bucket(position: number): Bucket {
  return position <= 3
    ? (String(position) as Bucket)
    : position <= 5
      ? "4-5"
      : position <= 10
        ? "6-10"
        : "11+";
}
export function freeze<T extends MetricsRecord>(record: T): T {
  return Object.freeze(record);
}

/** No raw payload object or arbitrary string is ever copied to a record. */
export function projectRequest(
  raw: unknown,
  allowed: ReadonlySet<string>,
  appVersion: string,
  ownedTrace?: string,
): RequestRecord | undefined {
  const value = object(raw);
  if (value?.version !== 1 || value.type !== "request") return;
  const origin = community(value.community);
  if (!origin || !allowed.has(origin)) return;
  const operation = oneOf(value.operation, [
    "query",
    "search",
    "publish",
    "auth",
    "media",
    "other",
  ] as const);
  const priority = oneOf(value.priority, ["foreground", "background"] as const);
  const outcome = oneOf(value.outcome, [
    "ok",
    "timeout",
    "rate_limited",
    "http_5xx",
    "aborted",
    "network",
  ] as const);
  const duration = count(value.durationMs, 3_600_000),
    bytes = count(value.bytes);
  if (
    !operation ||
    !priority ||
    !outcome ||
    duration === undefined ||
    bytes === undefined
  )
    return;
  return freeze({
    schema: 1,
    type: "request",
    level: 2,
    app_version: appVersion,
    community: origin,
    operation,
    priority,
    duration_ms: duration,
    bytes,
    outcome,
    ...(ownedTrace ? { traceparent: ownedTrace } : {}),
  });
}
export function projectUi(
  raw: unknown,
  allowed: ReadonlySet<string>,
  appVersion: string,
): UiRecord | undefined {
  const value = object(raw);
  if (value?.version !== 1 || value.type !== "uiTiming") return;
  // Current host v1 lacks this authority. Never guess from selected community.
  const origin = community(value.community);
  if (
    !origin ||
    !allowed.has(origin) ||
    value.operation !== "channel_open_to_visible_rows"
  )
    return;
  const trigger = oneOf(value.trigger, ["click", "keyboard"] as const);
  const outcome = oneOf(value.outcome, ["ok", "empty", "error"] as const);
  const duration = count(value.durationMs, 3_600_000);
  if (!trigger || !outcome || duration === undefined) return;
  return freeze({
    schema: 1,
    type: "ui",
    level: 2,
    app_version: appVersion,
    community: origin,
    operation: "channel_open_to_visible_rows",
    trigger,
    outcome,
    duration_ms: duration,
  });
}

/** Only short-lived aggregation state may hold body/signature. Shape is safe. */
export function queryParts(
  text: string,
  rawFilters: unknown,
): { body: string; signature: string; shape: Shape } {
  const filters = object(rawFilters) ?? {};
  const values = ["from", "in", "since", "until", "channelId"].map((key) => {
    const value = filters[key];
    return typeof value === "string"
      ? value.slice(0, 256)
      : typeof value === "number" && Number.isFinite(value)
        ? value
        : null;
  });
  const names = new Set<Operator>();
  const body = text
    .replace(
      /(?:^|\s)(from|in|after|before|on|during):(?:"[^"\n]*"|\S+)/gi,
      (whole, name: string) => {
        const operator = name.toLowerCase() as Operator;
        const accepted =
          operator === "from"
            ? values[0] !== null
            : operator === "in"
              ? values[1] !== null
              : operator === "after"
                ? values[2] !== null
                : values[3] !== null;
        if (!accepted) return whole;
        names.add(operator);
        return " ";
      },
    )
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
  const words = body.match(/[\p{L}\p{N}_-]+/gu) ?? [];
  return {
    body,
    signature: JSON.stringify(values),
    shape: Object.freeze({
      char_count: body.length,
      word_count: words.length,
      quoted: /"/.test(body),
      has_url: /https?:\/\/|www\./i.test(body),
      operators: Object.freeze(OPERATORS.filter((name) => names.has(name))),
    }),
  };
}
export function relation(
  previous: { body: string; signature: string } | undefined,
  current: { body: string; signature: string },
): Relation {
  if (!previous) return "new";
  if (previous.body === current.body)
    return previous.signature === current.signature ? "same" : "refilter";
  if (previous.body && current.body.startsWith(previous.body)) return "extends";
  if (current.body && previous.body.startsWith(current.body)) return "shortens";
  const old = new Set(previous.body.match(/[\p{L}\p{N}_-]+/gu) ?? []);
  return (current.body.match(/[\p{L}\p{N}_-]+/gu) ?? []).some((word) =>
    old.has(word),
  )
    ? "edits"
    : "new";
}
