import { delay, http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";

import { server } from "@/test/server";

import { ApiError, api, buildQuery, setAccessToken } from "./api";

describe("api client", () => {
  beforeEach(() => setAccessToken(null));

  it("sends the bearer token and parses JSON", async () => {
    setAccessToken("token-1");
    server.use(
      http.get("*/api/datasets/1", ({ request }) => HttpResponse.json({ auth: request.headers.get("authorization") })),
    );
    await expect(api("/datasets/1")).resolves.toEqual({ auth: "Bearer token-1" });
  });

  it("refreshes once on 401 and retries the request with the new token", async () => {
    setAccessToken("expired");
    let refreshes = 0;
    server.use(
      http.post("*/api/auth/refresh", async () => {
        refreshes += 1;
        await delay(50);
        return HttpResponse.json({ access_token: "fresh", user: {} });
      }),
      http.get("*/api/stats/overview", ({ request }) =>
        request.headers.get("authorization") === "Bearer fresh"
          ? HttpResponse.json({ ok: true })
          : HttpResponse.json({ error: { code: "unauthorized", message: "expired" } }, { status: 401 }),
      ),
    );
    // Two concurrent requests share a single refresh (rotation-safe).
    const [a, b] = await Promise.all([api("/stats/overview"), api("/stats/overview")]);
    expect(a).toEqual({ ok: true });
    expect(b).toEqual({ ok: true });
    expect(refreshes).toBe(1);
  });

  it("surfaces the server's error envelope as ApiError", async () => {
    server.use(
      http.patch("*/api/datasets/1", () =>
        HttpResponse.json(
          { error: { code: "conflict", message: "Dataset was modified by someone else.", current_version: 4 } },
          { status: 409 },
        ),
      ),
    );
    const err = await api("/datasets/1", { method: "PATCH", body: { expected_version: 3 } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, code: "conflict", details: { current_version: 4 } });
  });

  it("builds repeated query parameters and skips empty values", () => {
    expect(buildQuery({ q: "orders", domain: ["sales", "risk"], page: 2, column: null, empty: "" })).toBe(
      "?q=orders&domain=sales&domain=risk&page=2",
    );
  });
});
