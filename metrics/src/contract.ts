import type { Context, HostRequest, HostResponse } from "@buzz/author";

export type Topic = "requests" | "ui" | "search";
export type TraceRequest = Readonly<{
  community: string;
  operation: string;
  priority: string;
}>;
export type TraceContext = Readonly<{ traceparent: string }>;
export type Telemetry = Readonly<{
  subscribe(topic: Topic, listener: (event: unknown) => void): () => void;
  registerTraceContextProvider?: (
    provider: (request: TraceRequest) => TraceContext | undefined,
  ) => () => void;
}>;
/** Structural extension while the bundled author package remains pinned. The
 * native host must implement the separate manifest signing grant; an older
 * host rejects the mode rather than receiving an unsigned fallback. */
export type SignedHostRequest = HostRequest & Readonly<{ auth: "nip98" }>;
export type ExportHostGrants = Readonly<{
  networkOrigins?: readonly string[];
  nip98Origins?: readonly string[];
}>;
export type ProtectedHost = Readonly<{
  requestOnce(
    input: SignedHostRequest,
    options: { callId: string; isEligible(): boolean },
  ): Promise<HostResponse>;
}>;
export type Own = (setup: () => () => void) => () => void;

/** Old author types intentionally remain pinned: optional new services are
 * discovered structurally, never required in inject on older hosts. */
export function capability(ctx: Context, name: string): unknown {
  try {
    return (ctx.reflect as unknown as { get(name: string): unknown }).get(name);
  } catch {
    return undefined;
  }
}
export function telemetryCapability(value: unknown): Telemetry | undefined {
  if (
    !value ||
    typeof value !== "object" ||
    typeof (value as Telemetry).subscribe !== "function"
  )
    return;
  return value as Telemetry;
}
export function protectedHostCapability(
  value: unknown,
): ProtectedHost | undefined {
  if (
    !value ||
    typeof value !== "object" ||
    typeof (value as ProtectedHost).requestOnce !== "function"
  )
    return;
  return value as ProtectedHost;
}
export function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
export function oneOf<const T extends readonly string[]>(
  value: unknown,
  values: T,
): T[number] | undefined {
  return typeof value === "string" && values.includes(value)
    ? value
    : undefined;
}
export function count(value: unknown, max = 1_000_000_000): number | undefined {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= max
    ? Math.round(value)
    : undefined;
}
export function id(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-zA-Z0-9._:-]{1,128}$/.test(value)
    ? value
    : undefined;
}
export function community(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 256) return;
  try {
    const url = new URL(value.replace(/^wss:/, "https:"));
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !["", "/"].includes(url.pathname)
    )
      return;
    return url.origin;
  } catch {
    return undefined;
  }
}
