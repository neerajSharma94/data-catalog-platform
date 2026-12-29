import Link from "next/link";

export default async function NotFound() {
  const page = (
    <main className="flex min-h-screen flex-col items-center justify-center gap-3 bg-bg px-6 text-center">
      <p className="font-mono text-sm text-muted">404</p>
      <h1 className="text-2xl font-semibold text-fg">Page not found</h1>
      <p className="max-w-sm text-sm text-muted">The page you were looking for doesn&apos;t exist or has moved.</p>
      <Link
        href="/"
        className="mt-2 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
      >
        Back to the catalogue
      </Link>
    </main>
  );
  if (process.env.NEXT_PUBLIC_DEMO === "1") {
    // Static demo: datasets and dashboards created in the browser have no exported page.
    const { DemoRouteFallback } = await import("@/demo/route-fallback");
    return <DemoRouteFallback notFound={page} />;
  }
  return page;
}
