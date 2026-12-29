// Serves the static demo export (out/) the way GitHub Pages does: under the repository base
// path, with directory index files, trailing-slash redirects and 404.html for unknown paths.
// Usage: node scripts/serve-demo.mjs [port]   (default 3102)
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";

const port = Number(process.argv[2] ?? process.env.PORT ?? 3102);
const base = process.env.NEXT_PUBLIC_BASE_PATH ?? "/data-catalog-platform";
const root = join(process.cwd(), "out");
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

function send(res, status, file) {
  res.writeHead(status, { "Content-Type": types[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(res);
}

createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/" || url.pathname === base) {
    res.writeHead(301, { Location: `${base}/` });
    return res.end();
  }
  if (!url.pathname.startsWith(`${base}/`)) return send(res, 404, join(root, "404.html"));
  const rel = normalize(decodeURIComponent(url.pathname.slice(base.length))).replace(/^(\.\.[/\\])+/, "");
  const file = join(root, rel);
  if (existsSync(file) && statSync(file).isDirectory()) {
    if (!url.pathname.endsWith("/")) {
      res.writeHead(301, { Location: `${url.pathname}/${url.search}` });
      return res.end();
    }
    if (existsSync(join(file, "index.html"))) return send(res, 200, join(file, "index.html"));
  }
  if (existsSync(file) && statSync(file).isFile()) return send(res, 200, file);
  if (existsSync(`${file}.html`)) return send(res, 200, `${file}.html`);
  return send(res, 404, join(root, "404.html"));
}).listen(port, () => console.log(`Demo on http://localhost:${port}${base}/`));
