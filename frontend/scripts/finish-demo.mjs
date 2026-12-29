// Post-build step for the static demo (npm run build:demo).
// Copies the seed fixture next to the export and refuses to ship anything that looks like a
// server-side secret or connection string.
import { copyFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const out = "out";
if (!existsSync(join(out, "index.html")) || !existsSync(join(out, "404.html"))) {
  console.error("finish-demo: run `NEXT_PUBLIC_DEMO=1 next build` first (out/index.html or out/404.html missing)");
  process.exit(1);
}
copyFileSync("src/demo/fixture.json", join(out, "demo-fixture.json"));
writeFileSync(join(out, ".nojekyll"), "");

const forbidden = [
  /postgres(?:ql)?(?:\+asyncpg)?:\/\//i,
  /redis:\/\//i,
  /JWT_SECRET/,
  /dev-only-change-me/,
  /API_INTERNAL_URL/,
  /INGESTION_SOURCES/,
  /BEGIN [A-Z ]*PRIVATE KEY/,
];
const problems = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const file = join(dir, name);
    if (statSync(file).isDirectory()) walk(file);
    else if (/\.(html|js|json|txt|css|map)$/.test(name)) {
      const text = readFileSync(file, "utf8");
      for (const pattern of forbidden) if (pattern.test(text)) problems.push(`${file}: ${pattern}`);
    }
  }
};
walk(out);
if (problems.length) {
  console.error("finish-demo: refusing to publish, found server-side values:\n" + problems.join("\n"));
  process.exit(1);
}
console.log("finish-demo: out/ is ready");
