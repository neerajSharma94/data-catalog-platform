/**
 * generateStaticParams for the demo's static export: one page per seeded dataset and dashboard.
 * Returns undefined outside the demo build, so the normal build keeps its dynamic routes.
 */
import { poolIds } from "./ids";

type Params = { id: string }[];

export function demoStaticParams(kind: "datasets" | "dashboards"): (() => Promise<Params>) | undefined {
  if (process.env.NEXT_PUBLIC_DEMO !== "1") return undefined;
  return async () => {
    const { readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const fixture = JSON.parse(await readFile(join(process.cwd(), "src/demo/fixture.json"), "utf8")) as Record<
      string,
      { id: string }[]
    >;
    return [...fixture[kind].map(({ id }) => id), ...poolIds(kind)].map((id) => ({ id }));
  };
}
