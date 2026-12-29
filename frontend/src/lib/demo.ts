/**
 * Demo build flags. `NEXT_PUBLIC_DEMO=1` produces a static export that answers API calls in the
 * browser (src/demo); in every other build these are constants that strip the demo code out.
 */
export const IS_DEMO = process.env.NEXT_PUBLIC_DEMO === "1";

/** Prefix for plain <a href> links and static assets; Next adds it to <Link> on its own. */
export const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

export const REPO_URL = "https://github.com/neerajSharma94/data-catalog-platform";
