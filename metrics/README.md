# Buzz Metrics — preview

An opt-in example plugin consuming Buzz's optional `ctx.telemetry` service. This is a draft for API/design feedback, not production analytics. It is separate from developer diagnostics and never uploads metrics records to a community relay automatically. While enabled, observed allowlisted searches carry the host's ephemeral query join fields; separately enabled Linked tracing adds `traceparent` to allowed relay requests.

## Consent and local inspection

1. Install the built folder, then open **Settings → Privacy → Metrics** or **Metrics preview**.
2. Enter exact HTTPS community origins separated by commas. Leave personal communities out. An unknown, malformed or non-allowlisted community is never recorded or traced.
3. Choose a level and **Apply settings and clear pending data**. Collection is still off.
4. Explicitly enable collection. Tracing and export are separate opt-ins. Closing the page does not disable enabled collection.
5. Turn collection off, disable/reload the plugin, or choose **Clear pending data** to discard pending records and private search state. Reload resets every setting and consent to off. Already exported data cannot be recalled.

Granularity buttons and consent switches apply immediately and clear pending data. Community/backend text fields use **Apply settings**. Invalid settings stop collection and reset the confirmed configuration instead of leaving an old allowlist or export target running behind an error.

The search subscription itself is admitted only while the host exposes a ready origin:viewer snapshot for a selected allowlisted community. It detaches and clears private search state when that scope changes or becomes unknown. A host without that capability keeps search collection off; this is subscription admission, never attribution of a completed UI timing. Other plugins can independently enable host observers outside this plugin's control.

The preview displays only the exact redacted records eligible for export. No settings, consent, metrics or raw query state is written to disk by this plugin. The consumer must trust installed plugins; same-process plugins are not sandboxed.

### Granularity

- **Off** by default: no telemetry subscriptions, trace provider or plugin timers.
- **Level 1 — Counts:** aggregate request counts and one search-session summary on close. Request categories combine the allowlisted communities and omit community identifiers too. No IDs, timings, query order or per-query/click records. An unused dialog produces no record.
- **Level 2 — Linked:** request timings and bytes, ephemeral session/query/attempt joins, query shape/relation, and result activation metadata. Opened message event IDs and positions may let a backend link to content it can access. Raw query text, result labels, filter values and message content are never records.
- **Level 3** query-text export is deliberately unavailable.

Counts omits IDs from plugin records, but exported batches are signed with your Buzz identity: the backend learns who sent them and can link batches, Counts included. The current host still adds its own ephemeral `query_id`/`attempt` to observed searches, including Counts, while this plugin's search subscription is active in an allowlisted community. Those join fields are not a trace-context provider and do not enter Counts export records.

Navigation-only sessions (at least one non-message open and no message open) are retained with `navigation_session: true`, including their group/bucket opens and Linked `below_messages`. The local queued-message open-rate and session-success preview explicitly exclude those sessions. Until a host supplies explicit dispatch evidence, current-host rates cover only queries positively established by relay-ranked results: unproven empty/failed searches are omitted. These are incomplete-coverage diagnostics, not overall search-quality rates. A backend must apply the same exclusion. Rates describe only session summaries currently in the bounded local queue, not lifetime totals.

## Search aggregation and redaction

Raw host events are projected through explicit allowlists; no raw payload is spread into a record. Counts discards query content after classification. In Linked mode, query content and filter signatures exist only in private bounded in-memory state for classification. They expire after 30 seconds, and all private state is cleared on scope/privacy/settings changes or disposal. Result labels and message content are never retained.

A proven eligible query has text and evidence that it sent a message search. Finished/failed results must remain shown for 2 seconds, or be acted on, to settle. Queries replaced/closed first are marked superseded/unsettled. Filter-only queries are not eligible. Settled eligible/empty/failed/opened counts are summarized at dialog close. Linked records preserve the host's `query_id` and `attempt` and add a local sequence.

The optional session `queries` count and Linked `seq` track logical host query IDs. A higher `attempt` on the current query ID is a retry/re-evaluation, not another query: it keeps seq, relation, eligibility and opened evidence, updates the latest attempt, and restarts unfinished-result waiting. It cannot add another eligible denominator or a phantom superseded query. Only settled dispatch-proven `eligible` fields belong in message search rates. Relations are computed on device against the previous dispatch-proven query within a 30-second issuance gap, including across dialog openings: same, refilter, extends, shortens, edits (shared word), or new. Only shape (counts, flags and operator names) leaves that classifier; never tokens or filter values.

### Draft host-contract gaps

The preview expects the passive requests/ui/search contracts from the telemetry-service prototype, and safely tolerates missing services/topics:

- Current `uiTiming` events lack a community. They are dropped, not attributed to the currently selected community. A host should add an authoritative `community` field.
- Current `queryIssued` fires before an actual message request and lacks explicit dispatch evidence. The plugin accepts an optional boolean `messageSearch: true`; otherwise relay-ranked result rows establish dispatch. Empty/failed searches without that evidence are **not counted eligible**, rather than invented as empty/failed searches. The host should expose dispatch explicitly.
- Session summaries preserve a bounded `reason`, including `subscribers_changed`, so backends can identify observer-cohort fragments rather than assume every summary is a complete dialog. Reconnects or unknown selected scope detach search and discard the open session conservatively.
- Group projection uses known English display labels and falls back to `other`; a stable host group ID is a follow-up for localization/custom groups.
- Host activation `kind` is a destination kind, not open/action. Known message/channel/person/agent/chat/page/plugin destinations map to open; explicit action/other map to action. Current host Search actions that emit no activation cannot be counted. Unknown group labels become `other`, never free-form strings.
- This draft reports `app_version: "unknown"` because the current contract does not expose it.
- Request 4xx other than 429 follow the host's current network outcome classification. Browser operational WS/live-phase and native media coverage remain host work; the plugin cannot manufacture missing events.
- Trace and query IDs are transport joins only. Relay recording/extraction and a production deployment test remain separate work; they are not established by this plugin.

## Bounded buffers, export and teardown

The record/count queue holds at most 200 records, dropping oldest on overflow; one in-flight batch holds at most 25 additional records. At most 8 search sessions are active and each retains at most 64 already-redacted Linked records until close so its navigation flag can be determined. Session overflow is marked `truncated`. Private current/previous query strings are bounded to 4096 characters and 30 seconds. No replay or retry queue is persisted.

Export sends one at-most-once JSON batch every 10 seconds (or **Send one batch**) only after separate export consent. Errors drop that batch without retrying, logging response bodies, or displaying arbitrary error text. The ring is shared: heavy request traffic can evict pending search records; delivery is not reliable and per-type quotas remain a design question. Turning off or reconfiguring invalidates in-flight completion and protected-request eligibility, removes all listeners/providers, and cancels all plugin clocks. A request already delivered to a backend cannot be undone.

### Local-only default / pluggable backend

`manifest.json` deliberately declares empty `host.networkOrigins` and omits the unused `host.nip98Origins` grant. The missing signing list is treated as empty, so the default build cannot export and the local-only manifest remains installable on released hosts. A distributor must add its backend's exact canonical HTTPS origin to **both** lists, rebuild, and install/review that changed manifest. Network access alone never authorizes signing; a signing declaration alone never authorizes transport. For example, a backend at an operator-owned origin would receive:

```json
{ "schema": 1, "records": [] }
```

The Settings endpoint may be any path at an origin declared in both lists, but cannot contain credentials, query parameters or a fragment. Transport uses only `ctx.host.requestOnce` with `auth: "nip98"`, a 10-second native deadline and a live eligibility callback; there is no direct-fetch, unsigned retry or older-request fallback. Configuration and final dispatch both require the two grants. A rejected or unsupported signing mode drops the batch without retrying it unsigned.

Native Buzz signs kind 27235 using the user's Nostr identity, binding the exact normalized URL, POST method and SHA-256 of the UTF-8 body bytes, and attaches the Authorization header. The plugin never receives the private key or constructs that header. The receiving server learns the signer identity; NIP-98 proves key possession, not the truth of telemetry or community membership. Use the public `buzz-metrics-ingest` service or another compatible verifier; configure its public origin, body binding and replay protection correctly. Do not put credentials or keys in the endpoint URL or plugin JavaScript.

A distributor manifest with a real `nip98Origins` entry requires a host that understands the grant and native request authentication (see [the app API draft](https://github.com/block/buzz-app/pull/5066)). Earlier hosts reject unknown manifest grants, even an empty list, which is why the stock local-only manifest omits it. Optional service checks keep missing runtime capabilities inert. When distributing a signing-enabled build after the API ships, set `minBuzzVersion` to its first supporting release or later; do not infer signing support merely from the presence of `requestOnce`.

Tracing is Linked-only, separately enabled, and generates valid random W3C version-00 IDs only for exact allowlisted relay origins. Flags are `00` (no sampling request). Only context generated by this plugin can enter its request records. Opt-out/disposal unregisters the provider immediately. W3C mode is implemented; a separately configured correlation-ID mode is deferred.

## Development / listing

Requires Node 24 and pnpm, following the repository template. The pinned preview author types remain vendored; newer optional services are structurally feature-detected rather than forced into `inject`.

```sh
pnpm install --frozen-lockfile
pnpm -C metrics install --frozen-lockfile
pnpm -C metrics check
pnpm test
pnpm run check-plugin metrics
```

`check` type-checks, builds one self-contained `plugin.js`, and tests logic, Settings interactions with real Cordis lifetime ownership, protected export, privacy bounds, and the indexer's manifest/listing/audit rules. `plugin.js` must be tracked next to the manifest. The local listing CLI correctly fails while built files are uncommitted or commits are unpushed; rerun it after the authorized local commit/push. No `sources.txt` entry or automatic listing/publishing is added by this draft.
