import { community, object, oneOf } from "./contract.ts";
import {
  bucket,
  eventId,
  freeze,
  group,
  positive,
  queryParts,
  relation,
  uuid,
  type ClickRecord,
  type MetricsRecord,
  type OpenCount,
  type Outcome,
  type QueryRecord,
  type Relation,
  type Scope,
  type Shape,
} from "./records.ts";

export const SETTLE_MS = 2_000;
export const RELATION_MS = 30_000;
export const MAX_SESSIONS = 8;
export const MAX_SESSION_RECORDS = 64;
type Timer = ReturnType<typeof setTimeout>;
export type Clock = {
  now(): number;
  set(run: () => void, ms: number): Timer;
  clear(timer: Timer): void;
};
export const clock: Clock = {
  now: () => performance.now(),
  set: (run, ms) => setTimeout(run, ms),
  clear: (timer) => clearTimeout(timer),
};
type Query = {
  id: string;
  attempt: number;
  seq: number;
  scope: Scope;
  body: string;
  signature: string;
  hasText: boolean;
  rawTimer?: Timer;
  shape: Shape;
  at: number;
  eligible: boolean;
  finished: boolean;
  settled: boolean;
  opened: boolean;
  status: "results" | "empty" | "failed";
  relation: Relation;
  since: number | null;
  previous: string | null;
  timer?: Timer;
};
type Session = {
  id: string;
  community: string;
  scope: Scope;
  query?: Query;
  records: MetricsRecord[];
  opens: Map<string, OpenCount>;
  messageOpens: number;
  otherOpens: number;
  actions: number;
  queries: number;
  eligible: number;
  empty: number;
  failed: number;
  opened: number;
  superseded: number;
  unsettled: number;
  sawText: boolean;
  truncated: boolean;
};
type Previous = {
  body: string;
  signature: string;
  id: string;
  at: number;
  timer: Timer;
};
export type SearchOptions = {
  level: 1 | 2;
  allowed: ReadonlySet<string>;
  appVersion: string;
  emit(records: readonly MetricsRecord[]): void;
  dropped(): void;
  clock?: Clock;
};

/** Raw text exists ONLY in private current/previous query state, never records.
 * Sessions wait until close so navigation-only sessions can be marked before
 * their summary is exported; consumers exclude that flag from message rates. */
export function createSearchAggregator(options: SearchOptions) {
  const time = options.clock ?? clock;
  const sessions = new Map<string, Session>();
  const previous = new Map<string, Previous>();
  let disposed = false;
  const clearQuery = (query: Query | undefined) => {
    if (query?.timer !== undefined) time.clear(query.timer);
    if (query) query.timer = undefined;
  };
  const clearSession = (session: Session) => {
    clearQuery(session.query);
    if (session.query?.rawTimer !== undefined)
      time.clear(session.query.rawTimer);
    if (session.query) {
      session.query.body = "";
      session.query.signature = "";
    }
    session.query = undefined;
    session.records.length = 0;
    session.opens.clear();
  };
  const add = (session: Session, record: MetricsRecord) => {
    if (session.records.length >= MAX_SESSION_RECORDS) {
      session.truncated = true;
      options.dropped();
      return;
    }
    session.records.push(record);
  };
  const settle = (session: Session, query: Query) => {
    if (
      disposed ||
      sessions.get(session.id) !== session ||
      session.query !== query ||
      !query.eligible ||
      !query.finished
    )
      return;
    clearQuery(query);
    query.settled = true;
  };
  const endQuery = (session: Session, replaced: boolean) => {
    const query = session.query;
    if (!query) return;
    clearQuery(query);
    if (query.rawTimer !== undefined) time.clear(query.rawTimer);
    query.rawTimer = undefined;
    const outcome: Outcome = query.settled
      ? query.status
      : replaced
        ? "superseded"
        : "unsettled";
    if (query.eligible) {
      if (query.settled) {
        session.eligible++;
        if (outcome === "empty") session.empty++;
        if (outcome === "failed") session.failed++;
        if (query.opened) session.opened++;
      } else if (replaced) session.superseded++;
      else session.unsettled++;
      if (options.level === 2) {
        const record: QueryRecord = freeze({
          schema: 1,
          type: "search_query",
          level: 2,
          app_version: options.appVersion,
          session_id: session.id,
          seq: query.seq,
          query_id: query.id,
          attempt: query.attempt,
          scope: query.scope,
          outcome,
          relation: query.relation,
          since_previous: query.since,
          previous_query_id: query.previous,
          char_count: query.shape.char_count,
          word_count: query.shape.word_count,
          quoted: query.shape.quoted,
          has_url: query.shape.has_url,
          operators: query.shape.operators,
        });
        add(session, record);
        const old = previous.get(session.community);
        if (old) {
          time.clear(old.timer);
          previous.delete(session.community);
        }
        const remaining = RELATION_MS - (time.now() - query.at);
        if (remaining > 0) {
          const origin = session.community;
          const entry: Previous = {
            body: query.body,
            signature: query.signature,
            id: query.id,
            at: query.at,
            timer: time.set(() => {
              if (previous.get(origin) === entry) previous.delete(origin);
            }, remaining),
          };
          previous.set(origin, entry);
        }
      }
    }
    query.body = "";
    query.signature = "";
    session.query = undefined; // Drop this raw body/signature even for rejected or unknown queries.
  };
  const endSession = (
    session: Session,
    reason:
      | "closed"
      | "scope_changed"
      | "disposed"
      | "subscribers_changed"
      | "other",
  ) => {
    endQuery(session, false);
    sessions.delete(session.id);
    // Level 1 sends nothing for a dialog with no typed query. Linked mode can
    // retain actual navigation opens, but never an unused empty dialog.
    if (
      !session.sawText &&
      (options.level === 1 ||
        !(session.otherOpens || session.messageOpens || session.actions))
    ) {
      clearSession(session);
      return;
    }
    const navigation = session.otherOpens > 0 && session.messageOpens === 0;
    const opens = Object.freeze(
      [...session.opens.values()].sort(
        (a, b) =>
          a.group.localeCompare(b.group) ||
          a.position.localeCompare(b.position),
      ),
    );
    const summary = freeze({
      schema: 1 as const,
      type: "search_session" as const,
      level: options.level,
      app_version: options.appVersion,
      ...(options.level === 2
        ? {
            session_id: session.id,
            event_count: session.records.length + 1,
            truncated: session.truncated,
          }
        : {}),
      eligible: session.eligible,
      eligible_empty: session.empty,
      eligible_failed: session.failed,
      eligible_opened: session.opened,
      navigation_session: navigation,
      reason,
      opens,
      queries: session.queries,
      superseded: session.superseded,
      unsettled: session.unsettled,
      actions: session.actions,
    });
    options.emit(Object.freeze([...session.records, summary]));
    clearSession(session);
  };
  const matchingQuery = (session: Session, value: Record<string, unknown>) => {
    const query = session.query;
    return query &&
      query.id === value.queryId &&
      query.attempt === value.attempt
      ? query
      : undefined;
  };
  return {
    receive(raw: unknown) {
      if (disposed) return;
      const value = object(raw);
      if (value?.version !== 1) return;
      const sessionId = uuid(value.sessionId);
      if (!sessionId) return;
      if (value.type === "sessionStart") {
        const old = sessions.get(sessionId);
        if (old) {
          clearSession(old);
          sessions.delete(sessionId);
        }
        const origin = community(value.community),
          scope = oneOf(value.scope, ["global", "conversation"] as const);
        if (!origin || !scope || !options.allowed.has(origin)) return;
        if (sessions.size >= MAX_SESSIONS) {
          const first = sessions.values().next().value as Session | undefined;
          if (first) {
            clearSession(first);
            sessions.delete(first.id);
            options.dropped();
          }
        }
        sessions.set(sessionId, {
          id: sessionId,
          community: origin,
          scope,
          records: [],
          opens: new Map(),
          messageOpens: 0,
          otherOpens: 0,
          actions: 0,
          queries: 0,
          eligible: 0,
          empty: 0,
          failed: 0,
          opened: 0,
          superseded: 0,
          unsettled: 0,
          sawText: false,
          truncated: false,
        });
        return;
      }
      const session = sessions.get(sessionId);
      if (!session) return;
      if (value.type === "queryIssued") {
        const origin = community(value.community),
          scope = oneOf(value.scope, ["global", "conversation"] as const);
        const queryId = uuid(value.queryId),
          attempt = positive(value.attempt);
        if (
          origin !== session.community ||
          !scope ||
          !queryId ||
          !attempt ||
          typeof value.queryText !== "string" ||
          value.queryText.length > 4096
        ) {
          clearSession(session);
          sessions.delete(sessionId);
          options.dropped();
          return;
        }
        const active = session.query;
        if (active?.id === queryId) {
          // Host retries/name-authority/capability re-evaluations advance the
          // attempt, not the logical query or denominator. Keep prior settled
          // eligibility/opened evidence; restart unfinished-result waiting.
          if (attempt <= active.attempt || scope !== active.scope) return;
          clearQuery(active);
          active.attempt = attempt;
          active.finished = false;
          active.eligible ||= active.hasText && value.messageSearch === true;
          return;
        }
        endQuery(session, true);
        const parts = queryParts(value.queryText, value.filters);
        const now = time.now(),
          last = previous.get(origin);
        const related = last && now - last.at <= RELATION_MS ? last : undefined;
        session.queries = Math.min(1_000_000, session.queries + 1);
        session.sawText ||= !!value.queryText.trim();
        session.query = {
          id: queryId,
          attempt,
          seq: session.queries,
          scope,
          body: options.level === 2 ? parts.body : "",
          signature: options.level === 2 ? parts.signature : "",
          hasText: !!parts.body,
          shape: parts.shape,
          at: now,
          // Optional forward-compatible evidence. Today's host lacks this flag;
          // relay-ranked rows below positively establish dispatch instead.
          eligible: !!parts.body && value.messageSearch === true,
          finished: false,
          settled: false,
          opened: false,
          status: "empty",
          relation: relation(related, parts),
          since: related ? Math.max(0, Math.round(now - related.at)) : null,
          previous: related?.id ?? null,
        };
        const current = session.query;
        if (options.level === 2)
          current.rawTimer = time.set(() => {
            current.body = "";
            current.signature = "";
            current.rawTimer = undefined;
          }, RELATION_MS);
        return;
      }
      if (value.type === "sessionEnd") {
        endSession(
          session,
          oneOf(value.reason, [
            "closed",
            "scope_changed",
            "disposed",
            "subscribers_changed",
          ] as const) ?? "other",
        );
        return;
      }
      const query = matchingQuery(session, value);
      if (!query) return;
      if (value.type === "resultsUpdated") {
        const outcome = oneOf(value.outcome, [
          "loading",
          "ok",
          "error",
          "offline",
        ] as const);
        if (
          !outcome ||
          !Array.isArray(value.groups) ||
          value.groups.length > 32
        )
          return;
        let messages = false,
          relay = false;
        for (const rawGroup of value.groups) {
          const entry = object(rawGroup);
          if (!Array.isArray(entry?.results) || entry.results.length > 1000)
            continue;
          for (const rawRow of entry.results) {
            const row = object(rawRow);
            if (row?.kind !== "message" || !eventId(row.eventId)) continue;
            messages = true;
            if (
              (row.source === "relay" || row.source === "device") &&
              positive(row.relayRank)
            )
              relay = true;
          }
        }
        query.eligible ||= query.hasText && relay;
        if (outcome === "ok" || outcome === "error") {
          query.finished = true;
          query.status =
            outcome === "error" ? "failed" : messages ? "results" : "empty";
          if (query.eligible && !query.settled) {
            clearQuery(query);
            query.timer = time.set(() => settle(session, query), SETTLE_MS);
          }
        } else if (!query.settled) {
          query.finished = false;
          clearQuery(query);
        }
        return;
      }
      if (value.type === "resultActivated") {
        const kind = oneOf(value.kind, [
          "message",
          "channel",
          "person",
          "agent",
          "chat",
          "page",
          "plugin",
          "action",
          "other",
        ] as const);
        const position = positive(value.position);
        if (!kind || !position) return;
        const message = kind === "message",
          action = kind === "action" || kind === "other";
        const openedId = message ? eventId(value.eventId) : undefined;
        if (message && !openedId) return;
        if (!message && typeof value.belowMessages !== "boolean") return;
        const mapped = group(value.group),
          rank = positive(value.relayRank),
          source = oneOf(value.source, [
            "relay",
            "device",
            "local",
            "unknown",
          ] as const);
        if (action) session.actions++;
        else {
          if (message) {
            session.messageOpens++;
            query.opened = true;
            query.finished = true;
            query.status = "results";
            query.eligible ||=
              query.hasText &&
              !!rank &&
              (source === "relay" || source === "device");
          } else session.otherOpens++;
          const key = `${mapped}/${bucket(position)}`,
            old = session.opens.get(key);
          session.opens.set(
            key,
            Object.freeze({
              group: mapped,
              position: bucket(position),
              count: Math.min(1_000_000, (old?.count ?? 0) + 1),
            }),
          );
        }
        settle(session, query); // Acting on a finished result settles without waiting.
        if (options.level === 2) {
          const click: ClickRecord = freeze({
            schema: 1,
            type: "search_click",
            level: 2,
            app_version: options.appVersion,
            session_id: session.id,
            seq: query.seq,
            query_id: query.id,
            attempt: query.attempt,
            kind: action ? "action" : "open",
            group: mapped,
            position,
            ...(message
              ? { id: openedId, ...(rank ? { relay_rank: rank } : {}) }
              : { below_messages: value.belowMessages as boolean }),
            ...(source ? { source } : {}),
          });
          add(session, click);
        }
      }
    },
    dispose() {
      disposed = true;
      for (const session of sessions.values()) clearSession(session);
      sessions.clear();
      for (const entry of previous.values()) time.clear(entry.timer);
      previous.clear();
    },
  };
}
