/**
 * Fetch-level adapter for the demo build: `api()` hands every /api request to `demoFetch`
 * instead of the network, and gets back a real `Response` with the status codes and JSON
 * bodies the FastAPI backend would send.
 */

import { HttpError, login, ROUTES, unauthorized, userOut, type Ctx } from "./handlers";
import { getState, resetDemo, save, touch } from "./store";
import type { DemoState, FxUser } from "./types";

const SESSION_KEY = "dcp-demo-session";
const SIGNED_OUT = "signed-out";
export const DEFAULT_PERSONA = "steward@example.com";
const TOKEN_PREFIX = "demo.";

let queue: Promise<unknown> = Promise.resolve();

/** Requests are handled one at a time so a write and its save never interleave with another. */
function serialised<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

function json(status: number, payload: unknown): Response {
  if (status === 204 || payload === null) return new Response(null, { status });
  return new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });
}

function errorResponse(err: HttpError): Response {
  return json(err.status, { error: { code: err.code, message: err.message, ...err.details } });
}

function readSession(): string | null {
  try {
    return localStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

function writeSession(value: string | null) {
  try {
    if (value === null) localStorage.removeItem(SESSION_KEY);
    else localStorage.setItem(SESSION_KEY, value);
  } catch {
    /* storage disabled: the session lasts until the tab is reloaded */
  }
}

function userFromToken(state: DemoState, header: string | null): FxUser {
  const token = header?.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token?.startsWith(TOKEN_PREFIX)) throw unauthorized("Not authenticated");
  const user = state.users.find((u) => u.id === token.slice(TOKEN_PREFIX.length));
  if (!user || !user.is_active) throw unauthorized("User inactive or not found");
  return user;
}

function session(state: DemoState, user: FxUser) {
  return {
    access_token: `${TOKEN_PREFIX}${user.id}`,
    token_type: "bearer",
    expires_in: 900,
    user: userOut(state, user),
  };
}

function latency() {
  // A little network-like delay keeps loading states honest without slowing the demo down.
  return new Promise((r) => setTimeout(r, 40 + Math.random() * 80));
}

async function readBody(init: RequestInit | undefined): Promise<unknown> {
  const body = init?.body;
  if (body === undefined || body === null) return undefined;
  if (typeof FormData !== "undefined" && body instanceof FormData) return body;
  if (typeof body === "string") {
    try {
      return JSON.parse(body);
    } catch {
      throw new HttpError(422, "validation_failed", "Request body is not valid JSON");
    }
  }
  return undefined;
}

async function handle(url: URL, init: RequestInit | undefined): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  const path = url.pathname.replace(/^.*?\/api(?=\/)/, "").replace(/\/+$/, "");
  const headers = new Headers(init?.headers);
  const state = await getState();
  const now = Date.now();
  const base = { state, query: url.searchParams, params: [] as string[], now, changed: false };

  try {
    const body = await readBody(init);
    if (path === "/auth/login" && method === "POST") {
      const user = login({ ...base, body });
      writeSession(user.id);
      await save();
      return json(200, session(state, user));
    }
    if (path === "/auth/refresh" && method === "POST") {
      // Stands in for the httpOnly refresh cookie: first-time visitors are signed in as a
      // demo persona straight away; signing out sticks until they pick a persona again.
      let current = readSession();
      if (current === SIGNED_OUT) throw unauthorized("No refresh token");
      if (!current) {
        current = state.users.find((u) => u.email === DEFAULT_PERSONA)?.id ?? null;
        writeSession(current);
      }
      const user = state.users.find((u) => u.id === current && u.is_active);
      if (!user) throw unauthorized("User inactive or not found");
      return json(200, session(state, user));
    }
    if (path === "/auth/logout" && method === "POST") {
      writeSession(SIGNED_OUT);
      return json(204, null);
    }

    const user = userFromToken(state, headers.get("Authorization"));
    for (const [m, pattern, handler] of ROUTES) {
      if (m !== method) continue;
      const match = pattern.exec(path);
      if (!match) continue;
      const ctx: Ctx = { ...base, user, body, params: match.slice(1).map(decodeURIComponent) };
      const result = await handler(ctx);
      if (ctx.changed || method !== "GET") {
        touch();
        await save();
      }
      if (Array.isArray(result) && result.length === 2 && typeof result[0] === "number") {
        return json(result[0], result[1]);
      }
      return json(200, result);
    }
    return json(404, { detail: "Not Found" });
  } catch (err) {
    if (err instanceof HttpError) return errorResponse(err);
    console.warn("[demo] request failed", method, path, err);
    return json(500, { error: { code: "internal_error", message: "The demo backend hit an error" } });
  }
}

export async function demoFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const url = new URL(raw, window.location.origin);
  await latency();
  return serialised(() => handle(url, init));
}

/** Sign in as another persona without a password prompt (the banner's switcher). */
export function personaEmail(role: "viewer" | "steward" | "admin") {
  return `${role}@example.com`;
}

export async function resetAll() {
  await serialised(async () => {
    await resetDemo();
    writeSession(null);
  });
}
