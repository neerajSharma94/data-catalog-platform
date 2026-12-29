"use client";

import { useQueryClient } from "@tanstack/react-query";
import { ExternalLink, FlaskConical, RotateCcw, X } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { toast } from "sonner";

import { Dialog } from "@/components/ui/overlays";
import { Button } from "@/components/ui/primitives";
import { useAuth } from "@/lib/auth";
import { REPO_URL } from "@/lib/demo";
import type { Role } from "@/lib/types";

const HIDDEN_KEY = "dcp-demo-banner";
const PASSWORD = "catalog-demo";

const PERSONAS: { role: Role; email: string; label: string }[] = [
  { role: "viewer", email: "viewer@example.com", label: "Viewer · Hannah Kim" },
  { role: "steward", email: "steward@example.com", label: "Steward · Marcus Chen" },
  { role: "admin", email: "admin@example.com", label: "Admin · Priya Raman" },
];

const listeners = new Set<() => void>();
function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
function readHidden() {
  try {
    return localStorage.getItem(HIDDEN_KEY) === "1";
  } catch {
    return false;
  }
}
function setHidden(hidden: boolean) {
  try {
    if (hidden) localStorage.setItem(HIDDEN_KEY, "1");
    else localStorage.removeItem(HIDDEN_KEY);
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}

function PersonaSwitcher() {
  const { user, login } = useAuth();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const current = PERSONAS.find((p) => p.email === user?.email);

  async function switchTo(email: string) {
    const persona = PERSONAS.find((p) => p.email === email);
    if (!persona || persona.email === user?.email) return;
    setBusy(true);
    try {
      await login(persona.email, PASSWORD);
      await queryClient.resetQueries();
      toast.success(`Now viewing as ${persona.label.replace(" · ", ": ")}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <label className="flex items-center gap-1.5">
      <span className="hidden text-muted sm:inline">Viewing as</span>
      <select
        aria-label="Demo persona"
        value={current?.email ?? ""}
        disabled={busy}
        onChange={(e) => void switchTo(e.target.value)}
        className="h-7 rounded-md border border-border bg-surface px-1.5 text-xs font-medium text-fg focus:border-accent focus:outline-none focus:ring-2 focus:ring-ring/40"
      >
        {!current && (
          <option value="" disabled>
            {user ? user.full_name : "Pick a persona"}
          </option>
        )}
        {PERSONAS.map((p) => (
          <option key={p.email} value={p.email}>
            {p.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function ResetButton() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex items-center gap-1 rounded-md px-1.5 py-1 text-muted hover:bg-surface-2 hover:text-fg"
      >
        <RotateCcw className="size-3.5" aria-hidden />
        <span className="hidden md:inline">Reset demo data</span>
        <span className="md:hidden">Reset</span>
      </button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Reset demo data?"
        description="Your edits, requests, dashboards and imports are stored in this browser. Resetting puts the sample catalogue back the way it was seeded."
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              loading={busy}
              onClick={async () => {
                setBusy(true);
                const { resetAll } = await import("./server");
                await resetAll();
                window.location.reload();
              }}
            >
              Reset demo data
            </Button>
          </>
        }
      >
        <p className="text-[13px] text-muted">You will be signed back in as the default steward persona.</p>
      </Dialog>
    </>
  );
}

/** "Live demo" bar with the persona switcher and reset. Dismissing it leaves a small pill. */
export function DemoBanner() {
  const hidden = useSyncExternalStore(subscribe, readHidden, () => false);

  if (hidden) {
    return (
      <button
        type="button"
        onClick={() => setHidden(false)}
        className="fixed bottom-4 left-4 z-40 flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1.5 text-xs font-medium text-muted shadow-md hover:text-fg"
        aria-label="Show demo controls"
      >
        <FlaskConical className="size-3.5 text-accent" aria-hidden /> Demo
      </button>
    );
  }

  return (
    <div
      role="region"
      aria-label="Live demo"
      className="relative z-40 border-b border-border bg-accent-soft/70 text-xs text-fg"
    >
      <div className="mx-auto flex min-h-9 max-w-[1600px] flex-wrap items-center gap-x-4 gap-y-1 px-4 py-1.5 lg:px-6">
        <p className="flex min-w-0 items-center gap-1.5">
          <FlaskConical className="size-3.5 shrink-0 text-accent" aria-hidden />
          <span>
            <strong className="font-semibold">Live demo:</strong> runs entirely in your browser with sample data.
          </span>
          <a
            href={REPO_URL}
            target="_blank"
            rel="noreferrer noopener"
            className="ml-1 inline-flex items-center gap-0.5 whitespace-nowrap font-medium text-accent-text hover:underline"
          >
            Run the full stack <ExternalLink className="size-3" aria-hidden />
          </a>
        </p>
        <div className="ml-auto flex items-center gap-2">
          <PersonaSwitcher />
          <ResetButton />
          <button
            type="button"
            onClick={() => setHidden(true)}
            className="rounded-md p-1 text-muted hover:bg-surface-2 hover:text-fg"
            aria-label="Dismiss demo banner"
          >
            <X className="size-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
