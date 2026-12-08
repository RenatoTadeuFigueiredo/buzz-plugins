import type { Context } from "@buzz/author";
import type { ComponentType, ReactNode } from "react";
import manifest from "../manifest.json";
import {
  capability,
  protectedHostCapability,
  telemetryCapability,
  type ExportHostGrants,
} from "./contract.ts";
import { createCollector } from "./collector.ts";
import { hostBackend } from "./backend.ts";
import { exportOrigins } from "./config.ts";
import { messageMetrics } from "./records.ts";
import { communityReaderCapability } from "./community.ts";

// Telemetry, shared UI and protected export are optional for older-host safety.
export const inject = ["react", "pages", "settingsCards"];
type Ui = {
  Button: ComponentType<{
    children?: ReactNode;
    onClick?: () => void;
    disabled?: boolean;
    variant?: "prominent" | "subtle" | "ghost";
    "aria-label"?: string;
  }>;
  Input: ComponentType<{
    value: string;
    onValueChange(value: string): void;
    "aria-label"?: string;
    maxLength?: number;
  }>;
  Field: ComponentType<{
    label: ReactNode;
    description?: ReactNode;
    children?: ReactNode;
  }>;
  Switch: ComponentType<{
    label: string;
    checked: boolean;
    disabled?: boolean;
    onCheckedChange(value: boolean): void;
  }>;
};
function uiCapability(value: unknown): Ui | undefined {
  if (!value || typeof value !== "object") return;
  const ui = value as Ui;
  return [ui.Button, ui.Input, ui.Field, ui.Switch].every(
    (component) => typeof component === "function",
  )
    ? ui
    : undefined;
}

export function apply(ctx: Context) {
  const React = ctx.react;
  const telemetry = telemetryCapability(capability(ctx, "telemetry"));
  const ui = uiCapability(capability(ctx, "ui"));
  const grants: ExportHostGrants = manifest.host;
  const origins = grants.networkOrigins ?? [];
  const nip98Origins = grants.nip98Origins ?? [];
  const canExport = exportOrigins(origins, nip98Origins).length > 0;
  const backend = hostBackend(
    protectedHostCapability(capability(ctx, "host")),
    origins,
    nip98Origins,
  );
  const collector = createCollector({
    telemetry,
    communityReader: communityReaderCapability(capability(ctx, "relay")),
    own: (setup) => ctx.effect(setup),
    declaredOrigins: origins,
    declaredNip98Origins: nip98Origins,
    backend,
  });
  ctx.effect(() => () => collector.dispose());

  function MetricsSettings() {
    const state = React.useSyncExternalStore(
      collector.subscribe,
      collector.snapshot,
    );
    const [communities, setCommunities] = React.useState(
      state.config.communities.join(", "),
    );
    const [target, setTarget] = React.useState(state.config.endpoint);
    const level = state.config.level;
    const rates = messageMetrics(state.records);
    if (!ui)
      return (
        <section>
          <h1>Buzz Metrics</h1>
          <p>
            This host lacks shared plugin controls. Collection stays off; update
            the host to opt in.
          </p>
        </section>
      );
    return (
      <section
        className="ui-card"
        style={{ padding: "var(--space-panel-inset)" }}
      >
        <h1>Buzz Metrics</h1>
        <p>
          Collection, tracing and export start off and reset when this plugin
          reloads. No disk storage. Closing this page does not stop enabled
          collection. Turning collection off discards all pending records and
          short-lived raw query state; data already received by a backend cannot
          be recalled.
        </p>
        {!telemetry && (
          <p role="status">
            This host has no telemetry service. No collection is active.
          </p>
        )}
        <ui.Field
          label="Allowed communities"
          description="Exact HTTPS community origins, separated by commas. Leave personal communities out. Nothing from another community is recorded or traced."
        >
          <ui.Input
            value={communities}
            onValueChange={setCommunities}
            maxLength={4096}
            aria-label="Allowed communities"
          />
        </ui.Field>
        <div role="group" aria-label="Granularity">
          <p>
            Granularity: {level === 1 ? "Counts" : "Linked"}. Level 3 query-text
            export is not implemented. Level changes apply immediately and clear
            pending data.
          </p>
          <ui.Button
            onClick={() => collector.configure({ ...state.config, level: 1 })}
            variant={level === 1 ? "prominent" : "subtle"}
          >
            Level 1 — Counts
          </ui.Button>
          <ui.Button
            onClick={() => collector.configure({ ...state.config, level: 2 })}
            variant={level === 2 ? "prominent" : "subtle"}
          >
            Level 2 — Linked
          </ui.Button>
        </div>
        <p>
          Counts contains aggregate request counts and search-session totals,
          not query IDs, timings or query order. Exported batches are still signed
          with your Buzz identity, so the backend learns who sent them and can
          link them, including Counts batches. Linked adds request timings,
          ephemeral search joins, shapes and activation metadata, including
          opened message event IDs and positions that a backend may link to
          accessible content. Raw query text, result labels, filter values and
          message content never enter the record buffer, preview or export.
        </p>
        <p>
          Search observes only a ready allowlisted selection. While observed,
          the host may attach its ephemeral search join IDs in that community,
          including Counts; Counts omits those IDs from plugin records.
        </p>
        <ui.Field
          label="Metrics backend endpoint"
          description={
            canExport
              ? "HTTPS endpoint declared for both network access and NIP-98 signing by this build; no URL credentials, query or fragment."
              : "This local-only build has no origin declared for both network access and NIP-98 signing. A distributor must declare its backend in both manifest lists and rebuild before export can be enabled."
          }
        >
          <ui.Input
            value={target}
            onValueChange={setTarget}
            maxLength={2048}
            aria-label="Metrics backend endpoint"
          />
        </ui.Field>
        <div
          style={{
            display: "grid",
            gap: "var(--space-3)",
            justifyItems: "start",
          }}
        >
          <ui.Button
            onClick={() =>
              collector.configure({
                ...state.config,
                communities: communities
                  .split(",")
                  .map((value) => value.trim())
                  .filter(Boolean),
                endpoint: target.trim(),
                level,
              })
            }
          >
            Apply settings and clear pending data
          </ui.Button>
          <ui.Switch
            label="Enable collection for this activation"
            checked={state.config.enabled}
            disabled={!telemetry}
            onCheckedChange={(enabled) =>
              collector.configure({ ...state.config, enabled })
            }
          />
          <ui.Switch
            label="Attach trace context to allowed relay requests"
            checked={state.config.tracing}
            disabled={state.config.level !== 2}
            onCheckedChange={(tracing) =>
              collector.configure({ ...state.config, tracing })
            }
          />
          <ui.Switch
            label="Export redacted batches to the configured backend. Batches are signed with your Buzz identity, so the backend learns who sent them and can link them."
            checked={state.config.exportEnabled}
            disabled={!backend || !canExport}
            onCheckedChange={(exportEnabled) =>
              collector.configure({ ...state.config, exportEnabled })
            }
          />
        </div>
        {state.error && (
          <p role="alert">
            {state.error === "settings"
              ? "Settings were not applied; collection was stopped and pending data cleared. Correct and Apply the community/backend text fields first, then enable collection. Use exact HTTPS community origins and, for export, a backend origin declared for both network access and signing."
              : "An export batch was dropped. It will not be retried."}
          </p>
        )}
        <p role="status">
          Collection {state.active ? "ON" : "OFF"} · topics:{" "}
          {state.topics.join(", ") || "none"} · {state.records.length}/200
          waiting · {state.exported} exported · {state.dropped} dropped
        </p>
        <p>
          Draft host coverage: unscoped UI timings are dropped because their
          community is unknown. Current search events prove dispatch only when
          relay-ranked rows arrive, so unproven empty/failed searches are not
          counted eligible. Server-side trace/search joins are a relay
          follow-up. This draft reports app version as unknown.
        </p>
        <div
          style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap" }}
        >
          <ui.Button
            onClick={() => {
              void collector.flush();
            }}
            disabled={
              !state.config.enabled ||
              !state.config.exportEnabled ||
              !backend ||
              state.exporting
            }
          >
            Send one batch
          </ui.Button>
          <ui.Button onClick={() => collector.clear()}>
            Clear pending data
          </ui.Button>
        </div>
        <h2>Queued message-search metrics — incomplete coverage</h2>
        <p>
          Navigation-only sessions are retained but excluded from these rates.
          On current hosts, eligibility is proven only by relay-ranked results;
          unproven empty/failed searches are omitted. These are not overall
          search-quality rates. In the current queue: {rates.eligible} settled
          eligible searches; {rates.opened} opened. Message open rate:{" "}
          {rates.open_rate === null
            ? "not enough data"
            : `${Math.round(rates.open_rate * 100)}%`}
          . Session success:{" "}
          {rates.session_success === null
            ? "not enough data"
            : `${Math.round(rates.session_success * 100)}%`}
          .
        </p>
        <h2>Redacted export preview</h2>
        <pre
          aria-label="Redacted metrics preview"
          style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
        >
          {JSON.stringify(state.records, null, 2)}
        </pre>
      </section>
    );
  }
  ctx.settingsCards.register({
    id: "metrics",
    title: "Metrics",
    group: "Privacy",
    component: MetricsSettings,
  });
  ctx.pages.register({
    id: "main",
    title: "Metrics preview",
    primary: true,
    component: MetricsSettings,
  });
}
