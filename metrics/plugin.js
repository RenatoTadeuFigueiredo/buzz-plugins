var manifest_default = {
	id: "xyz.block.metrics",
	name: "Buzz Metrics",
	apiVersion: 1,
	description: "Default-off, community-scoped metrics with redacted local inspection and optional export.",
	host: { "networkOrigins": [] },
	discovery: {
		"category": "developer-tools-and-integrations",
		"tags": [
			"Metrics",
			"Privacy",
			"Search"
		]
	}
};
// src/contract.ts
/** Old author types intentionally remain pinned: optional new services are
* discovered structurally, never required in inject on older hosts. */
function capability(ctx, name) {
	try {
		return ctx.reflect.get(name);
	} catch {
		return;
	}
}
function telemetryCapability(value) {
	if (!value || typeof value !== "object" || typeof value.subscribe !== "function") return;
	return value;
}
function protectedHostCapability(value) {
	if (!value || typeof value !== "object" || typeof value.requestOnce !== "function") return;
	return value;
}
function object(value) {
	return value && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function oneOf(value, values) {
	return typeof value === "string" && values.includes(value) ? value : void 0;
}
function count(value, max = 1e9) {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max ? Math.round(value) : void 0;
}
function community(value) {
	if (typeof value !== "string" || value.length > 256) return;
	try {
		const url = new URL(value.replace(/^wss:/, "https:"));
		if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !["", "/"].includes(url.pathname)) return;
		return url.origin;
	} catch {
		return;
	}
}
// src/config.ts
var DEFAULTS = Object.freeze({
	enabled: false,
	level: 1,
	communities: Object.freeze([]),
	tracing: false,
	exportEnabled: false,
	endpoint: ""
});
function exportOrigins(networkOrigins, nip98Origins = []) {
	return Object.freeze(networkOrigins.filter((origin, index) => {
		try {
			const url = new URL(origin);
			return networkOrigins.indexOf(origin) === index && nip98Origins.includes(origin) && url.protocol === "https:" && !url.username && !url.password && !origin.includes("*") && url.origin === origin;
		} catch {
			return false;
		}
	}));
}
function endpoint(value, origins, nip98Origins = []) {
	if (!value || value.length > 2048) return;
	try {
		const url = new URL(value);
		if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !exportOrigins(origins, nip98Origins).includes(url.origin)) return;
		return url.href;
	} catch {
		return;
	}
}
function settings(input, declaredOrigins, declaredNip98Origins = []) {
	if (input.level !== 1 && input.level !== 2) return;
	if (!Array.isArray(input.communities) || input.communities.length > 16) return;
	const allowed = [];
	for (const raw of input.communities) {
		const origin = community(raw);
		if (!origin) return;
		if (!allowed.includes(origin)) allowed.push(origin);
	}
	if (input.enabled && !allowed.length) return;
	if (typeof input.endpoint !== "string") return;
	const target = input.endpoint ? endpoint(input.endpoint, declaredOrigins, declaredNip98Origins) : "";
	if (input.endpoint && !target) return;
	if (input.exportEnabled && !target) return;
	return Object.freeze({
		enabled: input.enabled === true,
		level: input.level,
		communities: Object.freeze(allowed),
		tracing: input.tracing === true && input.level === 2,
		exportEnabled: input.exportEnabled === true,
		endpoint: target ?? ""
	});
}
// src/records.ts
var OPERATORS = [
	"from",
	"in",
	"after",
	"before",
	"on",
	"during"
];
function messageMetrics(records) {
	let eligible = 0, opened = 0, sessions = 0, successful = 0;
	for (const record of records) {
		if (record.type !== "search_session" || record.navigation_session || record.eligible === 0) continue;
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
		session_success: sessions ? successful / sessions : null
	});
}
function uuid(value) {
	return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value) ? value : void 0;
}
function eventId(value) {
	return typeof value === "string" && /^[0-9a-f]{64}$/.test(value) ? value : void 0;
}
function positive(value, max = 1e4) {
	const n = count(value, max);
	return n !== void 0 && n >= 1 && n === value ? n : void 0;
}
function group(value) {
	switch (value) {
		case "Messages": return "messages";
		case "Channels": return "channels";
		case "People": return "people";
		case "Agents": return "agents";
		case "Chats": return "chats";
		case "Direct messages": return "direct_messages";
		case "Pages": return "pages";
		case "Recents": return "recents";
		case "Unread": return "unread";
		case "Settings": return "settings";
		case "Plugins": return "plugins";
		default: return "other";
	}
}
function bucket(position) {
	return position <= 3 ? String(position) : position <= 5 ? "4-5" : position <= 10 ? "6-10" : "11+";
}
function freeze(record) {
	return Object.freeze(record);
}
/** No raw payload object or arbitrary string is ever copied to a record. */
function projectRequest(raw, allowed, appVersion, ownedTrace) {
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
		"other"
	]);
	const priority = oneOf(value.priority, ["foreground", "background"]);
	const outcome = oneOf(value.outcome, [
		"ok",
		"timeout",
		"rate_limited",
		"http_5xx",
		"aborted",
		"network"
	]);
	const duration = count(value.durationMs, 36e5), bytes = count(value.bytes);
	if (!operation || !priority || !outcome || duration === void 0 || bytes === void 0) return;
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
		...ownedTrace ? { traceparent: ownedTrace } : {}
	});
}
function projectUi(raw, allowed, appVersion) {
	const value = object(raw);
	if (value?.version !== 1 || value.type !== "uiTiming") return;
	const origin = community(value.community);
	if (!origin || !allowed.has(origin) || value.operation !== "channel_open_to_visible_rows") return;
	const trigger = oneOf(value.trigger, ["click", "keyboard"]);
	const outcome = oneOf(value.outcome, [
		"ok",
		"empty",
		"error"
	]);
	const duration = count(value.durationMs, 36e5);
	if (!trigger || !outcome || duration === void 0) return;
	return freeze({
		schema: 1,
		type: "ui",
		level: 2,
		app_version: appVersion,
		community: origin,
		operation: "channel_open_to_visible_rows",
		trigger,
		outcome,
		duration_ms: duration
	});
}
/** Only short-lived aggregation state may hold body/signature. Shape is safe. */
function queryParts(text, rawFilters) {
	const filters = object(rawFilters) ?? {};
	const values = [
		"from",
		"in",
		"since",
		"until",
		"channelId"
	].map((key) => {
		const value = filters[key];
		return typeof value === "string" ? value.slice(0, 256) : typeof value === "number" && Number.isFinite(value) ? value : null;
	});
	const names = /* @__PURE__ */ new Set();
	const body = text.replace(/(?:^|\s)(from|in|after|before|on|during):(?:"[^"\n]*"|\S+)/gi, (whole, name) => {
		const operator = name.toLowerCase();
		if (!(operator === "from" ? values[0] !== null : operator === "in" ? values[1] !== null : operator === "after" ? values[2] !== null : values[3] !== null)) return whole;
		names.add(operator);
		return " ";
	}).trim().replace(/\s+/g, " ").toLowerCase();
	const words = body.match(/[\p{L}\p{N}_-]+/gu) ?? [];
	return {
		body,
		signature: JSON.stringify(values),
		shape: Object.freeze({
			char_count: body.length,
			word_count: words.length,
			quoted: /"/.test(body),
			has_url: /https?:\/\/|www\./i.test(body),
			operators: Object.freeze(OPERATORS.filter((name) => names.has(name)))
		})
	};
}
function relation(previous, current) {
	if (!previous) return "new";
	if (previous.body === current.body) return previous.signature === current.signature ? "same" : "refilter";
	if (previous.body && current.body.startsWith(previous.body)) return "extends";
	if (current.body && previous.body.startsWith(current.body)) return "shortens";
	const old = new Set(previous.body.match(/[\p{L}\p{N}_-]+/gu) ?? []);
	return (current.body.match(/[\p{L}\p{N}_-]+/gu) ?? []).some((word) => old.has(word)) ? "edits" : "new";
}
// src/search.ts
var SETTLE_MS = 2e3;
var RELATION_MS = 3e4;
var clock = {
	now: () => performance.now(),
	set: (run, ms) => setTimeout(run, ms),
	clear: (timer) => clearTimeout(timer)
};
/** Raw text exists ONLY in private current/previous query state, never records.
* Sessions wait until close so navigation-only sessions can be marked before
* their summary is exported; consumers exclude that flag from message rates. */
function createSearchAggregator(options) {
	const time = options.clock ?? clock;
	const sessions = /* @__PURE__ */ new Map();
	const previous = /* @__PURE__ */ new Map();
	let disposed = false;
	const clearQuery = (query) => {
		if (query?.timer !== void 0) time.clear(query.timer);
		if (query) query.timer = void 0;
	};
	const clearSession = (session) => {
		clearQuery(session.query);
		if (session.query?.rawTimer !== void 0) time.clear(session.query.rawTimer);
		if (session.query) {
			session.query.body = "";
			session.query.signature = "";
		}
		session.query = void 0;
		session.records.length = 0;
		session.opens.clear();
	};
	const add = (session, record) => {
		if (session.records.length >= 64) {
			session.truncated = true;
			options.dropped();
			return;
		}
		session.records.push(record);
	};
	const settle = (session, query) => {
		if (disposed || sessions.get(session.id) !== session || session.query !== query || !query.eligible || !query.finished) return;
		clearQuery(query);
		query.settled = true;
	};
	const endQuery = (session, replaced) => {
		const query = session.query;
		if (!query) return;
		clearQuery(query);
		if (query.rawTimer !== void 0) time.clear(query.rawTimer);
		query.rawTimer = void 0;
		const outcome = query.settled ? query.status : replaced ? "superseded" : "unsettled";
		if (query.eligible) {
			if (query.settled) {
				session.eligible++;
				if (outcome === "empty") session.empty++;
				if (outcome === "failed") session.failed++;
				if (query.opened) session.opened++;
			} else if (replaced) session.superseded++;
			else session.unsettled++;
			if (options.level === 2) {
				const record = freeze({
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
					operators: query.shape.operators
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
					const entry = {
						body: query.body,
						signature: query.signature,
						id: query.id,
						at: query.at,
						timer: time.set(() => {
							if (previous.get(origin) === entry) previous.delete(origin);
						}, remaining)
					};
					previous.set(origin, entry);
				}
			}
		}
		query.body = "";
		query.signature = "";
		session.query = void 0;
	};
	const endSession = (session, reason) => {
		endQuery(session, false);
		sessions.delete(session.id);
		if (!session.sawText && (options.level === 1 || !(session.otherOpens || session.messageOpens || session.actions))) {
			clearSession(session);
			return;
		}
		const navigation = session.otherOpens > 0 && session.messageOpens === 0;
		const opens = Object.freeze([...session.opens.values()].sort((a, b) => a.group.localeCompare(b.group) || a.position.localeCompare(b.position)));
		const summary = freeze({
			schema: 1,
			type: "search_session",
			level: options.level,
			app_version: options.appVersion,
			...options.level === 2 ? {
				session_id: session.id,
				event_count: session.records.length + 1,
				truncated: session.truncated
			} : {},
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
			actions: session.actions
		});
		options.emit(Object.freeze([...session.records, summary]));
		clearSession(session);
	};
	const matchingQuery = (session, value) => {
		const query = session.query;
		return query && query.id === value.queryId && query.attempt === value.attempt ? query : void 0;
	};
	return {
		receive(raw) {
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
				const origin = community(value.community), scope = oneOf(value.scope, ["global", "conversation"]);
				if (!origin || !scope || !options.allowed.has(origin)) return;
				if (sessions.size >= 8) {
					const first = sessions.values().next().value;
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
					opens: /* @__PURE__ */ new Map(),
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
					truncated: false
				});
				return;
			}
			const session = sessions.get(sessionId);
			if (!session) return;
			if (value.type === "queryIssued") {
				const origin = community(value.community), scope = oneOf(value.scope, ["global", "conversation"]);
				const queryId = uuid(value.queryId), attempt = positive(value.attempt);
				if (origin !== session.community || !scope || !queryId || !attempt || typeof value.queryText !== "string" || value.queryText.length > 4096) {
					clearSession(session);
					sessions.delete(sessionId);
					options.dropped();
					return;
				}
				const active = session.query;
				if (active?.id === queryId) {
					if (attempt <= active.attempt || scope !== active.scope) return;
					clearQuery(active);
					active.attempt = attempt;
					active.finished = false;
					active.eligible ||= active.hasText && value.messageSearch === true;
					return;
				}
				endQuery(session, true);
				const parts = queryParts(value.queryText, value.filters);
				const now = time.now(), last = previous.get(origin);
				const related = last && now - last.at <= 3e4 ? last : void 0;
				session.queries = Math.min(1e6, session.queries + 1);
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
					eligible: !!parts.body && value.messageSearch === true,
					finished: false,
					settled: false,
					opened: false,
					status: "empty",
					relation: relation(related, parts),
					since: related ? Math.max(0, Math.round(now - related.at)) : null,
					previous: related?.id ?? null
				};
				const current = session.query;
				if (options.level === 2) current.rawTimer = time.set(() => {
					current.body = "";
					current.signature = "";
					current.rawTimer = void 0;
				}, RELATION_MS);
				return;
			}
			if (value.type === "sessionEnd") {
				endSession(session, oneOf(value.reason, [
					"closed",
					"scope_changed",
					"disposed",
					"subscribers_changed"
				]) ?? "other");
				return;
			}
			const query = matchingQuery(session, value);
			if (!query) return;
			if (value.type === "resultsUpdated") {
				const outcome = oneOf(value.outcome, [
					"loading",
					"ok",
					"error",
					"offline"
				]);
				if (!outcome || !Array.isArray(value.groups) || value.groups.length > 32) return;
				let messages = false, relay = false;
				for (const rawGroup of value.groups) {
					const entry = object(rawGroup);
					if (!Array.isArray(entry?.results) || entry.results.length > 1e3) continue;
					for (const rawRow of entry.results) {
						const row = object(rawRow);
						if (row?.kind !== "message" || !eventId(row.eventId)) continue;
						messages = true;
						if ((row.source === "relay" || row.source === "device") && positive(row.relayRank)) relay = true;
					}
				}
				query.eligible ||= query.hasText && relay;
				if (outcome === "ok" || outcome === "error") {
					query.finished = true;
					query.status = outcome === "error" ? "failed" : messages ? "results" : "empty";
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
					"other"
				]);
				const position = positive(value.position);
				if (!kind || !position) return;
				const message = kind === "message", action = kind === "action" || kind === "other";
				const openedId = message ? eventId(value.eventId) : void 0;
				if (message && !openedId) return;
				if (!message && typeof value.belowMessages !== "boolean") return;
				const mapped = group(value.group), rank = positive(value.relayRank), source = oneOf(value.source, [
					"relay",
					"device",
					"local",
					"unknown"
				]);
				if (action) session.actions++;
				else {
					if (message) {
						session.messageOpens++;
						query.opened = true;
						query.finished = true;
						query.status = "results";
						query.eligible ||= query.hasText && !!rank && (source === "relay" || source === "device");
					} else session.otherOpens++;
					const key = `${mapped}/${bucket(position)}`, old = session.opens.get(key);
					session.opens.set(key, Object.freeze({
						group: mapped,
						position: bucket(position),
						count: Math.min(1e6, (old?.count ?? 0) + 1)
					}));
				}
				settle(session, query);
				if (options.level === 2) {
					const click = freeze({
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
						...message ? {
							id: openedId,
							...rank ? { relay_rank: rank } : {}
						} : { below_messages: value.belowMessages },
						...source ? { source } : {}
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
		}
	};
}
var FLUSH_MS = 1e4;
function trace() {
	try {
		const bytes = crypto.getRandomValues(/* @__PURE__ */ new Uint8Array(24));
		if (bytes.slice(0, 16).every((byte) => byte === 0)) bytes[0] = 1;
		if (bytes.slice(16).every((byte) => byte === 0)) bytes[16] = 1;
		const hex = (part) => [...part].map((byte) => byte.toString(16).padStart(2, "0")).join("");
		return Object.freeze({ traceparent: `00-${hex(bytes.slice(0, 16))}-${hex(bytes.slice(16))}-00` });
	} catch {
		return;
	}
}
function createCollector(options) {
	const time = options.clock ?? clock;
	const appVersion = options.appVersion && /^[a-zA-Z0-9.+_-]{1,64}$/.test(options.appVersion) ? options.appVersion : "unknown";
	let config = DEFAULTS, allowed = /* @__PURE__ */ new Set();
	let generation = 0, disposed = false, tracing = false, exporting = false;
	let dropped = 0, exported = 0;
	let error;
	const queue = [];
	const counts = /* @__PURE__ */ new Map();
	const issuedTraces = /* @__PURE__ */ new Map();
	const topics = /* @__PURE__ */ new Set();
	const listeners = /* @__PURE__ */ new Set();
	let stops = [];
	let timer;
	let pending;
	let search;
	let searchStop;
	let searchOrigin;
	let searchGeneration = 0;
	let state = Object.freeze({
		config,
		active: false,
		tracing: false,
		topics: Object.freeze([]),
		records: Object.freeze([]),
		dropped: 0,
		exported: 0,
		exporting: false,
		error: void 0
	});
	const publish = () => {
		state = Object.freeze({
			config,
			active: topics.size > 0,
			tracing,
			topics: Object.freeze([...topics]),
			records: Object.freeze([...queue, ...[...counts.values()].sort((a, b) => `${a.operation}/${a.outcome}`.localeCompare(`${b.operation}/${b.outcome}`))]),
			dropped,
			exported,
			exporting,
			error
		});
		for (const listener of listeners) try {
			listener();
		} catch {}
	};
	const room = () => {
		while (queue.length + counts.size >= 200) {
			if (queue.length) queue.shift();
			else {
				const first = counts.keys().next().value;
				if (first !== void 0) counts.delete(first);
			}
			dropped++;
		}
	};
	const enqueue = (records) => {
		for (const record of records) {
			room();
			queue.push(record);
		}
		publish();
	};
	const stopSearch = () => {
		searchGeneration++;
		const off = searchStop;
		searchStop = void 0;
		try {
			off?.();
		} catch {}
		search?.dispose();
		search = void 0;
		searchOrigin = void 0;
		topics.delete("search");
	};
	const stop = () => {
		generation++;
		stopSearch();
		if (timer !== void 0) time.clear(timer);
		timer = void 0;
		pending?.abort();
		pending = void 0;
		exporting = false;
		const owned = stops;
		stops = [];
		for (const dispose of owned) try {
			dispose();
		} catch {}
		topics.clear();
		tracing = false;
		queue.length = 0;
		counts.clear();
		issuedTraces.clear();
	};
	const flush = async () => {
		if (disposed || !config.enabled || !config.exportEnabled || !options.backend || exporting) return;
		const aggregated = [...counts.values()].sort((a, b) => `${a.operation}/${a.outcome}`.localeCompare(`${b.operation}/${b.outcome}`));
		counts.clear();
		for (const record of aggregated) queue.push(record);
		if (!queue.length) return;
		const epoch = generation;
		const batch = Object.freeze(queue.splice(0, 25));
		const controller = new AbortController();
		pending = controller;
		const target = config.endpoint;
		const eligible = () => !disposed && config.enabled && config.exportEnabled && generation === epoch && !controller.signal.aborted;
		exporting = true;
		error = void 0;
		publish();
		try {
			if (!eligible()) return;
			await options.backend.send(target, batch, {
				signal: controller.signal,
				isEligible: eligible
			});
			if (eligible()) exported += batch.length;
		} catch {
			if (eligible()) {
				dropped += batch.length;
				error = "export";
			}
		} finally {
			if (generation === epoch && !disposed) {
				exporting = false;
				pending = void 0;
				publish();
			}
		}
	};
	const start = () => {
		if (!config.enabled || !options.telemetry || !allowed.size) return;
		const epoch = generation;
		const receive = (topic, raw) => {
			if (disposed || !config.enabled || generation !== epoch) return;
			try {
				if (topic === "search") search?.receive(raw);
				else if (topic === "ui") {
					const record = projectUi(raw, allowed, appVersion);
					if (record && config.level === 2) enqueue([record]);
				} else {
					const value = object(raw), context = object(value?.traceContext);
					const parent = typeof context?.traceparent === "string" && issuedTraces.get(context.traceparent) === community(value?.community) ? context.traceparent : void 0;
					if (parent) issuedTraces.delete(parent);
					const record = projectRequest(raw, allowed, appVersion, parent);
					if (record) {
						if (config.level === 2) enqueue([record]);
						else {
							const key = `${record.operation}/${record.outcome}`;
							const old = counts.get(key);
							if (!old) room();
							counts.set(key, freeze({
								schema: 1,
								type: "request_count",
								level: 1,
								app_version: appVersion,
								operation: record.operation,
								outcome: record.outcome,
								count: Math.min(1e9, (old?.count ?? 0) + 1)
							}));
						}
					}
				}
				publish();
			} catch {
				dropped++;
				publish();
			}
		};
		for (const topic of ["requests", "ui"]) try {
			stops.push(options.own(() => options.telemetry.subscribe(topic, (event) => receive(topic, event))));
			topics.add(topic);
		} catch {}
		const syncSearch = () => {
			if (disposed || !config.enabled || generation !== epoch) return;
			let origin;
			try {
				origin = community(options.communityReader?.current());
			} catch {}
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
				}
			});
			try {
				searchStop = options.own(() => options.telemetry.subscribe("search", (event) => {
					if (searchGeneration === searchEpoch) receive("search", event);
				}));
				topics.add("search");
			} catch {
				search.dispose();
				search = void 0;
			}
			publish();
		};
		if (options.communityReader) try {
			stops.push(options.own(() => options.communityReader.subscribe(syncSearch)));
			syncSearch();
		} catch {
			stopSearch();
		}
		if (config.tracing && options.telemetry.registerTraceContextProvider) try {
			stops.push(options.own(() => options.telemetry.registerTraceContextProvider((request) => {
				if (disposed || generation !== epoch || !config.enabled || !config.tracing) return;
				const origin = community(request.community);
				if (!origin || !allowed.has(origin) || !oneOf(request.operation, [
					"query",
					"search",
					"publish",
					"auth",
					"media",
					"other"
				]) || !oneOf(request.priority, ["foreground", "background"])) return;
				const context = trace();
				if (context) {
					if (issuedTraces.size >= 200) {
						const first = issuedTraces.keys().next().value;
						if (first) issuedTraces.delete(first);
					}
					issuedTraces.set(context.traceparent, origin);
				}
				return context;
			})));
			tracing = true;
		} catch {}
		if (config.exportEnabled && options.backend) {
			const schedule = () => {
				if (disposed || generation !== epoch || !config.enabled || !config.exportEnabled) return;
				timer = time.set(() => {
					if (disposed || generation !== epoch || !config.enabled) return;
					flush();
					schedule();
				}, FLUSH_MS);
			};
			schedule();
		}
	};
	return {
		snapshot: () => state,
		subscribe(listener) {
			if (disposed) return () => {};
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		configure(input) {
			if (disposed) return false;
			let next;
			try {
				next = settings(input, options.declaredOrigins, options.declaredNip98Origins);
			} catch {}
			if (!next) {
				stop();
				config = DEFAULTS;
				allowed = /* @__PURE__ */ new Set();
				error = "settings";
				publish();
				return false;
			}
			stop();
			config = next;
			allowed = new Set(next.communities);
			dropped = 0;
			exported = 0;
			error = void 0;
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
		}
	};
}
// src/backend.ts
/** Distributor supplies the manifest origins. Never use global fetch or a relay
* endpoint, and never fall back to an older uncancellable host request API. */
function hostBackend(host, declaredOrigins, declaredNip98Origins = []) {
	if (!host || !exportOrigins(declaredOrigins, declaredNip98Origins).length) return;
	return { async send(target, records, context) {
		const url = endpoint(target, declaredOrigins, declaredNip98Origins);
		if (!url || context.signal.aborted || !context.isEligible()) throw new Error("Export unavailable");
		const response = await host.requestOnce({
			url,
			method: "POST",
			auth: "nip98",
			timeoutMs: 1e4,
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				schema: 1,
				records
			})
		}, {
			callId: crypto.randomUUID(),
			isEligible: () => !context.signal.aborted && context.isEligible()
		});
		if (context.signal.aborted || !context.isEligible() || response.status < 200 || response.status >= 300) throw new Error("Export dropped");
	} };
}
// src/community.ts
/** Controls subscription admission, never attribution of a completed sample.
* Ready RelayData snapshots bind origin:viewer; reject stale/unknown shapes. */
function communityReaderCapability(value) {
	const relay = value;
	if (!relay || typeof relay.snapshot !== "function" || typeof relay.subscribe !== "function") return;
	return {
		current() {
			const snapshot = object(relay.snapshot());
			if (snapshot?.status !== "ready" || typeof snapshot.scope !== "string" || typeof snapshot.viewer !== "string" || !/^[0-9a-f]{64}$/.test(snapshot.viewer)) return;
			const at = snapshot.scope.lastIndexOf(":");
			if (at < 0 || snapshot.scope.slice(at + 1) !== snapshot.viewer) return;
			return community(snapshot.scope.slice(0, at));
		},
		subscribe(listener) {
			return relay.subscribe(listener);
		}
	};
}
// src/index.tsx
var inject = [
	"react",
	"pages",
	"settingsCards"
];
function uiCapability(value) {
	if (!value || typeof value !== "object") return;
	const ui = value;
	return [
		ui.Button,
		ui.Input,
		ui.Field,
		ui.Switch
	].every((component) => typeof component === "function") ? ui : void 0;
}
function apply(ctx) {
	const React = ctx.react;
	const telemetry = telemetryCapability(capability(ctx, "telemetry"));
	const ui = uiCapability(capability(ctx, "ui"));
	const grants = manifest_default.host;
	const origins = grants.networkOrigins ?? [];
	const nip98Origins = grants.nip98Origins ?? [];
	const canExport = exportOrigins(origins, nip98Origins).length > 0;
	const backend = hostBackend(protectedHostCapability(capability(ctx, "host")), origins, nip98Origins);
	const collector = createCollector({
		telemetry,
		communityReader: communityReaderCapability(capability(ctx, "relay")),
		own: (setup) => ctx.effect(setup),
		declaredOrigins: origins,
		declaredNip98Origins: nip98Origins,
		backend
	});
	ctx.effect(() => () => collector.dispose());
	function MetricsSettings() {
		const state = React.useSyncExternalStore(collector.subscribe, collector.snapshot);
		const [communities, setCommunities] = React.useState(state.config.communities.join(", "));
		const [target, setTarget] = React.useState(state.config.endpoint);
		const level = state.config.level;
		const rates = messageMetrics(state.records);
		if (!ui) return /* @__PURE__ */ React.createElement("section", null, /* @__PURE__ */ React.createElement("h1", null, "Buzz Metrics"), /* @__PURE__ */ React.createElement("p", null, "This host lacks shared plugin controls. Collection stays off; update the host to opt in."));
		return /* @__PURE__ */ React.createElement("section", {
			className: "ui-card",
			style: { padding: "var(--space-panel-inset)" }
		}, /* @__PURE__ */ React.createElement("h1", null, "Buzz Metrics"), /* @__PURE__ */ React.createElement("p", null, "Collection, tracing and export start off and reset when this plugin reloads. No disk storage. Closing this page does not stop enabled collection. Turning collection off discards all pending records and short-lived raw query state; data already received by a backend cannot be recalled."), !telemetry && /* @__PURE__ */ React.createElement("p", { role: "status" }, "This host has no telemetry service. No collection is active."), /* @__PURE__ */ React.createElement(ui.Field, {
			label: "Allowed communities",
			description: "Exact HTTPS community origins, separated by commas. Leave personal communities out. Nothing from another community is recorded or traced."
		}, /* @__PURE__ */ React.createElement(ui.Input, {
			value: communities,
			onValueChange: setCommunities,
			maxLength: 4096,
			"aria-label": "Allowed communities"
		})), /* @__PURE__ */ React.createElement("div", {
			role: "group",
			"aria-label": "Granularity"
		}, /* @__PURE__ */ React.createElement("p", null, "Granularity: ", level === 1 ? "Counts" : "Linked", ". Level 3 query-text export is not implemented. Level changes apply immediately and clear pending data."), /* @__PURE__ */ React.createElement(ui.Button, {
			onClick: () => collector.configure({
				...state.config,
				level: 1
			}),
			variant: level === 1 ? "prominent" : "subtle"
		}, "Level 1 — Counts"), /* @__PURE__ */ React.createElement(ui.Button, {
			onClick: () => collector.configure({
				...state.config,
				level: 2
			}),
			variant: level === 2 ? "prominent" : "subtle"
		}, "Level 2 — Linked")), /* @__PURE__ */ React.createElement("p", null, "Counts contains aggregate request counts and search-session totals, not query IDs, timings or query order. Exported batches are still signed with your Buzz identity, so the backend learns who sent them and can link them, including Counts batches. Linked adds request timings, ephemeral search joins, shapes and activation metadata, including opened message event IDs and positions that a backend may link to accessible content. Raw query text, result labels, filter values and message content never enter the record buffer, preview or export."), /* @__PURE__ */ React.createElement("p", null, "Search observes only a ready allowlisted selection. While observed, the host may attach its ephemeral search join IDs in that community, including Counts; Counts omits those IDs from plugin records."), /* @__PURE__ */ React.createElement(ui.Field, {
			label: "Metrics backend endpoint",
			description: canExport ? "HTTPS endpoint declared for both network access and NIP-98 signing by this build; no URL credentials, query or fragment." : "This local-only build has no origin declared for both network access and NIP-98 signing. A distributor must declare its backend in both manifest lists and rebuild before export can be enabled."
		}, /* @__PURE__ */ React.createElement(ui.Input, {
			value: target,
			onValueChange: setTarget,
			maxLength: 2048,
			"aria-label": "Metrics backend endpoint"
		})), /* @__PURE__ */ React.createElement("div", { style: {
			display: "grid",
			gap: "var(--space-3)",
			justifyItems: "start"
		} }, /* @__PURE__ */ React.createElement(ui.Button, { onClick: () => collector.configure({
			...state.config,
			communities: communities.split(",").map((value) => value.trim()).filter(Boolean),
			endpoint: target.trim(),
			level
		}) }, "Apply settings and clear pending data"), /* @__PURE__ */ React.createElement(ui.Switch, {
			label: "Enable collection for this activation",
			checked: state.config.enabled,
			disabled: !telemetry,
			onCheckedChange: (enabled) => collector.configure({
				...state.config,
				enabled
			})
		}), /* @__PURE__ */ React.createElement(ui.Switch, {
			label: "Attach trace context to allowed relay requests",
			checked: state.config.tracing,
			disabled: state.config.level !== 2,
			onCheckedChange: (tracing) => collector.configure({
				...state.config,
				tracing
			})
		}), /* @__PURE__ */ React.createElement(ui.Switch, {
			label: "Export redacted batches to the configured backend. Batches are signed with your Buzz identity, so the backend learns who sent them and can link them.",
			checked: state.config.exportEnabled,
			disabled: !backend || !canExport,
			onCheckedChange: (exportEnabled) => collector.configure({
				...state.config,
				exportEnabled
			})
		})), state.error && /* @__PURE__ */ React.createElement("p", { role: "alert" }, state.error === "settings" ? "Settings were not applied; collection was stopped and pending data cleared. Correct and Apply the community/backend text fields first, then enable collection. Use exact HTTPS community origins and, for export, a backend origin declared for both network access and signing." : "An export batch was dropped. It will not be retried."), /* @__PURE__ */ React.createElement("p", { role: "status" }, "Collection ", state.active ? "ON" : "OFF", " · topics:", " ", state.topics.join(", ") || "none", " · ", state.records.length, "/200 waiting · ", state.exported, " exported · ", state.dropped, " dropped"), /* @__PURE__ */ React.createElement("p", null, "Draft host coverage: unscoped UI timings are dropped because their community is unknown. Current search events prove dispatch only when relay-ranked rows arrive, so unproven empty/failed searches are not counted eligible. Server-side trace/search joins are a relay follow-up. This draft reports app version as unknown."), /* @__PURE__ */ React.createElement("div", { style: {
			display: "flex",
			gap: "var(--space-2)",
			flexWrap: "wrap"
		} }, /* @__PURE__ */ React.createElement(ui.Button, {
			onClick: () => {
				collector.flush();
			},
			disabled: !state.config.enabled || !state.config.exportEnabled || !backend || state.exporting
		}, "Send one batch"), /* @__PURE__ */ React.createElement(ui.Button, { onClick: () => collector.clear() }, "Clear pending data")), /* @__PURE__ */ React.createElement("h2", null, "Queued message-search metrics — incomplete coverage"), /* @__PURE__ */ React.createElement("p", null, "Navigation-only sessions are retained but excluded from these rates. On current hosts, eligibility is proven only by relay-ranked results; unproven empty/failed searches are omitted. These are not overall search-quality rates. In the current queue: ", rates.eligible, " settled eligible searches; ", rates.opened, " opened. Message open rate:", " ", rates.open_rate === null ? "not enough data" : `${Math.round(rates.open_rate * 100)}%`, ". Session success:", " ", rates.session_success === null ? "not enough data" : `${Math.round(rates.session_success * 100)}%`, "."), /* @__PURE__ */ React.createElement("h2", null, "Redacted export preview"), /* @__PURE__ */ React.createElement("pre", {
			"aria-label": "Redacted metrics preview",
			style: {
				whiteSpace: "pre-wrap",
				overflowWrap: "anywhere"
			}
		}, JSON.stringify(state.records, null, 2)));
	}
	ctx.settingsCards.register({
		id: "metrics",
		title: "Metrics",
		group: "Privacy",
		component: MetricsSettings
	});
	ctx.pages.register({
		id: "main",
		title: "Metrics preview",
		primary: true,
		component: MetricsSettings
	});
}
export { apply, inject };
