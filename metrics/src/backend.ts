import type { ProtectedHost } from "./contract.ts";
import { endpoint, exportOrigins } from "./config.ts";
import type { MetricsBackend } from "./collector.ts";

/** Distributor supplies the manifest origins. Never use global fetch or a relay
 * endpoint, and never fall back to an older uncancellable host request API. */
export function hostBackend(
  host: ProtectedHost | undefined,
  declaredOrigins: readonly string[],
  declaredNip98Origins: readonly string[] = [],
): MetricsBackend | undefined {
  if (!host || !exportOrigins(declaredOrigins, declaredNip98Origins).length) return;
  return {
    async send(target, records, context) {
      const url = endpoint(target, declaredOrigins, declaredNip98Origins);
      if (!url || context.signal.aborted || !context.isEligible())
        throw new Error("Export unavailable");
      const response = await host.requestOnce(
        {
          url,
          method: "POST",
          auth: "nip98",
          timeoutMs: 10_000,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ schema: 1, records }),
        },
        {
          callId: crypto.randomUUID(),
          isEligible: () => !context.signal.aborted && context.isEligible(),
        },
      );
      if (
        context.signal.aborted ||
        !context.isEligible() ||
        response.status < 200 ||
        response.status >= 300
      )
        throw new Error("Export dropped");
      // Do not retain or display response bodies/headers or arbitrary errors.
    },
  };
}
