"use client";

import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { useState } from "react";
import { Toaster, toast } from "sonner";

import { ApiError } from "@/lib/api";
import { AuthProvider } from "@/lib/auth";
import { ThemeProvider } from "@/lib/theme";

// Only the static demo build (NEXT_PUBLIC_DEMO=1) shows the "Live demo" bar; in other builds
// this is a constant and the demo code is left out of the bundle.
const DemoBanner =
  process.env.NEXT_PUBLIC_DEMO === "1" ? dynamic(() => import("@/demo/demo-banner").then((m) => m.DemoBanner)) : null;

export function Providers({ children }: { children: React.ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 15_000,
            refetchOnWindowFocus: false,
            retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
          },
        },
        // Every mutation error surfaces as a toast unless the caller handles it inline.
        mutationCache: new MutationCache({
          onError: (error, _vars, _ctx, mutation) => {
            if (mutation.meta?.silent) return;
            toast.error(error instanceof ApiError ? error.message : "Something went wrong");
          },
        }),
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <AuthProvider>
          {DemoBanner && <DemoBanner />}
          {children}
        </AuthProvider>
        <ThemedToaster />
      </ThemeProvider>
    </QueryClientProvider>
  );
}

function ThemedToaster() {
  return <Toaster position="bottom-right" richColors closeButton toastOptions={{ className: "text-sm" }} />;
}
