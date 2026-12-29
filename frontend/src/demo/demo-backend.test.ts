import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import fixtureJson from "./fixture.json";
import { demoFetch } from "./server";
import type { Fixture } from "./types";

/**
 * Drives the in-browser demo backend through the same fetch interface the app uses, seeded from
 * the real fixture. jsdom has no IndexedDB, so state simply lives in memory for the run.
 */

const fixture = fixtureJson as unknown as Fixture;
const idOf = (name: string) => fixture.datasets.find((d) => d.name === name)!.id;

let token = "";

async function call<T = Record<string, unknown>>(path: string, init: RequestInit = {}) {
  const res = await demoFetch(`/api${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  const body = res.status === 204 ? null : ((await res.json()) as T);
  return { status: res.status, body: body as T };
}

async function signIn(email: string) {
  const { body } = await call<{ access_token: string }>("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password: "catalog-demo" }),
  });
  token = body.access_token;
}

beforeAll(async () => {
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith("/demo-fixture.json")) return new Response(JSON.stringify(fixture));
    return realFetch(input, init);
  });
  await signIn("steward@example.com");
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("demo backend", () => {
  it("signs first-time visitors in without a password", async () => {
    localStorage.removeItem("dcp-demo-session");
    const { status, body } = await call<{ user: { email: string } }>("/auth/refresh", { method: "POST" });
    expect(status).toBe(200);
    expect(body.user.email).toBe("steward@example.com");
  });

  it("searches with typo tolerance and facets", async () => {
    const { body } = await call<{
      total: number;
      items: { name: string }[];
      facets: Record<string, { value: string; count: number }[]>;
    }>("/search?q=ordrs");
    expect(body.total).toBeGreaterThan(0);
    expect(body.items.map((i) => i.name)).toContain("fct_orders");
    expect(body.facets.domain.some((f) => f.value === "sales")).toBe(true);
  });

  it("returns prefix suggestions with highlights", async () => {
    const { body } = await call<{ name: string; title_highlight: string }[]>("/search/suggest?q=ord");
    expect(body.length).toBeGreaterThan(0);
    expect(body[0].title_highlight).toContain("<mark>Ord</mark>");
  });

  it("reports downstream impact with teams and dashboards", async () => {
    const { status, body } = await call<{
      total: number;
      teams: { team: { name: string } }[];
      dashboards: { name: string }[];
    }>(`/datasets/${idOf("stg_orders")}/impact`);
    expect(status).toBe(200);
    expect(body.total).toBeGreaterThan(0);
    expect(body.teams.length).toBeGreaterThan(0);
    expect(body.dashboards.length).toBeGreaterThan(0);
  });

  it("records a field-level diff and rejects stale versions", async () => {
    const id = idOf("fct_orders");
    const { body: before } = await call<{ version: number; tags: string[] }>(`/datasets/${id}`);
    const tags = [...before.tags, "demo-test"];

    const saved = await call<{ version: number }>(`/datasets/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ expected_version: before.version, tags }),
    });
    expect(saved.status).toBe(200);
    expect(saved.body.version).toBe(before.version + 1);

    const { body: hist } = await call<{ items: { summary: string; changes: { field: string }[] }[] }>(
      `/datasets/${id}/history`,
    );
    expect(hist.items[0].summary).toBe("Changed tags");
    expect(hist.items[0].changes.map((c) => c.field)).toEqual(["tags"]);

    const stale = await call<{ error: { code: string; current_version: number } }>(`/datasets/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ expected_version: before.version, title: "Stale edit" }),
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.current_version).toBe(before.version + 1);
  });

  it("enforces roles", async () => {
    await signIn("viewer@example.com");
    const res = await call(`/datasets/${idOf("fct_orders")}/certification`, {
      method: "POST",
      body: JSON.stringify({ certified: false }),
    });
    expect(res.status).toBe(403);
    await signIn("steward@example.com");
  });
});
