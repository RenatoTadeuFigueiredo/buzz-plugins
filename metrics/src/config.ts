import { community } from "./contract.ts";
export type Settings = Readonly<{
  enabled: boolean;
  level: 1 | 2;
  communities: readonly string[];
  tracing: boolean;
  exportEnabled: boolean;
  endpoint: string;
}>;
export const DEFAULTS: Settings = Object.freeze({
  enabled: false,
  level: 1,
  communities: Object.freeze([]),
  tracing: false,
  exportEnabled: false,
  endpoint: "",
});
export function exportOrigins(
  networkOrigins: readonly string[],
  nip98Origins: readonly string[] = [],
): readonly string[] {
  return Object.freeze(networkOrigins.filter((origin, index) => {
    try {
      const url = new URL(origin);
      return networkOrigins.indexOf(origin) === index && nip98Origins.includes(origin)
        && url.protocol === "https:" && !url.username && !url.password
        && !origin.includes("*") && url.origin === origin;
    } catch { return false; }
  }));
}
export function endpoint(
  value: string,
  origins: readonly string[],
  nip98Origins: readonly string[] = [],
): string | undefined {
  if (!value || value.length > 2048) return;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !exportOrigins(origins, nip98Origins).includes(url.origin)
    )
      return;
    return url.href;
  } catch {
    return undefined;
  }
}
export function settings(
  input: Settings,
  declaredOrigins: readonly string[],
  declaredNip98Origins: readonly string[] = [],
): Settings | undefined {
  if (input.level !== 1 && input.level !== 2) return;
  if (!Array.isArray(input.communities) || input.communities.length > 16)
    return;
  const allowed: string[] = [];
  for (const raw of input.communities) {
    const origin = community(raw);
    if (!origin) return;
    if (!allowed.includes(origin)) allowed.push(origin);
  }
  if (input.enabled && !allowed.length) return;
  if (typeof input.endpoint !== "string") return;
  const target = input.endpoint
    ? endpoint(input.endpoint, declaredOrigins, declaredNip98Origins)
    : "";
  if (input.endpoint && !target) return;
  if (input.exportEnabled && !target) return;
  return Object.freeze({
    enabled: input.enabled === true,
    level: input.level,
    communities: Object.freeze(allowed),
    tracing: input.tracing === true && input.level === 2,
    exportEnabled: input.exportEnabled === true,
    endpoint: target ?? "",
  });
}
