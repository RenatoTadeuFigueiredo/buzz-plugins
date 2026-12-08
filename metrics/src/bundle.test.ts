import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { checkPlugin } from "../../indexer/check-plugin.ts";
import { scanPlugin } from "../../indexer/audit.ts";
import { parseManifest } from "../../indexer/manifest.ts";
import { TEXT, WORK, PERSONAL, TARGET } from "./testkit.ts";

const folder = new URL("../", import.meta.url);
const read = (name: string) => readFileSync(new URL(name, folder), "utf8");
it("builds one self-contained default-off plugin that passes the repository's content/listing/audit checks", async () => {
  const text = read("plugin.js");
  const manifest = read("manifest.json");
  const parsed = parseManifest(manifest);
  if (!("manifest" in parsed)) throw new Error("Invalid manifest");
  expect(parsed.manifest.host.networkOrigins).toEqual([]);
  expect(JSON.parse(manifest).host).toEqual({ networkOrigins: [] });
  expect(
    scanPlugin(
      {
        text,
        bytes: statSync(new URL("plugin.js", folder)).size,
        truncated: false,
      },
      parsed.manifest.host,
    ),
  ).toEqual([]);
  // Content check only: the CLI's actual commit/push gate cannot pass until
  // the local publisher commits the indexed patch. Do not falsify that state.
  const findings = checkPlugin({
    manifest,
    plugin: { text, bytes: Buffer.byteLength(text) },
    listing: read("buzz-listing.yaml"),
    readme: true,
  });
  expect(findings.filter((finding) => finding.level === "fail")).toEqual([]);
  expect(text).not.toContain(TEXT);
  expect(text).not.toContain(WORK);
  expect(text).not.toContain(PERSONAL);
  expect(text).not.toContain(TARGET);
  const module = await import(
    /* @vite-ignore */ new URL("plugin.js", folder).href
  );
  expect(Object.keys(module).sort()).toEqual(["apply", "inject"]);
  const telemetry = {
    subscribe: vi.fn(),
    registerTraceContextProvider: vi.fn(),
  };
  const get = (name: string) => (name === "telemetry" ? telemetry : undefined);
  const page = vi.fn(),
    card = vi.fn(),
    stops: (() => void)[] = [];
  module.apply({
    react: {},
    reflect: { get },
    pages: { register: page },
    settingsCards: { register: card },
    effect(setup: () => () => void) {
      const stop = setup();
      stops.push(stop);
      return stop;
    },
  });
  expect(page).toHaveBeenCalledOnce();
  expect(card).toHaveBeenCalledOnce();
  expect(telemetry.subscribe).not.toHaveBeenCalled();
  expect(telemetry.registerTraceContextProvider).not.toHaveBeenCalled();
  for (const stop of stops.reverse()) stop();
  expect(fileURLToPath(folder)).toContain("metrics");
});
