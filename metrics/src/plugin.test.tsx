// @vitest-environment jsdom
import * as React from "react";
import { Context } from "@deepseek-ai/cordis";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { apply, inject } from "./index.tsx";
import {
  click,
  end,
  host,
  query,
  request,
  results,
  start,
  TEXT,
  WORK,
} from "./testkit.ts";

const ui = {
  Button: ({
    children,
    onClick,
    disabled,
  }: {
    children?: React.ReactNode;
    onClick?: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" disabled={disabled} onClick={onClick}>
      {children}
    </button>
  ),
  Input: ({
    value,
    onValueChange,
    "aria-label": label,
  }: {
    value: string;
    onValueChange(value: string): void;
    "aria-label"?: string;
  }) => (
    <input
      aria-label={label}
      value={value}
      onChange={(event) => onValueChange(event.currentTarget.value)}
    />
  ),
  Field: ({
    label,
    description,
    children,
  }: {
    label: React.ReactNode;
    description?: React.ReactNode;
    children?: React.ReactNode;
  }) => (
    <div>
      <p>{label}</p>
      <p>{description}</p>
      {children}
    </div>
  ),
  Switch: ({
    label,
    checked,
    onCheckedChange,
    disabled,
  }: {
    label: string;
    checked: boolean;
    disabled?: boolean;
    onCheckedChange(value: boolean): void;
  }) => (
    <label>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onCheckedChange(event.currentTarget.checked)}
      />
      {label}
    </label>
  ),
};
function provide(ctx: Context, name: string, value: unknown) {
  ctx.provide(name, value);
}
async function setup(withTelemetry = true) {
  const root = new Context(),
    h = host();
  let Page: React.ComponentType = () => null;
  const cards: { id: string; group: string }[] = [];
  provide(root, "react", React);
  provide(root, "ui", ui);
  const scopes = new Set<() => void>();
  const viewer = "a".repeat(64);
  provide(root, "relay", {
    snapshot: () => ({ status: "ready", scope: `${WORK}:${viewer}`, viewer }),
    subscribe(listener: () => void) {
      scopes.add(listener);
      return () => {
        scopes.delete(listener);
      };
    },
  });
  provide(root, "pages", {
    register(value: { component: React.ComponentType }) {
      Page = value.component;
    },
  });
  provide(root, "settingsCards", {
    register(value: { id: string; group: string }) {
      cards.push(value);
    },
  });
  if (withTelemetry) provide(root, "telemetry", h.telemetry);
  const fiber = root.plugin((ctx: Context) => apply(ctx));
  await fiber.await();
  return { root, fiber, h, cards, scopes, view: () => render(<Page />) };
}
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("uses optional host telemetry rather than a hard injection and renders a safe older-host state", async () => {
  expect(inject).not.toContain("telemetry");
  const f = await setup(false);
  f.view();
  expect(screen.getByText(/This host has no telemetry service/)).toBeDefined();
  expect(
    (
      screen.getByRole("checkbox", {
        name: "Enable collection for this activation",
      }) as HTMLInputElement
    ).disabled,
  ).toBe(true);
  expect(f.h.subscribe).not.toHaveBeenCalled();
  await act(() => f.fiber.dispose());
  await f.root.fiber.dispose();
});

it("requires settings then explicit opt-in, shows only redacted records, and scope-disposes listeners/providers/timers", async () => {
  vi.useFakeTimers();
  const f = await setup();
  f.view();
  expect(f.scopes.size).toBe(0);
  expect(f.cards).toEqual([
    expect.objectContaining({ id: "metrics", group: "Privacy" }),
  ]);
  expect(f.h.active()).toBe(0);
  expect(f.h.providers.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  expect(screen.getByText(/link them, including Counts batches/)).toBeDefined();
  expect(screen.getByRole("checkbox", {
    name: /Export redacted batches.*signed with your Buzz identity.*backend learns who sent them.*link them/,
  })).toBeDefined();
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: "Enable collection for this activation",
    }),
  );
  expect(f.h.active()).toBe(0);
  expect(screen.getByRole("alert").textContent).toContain(
    "Settings were not applied",
  );
  fireEvent.change(screen.getByLabelText("Allowed communities"), {
    target: { value: WORK },
  });
  fireEvent.click(screen.getByRole("button", { name: "Level 2 — Linked" }));
  fireEvent.click(
    screen.getByRole("button", {
      name: "Apply settings and clear pending data",
    }),
  );
  expect(f.h.active()).toBe(0);
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: "Enable collection for this activation",
    }),
  );
  expect(f.h.active()).toBe(3);
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: "Attach trace context to allowed relay requests",
    }),
  );
  expect(f.h.providers.size).toBe(1);
  act(() => {
    f.h.send("requests", request());
    f.h.send("search", start());
    f.h.send("search", query());
    f.h.send("search", results());
    f.h.send("search", click());
    f.h.send("search", end());
  });
  const preview =
    screen.getByLabelText("Redacted metrics preview").textContent ?? "";
  expect(preview).toContain("search_query");
  expect(preview).toContain("search_click");
  expect(preview).not.toContain(TEXT);
  expect(preview).not.toContain("queryText");
  expect(
    (
      screen.getByRole("checkbox", {
        name: /Export redacted batches to the configured backend\./,
      }) as HTMLInputElement
    ).disabled,
  ).toBe(true);
  expect(screen.getByText(/Queued message-search metrics/)).toBeDefined();
  // Granularity is an immediate privacy control, not a misleading draft
  // label while the previous Linked configuration keeps collecting.
  fireEvent.click(screen.getByRole("button", { name: "Level 1 — Counts" }));
  expect(screen.getByLabelText("Redacted metrics preview").textContent).toBe(
    "[]",
  );
  expect(f.h.providers.size).toBe(0);
  act(() => f.h.send("requests", request()));
  const counts =
    screen.getByLabelText("Redacted metrics preview").textContent ?? "";
  expect(counts).toContain("request_count");
  expect(counts).not.toMatch(
    /query_id|session_id|traceparent|duration_ms|community/,
  );
  fireEvent.click(screen.getByRole("button", { name: "Level 2 — Linked" }));
  act(() => {
    f.h.send("requests", request());
    f.h.send("search", start());
    f.h.send("search", query());
    f.h.send("search", results());
  });
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  await act(() => f.fiber.dispose());
  expect(f.scopes.size).toBe(0);
  expect(f.h.active()).toBe(0);
  expect(f.h.providers.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  expect(screen.getByLabelText("Redacted metrics preview").textContent).toBe(
    "[]",
  );
  await f.root.fiber.dispose();
});
