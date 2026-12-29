/**
 * Ids for datasets and dashboards created in the demo. The static export prerenders a page for
 * each of these (as well as for every seeded id), so new records get real, reloadable URLs
 * instead of falling back to 404.html. Past the pool, random UUIDs are used and the 404 page
 * renders them client-side.
 */

export type PoolKind = "datasets" | "dashboards";

export const POOL_SIZE: Record<PoolKind, number> = { datasets: 60, dashboards: 20 };
const PREFIX: Record<PoolKind, string> = { datasets: "de300000", dashboards: "db300000" };

export function poolId(kind: PoolKind, n: number) {
  return `${PREFIX[kind]}-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

export function poolIds(kind: PoolKind) {
  return Array.from({ length: POOL_SIZE[kind] }, (_, i) => poolId(kind, i + 1));
}
