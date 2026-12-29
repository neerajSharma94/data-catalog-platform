// Text helpers ported from the backend so the demo produces the same strings.

/** Python's html.escape(value, quote=True). */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");
}

// --------------------------------------------------------------------------- strip_markdown
// Port of app.services.search.strip_markdown: block structure becomes punctuation so that
// snippets read as prose.

const INLINE_MD: [RegExp, string][] = [
  [/!?\[([^\]]*)\]\([^)]*\)/g, "$1"],
  [/\*{1,3}(\S(?:.*?\S)?)\*{1,3}/g, "$1"],
  [new RegExp("(?<!\\w)_{1,3}(\\S(?:.*?\\S)?)_{1,3}(?!\\w)", "g"), "$1"],
  [/~~(.+?)~~/g, "$1"],
  [/<[^>]+>/g, ""],
];
const CODE_SPAN = /(`[^`]*`)/;
const FENCE = new RegExp("^\\s*(```|~~~)[\\s\\S]*?^\\s*\\1\\s*$", "gm");
const HEADING = /^#{1,6}\s+(.+?)[\s#]*$/;
const LIST_ITEM = /^(?:[-*+]|\d+[.)])\s+(.*)$/;
const QUOTE = /^>\s?/;
const TABLE_RULE = /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/;
const HR = /^([-*_])(\s*\1){2,}$/;

function inline(text: string): string {
  const parts: string[] = [];
  for (const segment of text.split(CODE_SPAN)) {
    if (segment.startsWith("`") && segment.endsWith("`") && segment.length > 1) {
      parts.push(segment.slice(1, -1));
      continue;
    }
    let plain = segment;
    for (const [pattern, repl] of INLINE_MD) plain = plain.replace(pattern, repl);
    parts.push(plain);
  }
  return parts.join("").replace(/\s+/g, " ").trim();
}

function sentence(text: string): string {
  return !text || ".!?:;".includes(text[text.length - 1]) ? text : `${text}.`;
}

export function stripMarkdown(text: string): string {
  const lines = text.replace(FENCE, "\n").split(/\r?\n/);
  const blocks: string[] = [];
  const paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) {
      blocks.push(sentence(inline(paragraph.join(" "))));
      paragraph.length = 0;
    }
  };
  lines.forEach((raw, i) => {
    const line = raw.trim().replace(QUOTE, "").trim();
    if (!line || HR.test(line) || TABLE_RULE.test(line)) {
      flush();
      return;
    }
    if (line.startsWith("|") || (line.match(/\|/g)?.length ?? 0) >= 2) {
      flush();
      const next = i + 1 < lines.length ? lines[i + 1].trim() : "";
      if (TABLE_RULE.test(next)) return;
      const cells = line
        .replace(/^\|+|\|+$/g, "")
        .split("|")
        .map(inline)
        .filter(Boolean);
      if (cells.length)
        blocks.push(sentence(cells.length === 1 ? cells[0] : `${cells[0]}: ${cells.slice(1).join(", ")}`));
      return;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      blocks.push(inline(heading[1]).replace(/:+$/, "") + ":");
      return;
    }
    const item = LIST_ITEM.exec(line);
    if (item) {
      flush();
      blocks.push(sentence(inline(item[1])));
      return;
    }
    paragraph.push(line);
  });
  flush();
  return blocks.filter(Boolean).join(" ");
}

// --------------------------------------------------------------------------- analyzers
// Approximations of the OpenSearch analyzers in INDEX_BODY.

const SPLIT = new RegExp("[^\\p{L}\\p{N}]+", "u");

function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/** `ident` analyzer: split identifiers like fct_orders_daily into words. */
export function identTokens(value: string): string[] {
  return fold(value).split(SPLIT).filter(Boolean);
}

const STOPWORDS = new Set(
  (
    "a an and are as at be but by for if in into is it no not of on or such that the their then there these " +
    "they this to was will with"
  ).split(" "),
);

/** Light English stemming (plurals and possessives), standing in for the `english` analyzer. */
export function stem(token: string): string {
  let t = token.endsWith("'s") ? token.slice(0, -2) : token;
  if (t.length > 4 && t.endsWith("ies")) t = `${t.slice(0, -3)}y`;
  else if (t.length > 4 && t.endsWith("sses")) t = t.slice(0, -2);
  else if (t.length > 3 && t.endsWith("s") && !t.endsWith("ss") && !t.endsWith("us") && !t.endsWith("is"))
    t = t.slice(0, -1);
  return t;
}

/** `english` analyzer stand-in: tokens with stopwords removed (positions preserved) and stemmed. */
export function proseTokens(value: string): (string | null)[] {
  return fold(value)
    .split(SPLIT)
    .filter(Boolean)
    .map((t) => (STOPWORDS.has(t) ? null : stem(t)));
}

/** Allowed edits for `fuzziness: AUTO`. */
export function autoFuzziness(term: string): number {
  if (term.length <= 2) return 0;
  return term.length <= 5 ? 1 : 2;
}

/** Optimal string alignment distance (Damerau-Levenshtein with adjacent transpositions). */
export function editDistance(a: string, b: string, max = 2): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const prev2: number[] = new Array(b.length + 1).fill(0);
  let prev: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur: number[] = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      rowMin = Math.min(rowMin, v);
    }
    for (let j = 0; j <= b.length; j++) prev2[j] = prev[j];
    prev = cur;
    if (rowMin > max) return max + 1;
  }
  return prev[b.length];
}

/**
 * How well a query term matches an indexed token, as OpenSearch's fuzzy rewrite scores it:
 * 1 for an exact match, less for each edit, 0 for no match. prefix_length is 1.
 */
export function fuzzyWeight(term: string, token: string, fuzzy = true): number {
  if (term === token) return 1;
  if (!fuzzy) return 0;
  const max = autoFuzziness(term);
  if (max === 0 || token[0] !== term[0]) return 0;
  const d = editDistance(term, token, max);
  if (d > max) return 0;
  return Math.max(0.1, 1 - d / Math.min(term.length, token.length));
}

// --------------------------------------------------------------------------- titles
// Port of app.services.ingestion.humanise.

const ACRONYMS = new Set(
  (
    "id sla api etl sql url ip pii bi ml kpi ltv utm sku gmv nps csat roi aov cac mrr arr dau mau crm dq fx gl ar " +
    "ap vat aml kyc gdpr"
  ).split(" "),
);
const MINOR = new Set("a an and by for in of or per the to vs".split(" "));
const PREFIXES: Record<string, string> = { fct: "Fact:", dim: "Dimension:", stg: "Staging:", agg: "Aggregate:" };

function word(w: string): string {
  const lower = w.toLowerCase();
  if (ACRONYMS.has(lower)) return lower.toUpperCase();
  if (lower.endsWith("s") && ACRONYMS.has(lower.slice(0, -1)) && lower.length > 2)
    return `${lower.slice(0, -1).toUpperCase()}s`;
  return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
}

export function humanise(identifier: string): string {
  let words = identifier.split(/[_\-\s]+/).filter(Boolean);
  const prefix = words.length ? PREFIXES[words[0]] : undefined;
  if (prefix) words = words.slice(1);
  const titled = words.map((w, i) => (i > 0 && MINOR.has(w.toLowerCase()) ? w.toLowerCase() : word(w)));
  return (prefix ? [prefix, ...titled] : titled).join(" ");
}

/** Port of app.services.ingestion.detect_pii. */
const PII_PATTERNS: [RegExp, string][] = [
  [/e[-_]?mail/, "contact"],
  [/phone|mobile|msisdn/, "contact"],
  [/(first|last|full|given|family)_?name|surname/, "identity"],
  [/ssn|national_id|passport|tax_id/, "government_id"],
  [/birth|dob\b/, "identity"],
  [/ip_addr|ip_address|device_id/, "online_identifier"],
  [/address|street|postcode|zip_?code/, "location"],
  [/card_number|iban|account_number/, "financial"],
];

export function detectPii(columnName: string): string | null {
  const name = columnName.toLowerCase();
  for (const [pattern, category] of PII_PATTERNS) if (pattern.test(name)) return category;
  return null;
}
