/**
 * Fetch wrapper for the catalogue API.
 *
 * - The access token lives only in memory (never localStorage), so XSS can't exfiltrate a
 *   long-lived credential. The refresh token is an httpOnly cookie scoped to /api/auth.
 * - On a 401 the client performs a single-flight refresh and retries the request once.
 */

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type Listener = (token: string | null) => void;

// The demo build (NEXT_PUBLIC_DEMO=1) answers API calls in the browser. The check is written
// inline so the bundler can drop the demo code from normal builds.
const transport: typeof fetch =
  process.env.NEXT_PUBLIC_DEMO === "1"
    ? async (input, init) => (await import("@/demo/server")).demoFetch(input, init)
    : (input, init) => fetch(input, init);

let accessToken: string | null = null;
let refreshInFlight: Promise<string | null> | null = null;
const listeners = new Set<Listener>();

export function setAccessToken(token: string | null) {
  accessToken = token;
  listeners.forEach((l) => l(token));
}

export function getAccessToken() {
  return accessToken;
}

export function onTokenChange(listener: Listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function parseError(res: Response): Promise<ApiError> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* non-JSON error */
  }
  const err = (body as { error?: { code?: string; message?: string } } | null)?.error;
  if (err) {
    const { code, message, ...rest } = err as Record<string, unknown>;
    return new ApiError(res.status, String(code ?? "error"), String(message ?? res.statusText), rest);
  }
  const detail = (body as { detail?: unknown } | null)?.detail;
  if (Array.isArray(detail)) {
    // FastAPI request validation errors
    const first = detail[0] as { loc?: unknown[]; msg?: string };
    const field = first?.loc?.slice(1).join(".");
    return new ApiError(res.status, "validation_failed", field ? `${field}: ${first.msg}` : String(first?.msg));
  }
  return new ApiError(res.status, "error", res.statusText || "Request failed");
}

export async function refreshSession(): Promise<string | null> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const res = await transport("/api/auth/refresh", { method: "POST", credentials: "same-origin" });
        if (!res.ok) {
          setAccessToken(null);
          return null;
        }
        const body = (await res.json()) as { access_token: string };
        setAccessToken(body.access_token);
        return body.access_token;
      } catch {
        setAccessToken(null);
        return null;
      } finally {
        setTimeout(() => {
          refreshInFlight = null;
        }, 0);
      }
    })();
  }
  return refreshInFlight;
}

export interface RequestOptions extends Omit<RequestInit, "body"> {
  body?: unknown;
  query?: Record<string, string | number | boolean | string[] | null | undefined>;
}

export function buildQuery(query: RequestOptions["query"]): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) value.forEach((v) => params.append(key, v));
    else params.append(key, String(value));
  }
  const s = params.toString();
  return s ? `?${s}` : "";
}

export async function api<T>(path: string, options: RequestOptions = {}, retry = true): Promise<T> {
  const { body, query, headers, ...rest } = options;
  const isForm = typeof FormData !== "undefined" && body instanceof FormData;
  const res = await transport(`/api${path}${buildQuery(query)}`, {
    credentials: "same-origin",
    ...rest,
    headers: {
      ...(body !== undefined && !isForm ? { "Content-Type": "application/json" } : {}),
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
  });

  if (res.status === 401 && retry && !path.startsWith("/auth/")) {
    const token = await refreshSession();
    if (token) return api<T>(path, options, false);
  }
  if (!res.ok) throw await parseError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}
