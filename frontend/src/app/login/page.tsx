"use client";

import { Database, GitBranch, Search, ShieldCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { Suspense, useEffect, useState } from "react";

import { Button, Input, Label } from "@/components/ui/primitives";
import { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";

const DEMO_ACCOUNTS = [
  { email: "admin@example.com", role: "Admin", who: "Priya · Platform Data Eng" },
  { email: "steward@example.com", role: "Data steward", who: "Marcus · Commerce Analytics" },
  { email: "viewer@example.com", role: "Viewer", who: "Hannah · Product Analytics" },
];
const DEMO_PASSWORD = "catalog-demo";

function LoginForm() {
  const { login, status } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const nextPath = () => {
    const next = new URLSearchParams(window.location.search).get("next");
    return next && next.startsWith("/") && !next.startsWith("//") ? next : "/";
  };

  useEffect(() => {
    if (status === "authenticated") router.replace(nextPath());
  }, [status, router]);

  async function submit(e: React.FormEvent, override?: { email: string; password: string }) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(override?.email ?? email, override?.password ?? password);
      router.replace(nextPath());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not sign in");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="w-full max-w-sm">
      <div className="mb-8 flex items-center gap-2 lg:hidden">
        <Logo />
      </div>
      <h1 className="text-2xl font-semibold tracking-tight">Sign in</h1>
      <p className="mt-1 text-sm text-muted">Use your work account, or pick a demo persona below.</p>
      <form onSubmit={(e) => submit(e)} className="mt-6 space-y-4">
        <div>
          <Label htmlFor="email">Email</Label>
          <Input
            id="email"
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="password">Password</Label>
          <Input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        {error && (
          <p role="alert" className="rounded-lg bg-critical-soft px-3 py-2 text-[13px] text-critical-text">
            {error}
          </p>
        )}
        <Button type="submit" variant="primary" className="w-full" loading={submitting}>
          Sign in
        </Button>
      </form>
      <div className="mt-8">
        <p className="mb-2 text-xs font-medium uppercase tracking-wide text-subtle">Demo accounts</p>
        <div className="space-y-2">
          {DEMO_ACCOUNTS.map((a) => (
            <button
              key={a.email}
              type="button"
              disabled={submitting}
              onClick={(e) => {
                setEmail(a.email);
                setPassword(DEMO_PASSWORD);
                void submit(e, { email: a.email, password: DEMO_PASSWORD });
              }}
              className="flex w-full items-center justify-between rounded-lg border border-border bg-surface px-3 py-2 text-left hover:border-accent hover:bg-accent-soft/40"
            >
              <span>
                <span className="block text-[13px] font-medium">{a.role}</span>
                <span className="block text-xs text-muted">{a.who}</span>
              </span>
              <span className="text-xs text-subtle">{a.email}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function Logo() {
  return (
    <>
      <span className="flex size-8 items-center justify-center rounded-lg bg-accent text-white">
        <Database className="size-4" />
      </span>
      <span className="text-[15px] font-semibold">Data Catalog</span>
    </>
  );
}

export default function LoginPage() {
  return (
    <div className="grid min-h-screen lg:grid-cols-[1.1fr_1fr]">
      <aside className="relative hidden overflow-hidden bg-[#0e1726] p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div className="flex items-center gap-2">
          <Logo />
        </div>
        <div className="max-w-md">
          <h2 className="text-3xl font-semibold leading-tight tracking-tight">
            Find trusted data, see where it comes from, and know what breaks when it changes.
          </h2>
          <ul className="mt-8 space-y-4 text-[15px] text-white/80">
            <li className="flex gap-3">
              <Search className="mt-0.5 size-5 text-[#84b9f3]" /> Typo-tolerant search across 150+ datasets, columns and
              tags
            </li>
            <li className="flex gap-3">
              <GitBranch className="mt-0.5 size-5 text-[#84b9f3]" /> Table and column-level lineage with impact analysis
            </li>
            <li className="flex gap-3">
              <ShieldCheck className="mt-0.5 size-5 text-[#84b9f3]" /> Certification, quality checks and audited access
              requests
            </li>
          </ul>
        </div>
        <p className="text-xs text-white/50">All data in this demo is fictional.</p>
        <div
          aria-hidden
          className="pointer-events-none absolute -right-40 -top-40 size-[520px] rounded-full bg-[#257de0]/25 blur-3xl"
        />
      </aside>
      <main className="flex items-center justify-center bg-surface p-8">
        <Suspense>
          <LoginForm />
        </Suspense>
      </main>
    </div>
  );
}
