"use client";

import { Button, Card, EmptyState } from "@/components/ui/primitives";

export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <Card>
      <EmptyState
        title="Something went wrong"
        description={error.message || "An unexpected error occurred while rendering this page."}
        action={<Button onClick={reset}>Try again</Button>}
      />
    </Card>
  );
}
