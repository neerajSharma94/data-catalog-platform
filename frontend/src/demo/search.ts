/**
 * In-browser stand-in for the OpenSearch index and the queries in app/services/search.py.
 *
 * Same fields and boosts, fuzzy matching with `fuzziness: AUTO` and prefix_length 1, the
 * `2<75%` minimum-should-match rule per field (best_fields), a phrase clause, an exact-name
 * boost, the same function_score multipliers (certified x1.5, failing x0.8, log2p of the
 * downstream count), disjunctive facets, highlights and a term-suggester style "did you mean".
 * Scores are BM25-like rather than identical to Lucene's, so the order of close results can
 * differ from the real stack.
 */

import type { FacetValue, SearchHit, SearchResponse, Suggestion } from "@/lib/types";

import type { DemoState, FxDataset } from "./types";
import { stateGeneration } from "./store";
import { escapeHtml, fuzzyWeight, identTokens, proseTokens, stripMarkdown } from "./text";

type Kind = "ident" | "prose";

interface FieldDef {
  key: string;
  boost: number;
  kind: Kind;
  values: (d: Doc) => string[];
}

interface Doc {
  id: string;
  urn: string;
  name: string;
  title: string;
  description: string;
  domain: string;
  owner_team: string;
  owner_team_name: string;
  tags: string[];
  dataset_type: FxDataset["dataset_type"];
  source_system: string;
  update_frequency: FxDataset["update_frequency"];
  quality_status: FxDataset["quality_status"];
  certified: boolean;
  has_pii: boolean;
  column_names: string[];
  column_descriptions: string[];
  row_count: number | null;
  downstream_count: number;
  last_refreshed_at: string | null;
  updated_at: string;
}

interface AnalyzedField {
  /** token -> term frequency */
  tf: Map<string, number>;
  /** positional tokens (null = removed stopword), for phrase matching */
  positions: (string | null)[];
  length: number;
}

interface Indexed {
  doc: Doc;
  fields: Record<string, AnalyzedField>;
}

const FIELDS: FieldDef[] = [
  { key: "name", boost: 4, kind: "ident", values: (d) => [d.name] },
  { key: "title", boost: 3, kind: "prose", values: (d) => [d.title] },
  { key: "title.words", boost: 3, kind: "ident", values: (d) => [d.title] },
  { key: "tags.text", boost: 2.5, kind: "ident", values: (d) => d.tags },
  { key: "urn.text", boost: 2, kind: "ident", values: (d) => [d.urn] },
  { key: "column_names", boost: 1.5, kind: "ident", values: (d) => d.column_names },
  { key: "description", boost: 1, kind: "prose", values: (d) => [d.description] },
  { key: "column_descriptions", boost: 0.5, kind: "prose", values: (d) => d.column_descriptions },
];
const PHRASE_FIELDS: [string, number][] = [
  ["title", 4],
  ["description", 1],
];

export const FACETS: Record<string, { field: (d: Doc) => string[]; kind: "terms" | "bool" }> = {
  domain: { field: (d) => [d.domain], kind: "terms" },
  owner: { field: (d) => [d.owner_team], kind: "terms" },
  tags: { field: (d) => d.tags, kind: "terms" },
  type: { field: (d) => [d.dataset_type], kind: "terms" },
  quality: { field: (d) => [d.quality_status], kind: "terms" },
  certified: { field: (d) => [String(d.certified)], kind: "bool" },
  pii: { field: (d) => [String(d.has_pii)], kind: "bool" },
};

const K1 = 1.2;
const B = 0.75;

class Index {
  docs: Indexed[] = [];
  df: Record<string, Map<string, number>> = {};
  avgLen: Record<string, number> = {};

  constructor(docs: Doc[]) {
    for (const f of FIELDS) this.df[f.key] = new Map();
    const totals: Record<string, number> = {};
    for (const doc of docs) {
      const fields: Record<string, AnalyzedField> = {};
      for (const f of FIELDS) {
        const positions: (string | null)[] = [];
        for (const v of f.values(doc)) positions.push(...(f.kind === "ident" ? identTokens(v) : proseTokens(v)));
        const tf = new Map<string, number>();
        for (const t of positions) if (t) tf.set(t, (tf.get(t) ?? 0) + 1);
        const length = positions.filter(Boolean).length;
        fields[f.key] = { tf, positions, length };
        totals[f.key] = (totals[f.key] ?? 0) + length;
        for (const t of tf.keys()) this.df[f.key].set(t, (this.df[f.key].get(t) ?? 0) + 1);
      }
      this.docs.push({ doc, fields });
    }
    for (const f of FIELDS) this.avgLen[f.key] = docs.length ? totals[f.key] / docs.length || 1 : 1;
  }

  idf(field: string, token: string) {
    const n = this.docs.length;
    const df = this.df[field].get(token) ?? 0;
    return Math.log(1 + (n - df + 0.5) / (df + 0.5));
  }

  /** Score of the multi_match best_fields clause, or 0 when no field satisfies minimum_should_match. */
  bestFields(item: Indexed, identTerms: string[], proseTerms: string[]): number {
    let best = 0;
    for (const f of FIELDS) {
      const terms = f.kind === "ident" ? identTerms : proseTerms;
      if (!terms.length) continue;
      const required = terms.length <= 2 ? terms.length : Math.floor(terms.length * 0.75);
      const field = item.fields[f.key];
      if (!field.length) continue;
      let matched = 0;
      let score = 0;
      for (const term of terms) {
        let bestTerm = 0;
        for (const [token, tf] of field.tf) {
          const w = fuzzyWeight(term, token);
          if (!w) continue;
          const norm = (tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * field.length) / this.avgLen[f.key]));
          bestTerm = Math.max(bestTerm, w * this.idf(f.key, token) * norm);
        }
        if (bestTerm > 0) {
          matched += 1;
          score += bestTerm;
        }
      }
      if (matched >= required && matched > 0) best = Math.max(best, f.boost * score);
    }
    return best;
  }

  /** Phrase clause (slop 2) on title and description. */
  phrase(item: Indexed, query: (string | null)[]): number {
    const terms = query.map((t, i) => [t, i] as const).filter((x): x is readonly [string, number] => !!x[0]);
    if (!terms.length) return 0;
    let total = 0;
    for (const [key, boost] of PHRASE_FIELDS) {
      const pos = item.fields[key].positions;
      let found = false;
      for (let start = 0; start < pos.length && !found; start++) {
        if (pos[start] !== terms[0][0]) continue;
        let slop = 0;
        let last = start;
        let ok = true;
        for (let k = 1; k < terms.length; k++) {
          const expected = last + (terms[k][1] - terms[k - 1][1]);
          let hit = -1;
          for (let p = Math.max(0, expected - 2); p <= expected + 2 && p < pos.length; p++) {
            if (pos[p] === terms[k][0] && p !== last) {
              hit = p;
              break;
            }
          }
          if (hit < 0) {
            ok = false;
            break;
          }
          slop += Math.abs(hit - expected);
          last = hit;
        }
        if (ok && slop <= 2) found = true;
      }
      if (found) total += boost * terms.reduce((s, [t]) => s + this.idf(key, t), 0);
    }
    return total;
  }
}

let cache: { gen: number; index: Index } | null = null;

function buildDocs(state: DemoState): Doc[] {
  const teams = new Map(state.teams.map((t) => [t.id, t]));
  const downstream = new Map<string, number>();
  for (const e of state.edges) downstream.set(e.upstream_id, (downstream.get(e.upstream_id) ?? 0) + 1);
  return state.datasets.map((d) => {
    const team = teams.get(d.owner_team_id);
    return {
      id: d.id,
      urn: d.urn,
      name: d.name,
      title: d.title,
      description: stripMarkdown(d.description),
      domain: d.domain,
      owner_team: team?.slug ?? "",
      owner_team_name: team?.name ?? "",
      tags: [...d.tags],
      dataset_type: d.dataset_type,
      source_system: d.source_system,
      update_frequency: d.update_frequency,
      quality_status: d.quality_status,
      certified: d.certified,
      has_pii: d.columns.some((c) => c.is_pii),
      column_names: d.columns.map((c) => c.name),
      column_descriptions: d.columns.map((c) => c.description).filter(Boolean),
      row_count: d.row_count,
      downstream_count: downstream.get(d.id) ?? 0,
      last_refreshed_at: d.last_refreshed_at,
      updated_at: d.updated_at,
    };
  });
}

function getIndex(state: DemoState): Index {
  const gen = stateGeneration();
  if (!cache || cache.gen !== gen) cache = { gen, index: new Index(buildDocs(state)) };
  return cache.index;
}

function functionScore(doc: Doc): number {
  return (
    (doc.certified ? 1.5 : 1) * (doc.quality_status === "failing" ? 0.8 : 1) * Math.log10(2 + doc.downstream_count)
  );
}

function uniq(values: string[]) {
  return [...new Set(values)];
}

// --------------------------------------------------------------------------- highlighting

const WORD = new RegExp("[\\p{L}\\p{N}]+", "gu");

function markTokens(value: string, matches: (token: string) => boolean): string | null {
  let out = "";
  let last = 0;
  let any = false;
  for (const m of value.matchAll(WORD)) {
    const raw = m[0];
    const idx = m.index ?? 0;
    if (!matches(raw)) continue;
    out += escapeHtml(value.slice(last, idx)) + `<mark>${escapeHtml(raw)}</mark>`;
    last = idx + raw.length;
    any = true;
  }
  return any ? out + escapeHtml(value.slice(last)) : null;
}

function fragment(value: string, matches: (token: string) => boolean, size = 180): string | null {
  let first = -1;
  for (const m of value.matchAll(WORD)) {
    if (matches(m[0])) {
      first = m.index ?? 0;
      break;
    }
  }
  if (first < 0) return null;
  // Start at the beginning of the sentence holding the first match, as the unified highlighter does.
  let start = 0;
  for (const m of value.slice(0, first).matchAll(/[.!?]\s+/g)) start = (m.index ?? 0) + m[0].length;
  if (first - start > size - 40) start = Math.max(0, value.lastIndexOf(" ", first - 40) + 1);
  let end = Math.min(value.length, start + size);
  if (end < value.length) {
    const space = value.lastIndexOf(" ", end);
    if (space > first) end = space;
  }
  return markTokens(value.slice(start, end).trim(), matches);
}

function highlights(doc: Doc, identTerms: string[], proseTerms: string[]): Record<string, string[]> {
  const identMatch = (raw: string) => identTokens(raw).some((tok) => identTerms.some((t) => fuzzyWeight(t, tok) > 0));
  const proseMatch = (raw: string) =>
    proseTokens(raw).some((tok) => !!tok && proseTerms.some((t) => fuzzyWeight(t, tok) > 0));
  const out: Record<string, string[]> = {};
  const title = markTokens(doc.title, identMatch);
  if (title) out.title = [title];
  const name = markTokens(doc.name, identMatch);
  if (name) out.name = [name];
  const description = fragment(doc.description, proseMatch);
  if (description) out.description = [description];
  const columns = doc.column_names
    .map((c) => markTokens(c, identMatch))
    .filter((c): c is string => !!c)
    .slice(0, 3);
  if (columns.length) out.column_names = columns;
  const tags = doc.tags.map((t) => markTokens(t, identMatch)).filter((t): t is string => !!t);
  if (tags.length) out.tags = tags;
  return out;
}

// --------------------------------------------------------------------------- search

export interface SearchInput {
  q: string;
  filters: Record<string, string[]>;
  sort: string;
  page: number;
  size: number;
  updatedSince?: string | null;
}

function passes(doc: Doc, facet: string, values: string[]) {
  const have = FACETS[facet].field(doc);
  return have.some((v) => values.includes(v));
}

function didYouMean(index: Index, q: string): string | null {
  const df = index.df.name;
  let changed = false;
  const words = identTokens(q).map((token) => {
    if (token.length < 3) return token;
    const own = df.get(token) ?? 0;
    let best: { text: string; score: number; freq: number } | null = null;
    for (const [candidate, freq] of df) {
      if (freq <= own || candidate === token || candidate[0] !== token[0]) continue;
      const w = fuzzyWeight(token, candidate);
      if (!w) continue;
      if (!best || w > best.score || (w === best.score && freq > best.freq)) best = { text: candidate, score: w, freq };
    }
    if (!best) return token;
    changed = true;
    return best.text;
  });
  const corrected = words.join(" ");
  return changed && corrected.toLowerCase() !== q.trim().toLowerCase() ? corrected : null;
}

export function search(state: DemoState, input: SearchInput): SearchResponse {
  const started = performance.now();
  const index = getIndex(state);
  const q = input.q.trim();
  const identTerms = uniq(identTokens(q));
  const proseQuery = proseTokens(q);
  const proseTerms = uniq(proseQuery.filter((t): t is string => !!t));
  const since = input.updatedSince ? Date.parse(input.updatedSince) : null;

  // Query phase: text relevance plus function_score.
  const scored: { doc: Doc; score: number }[] = [];
  for (const item of index.docs) {
    const doc = item.doc;
    if (since !== null && Date.parse(doc.updated_at) < since) continue;
    let score = 1;
    if (q) {
      score = index.bestFields(item, identTerms, proseTerms) + index.phrase(item, proseQuery);
      if (doc.name.toLowerCase() === q.toLowerCase()) score += 20 * Math.log(1 + (index.docs.length - 0.5) / 1.5);
      if (doc.owner_team_name === q) score += Math.log(1 + index.docs.length / 10);
      if (score <= 0) continue;
    }
    scored.push({ doc, score: score * functionScore(doc) });
  }

  // Disjunctive facets: each facet is counted with every other active filter applied.
  const active = Object.fromEntries(Object.entries(input.filters).filter(([k, v]) => k in FACETS && v.length));
  const facets: Record<string, FacetValue[]> = {};
  for (const [facet, def] of Object.entries(FACETS)) {
    const counts = new Map<string, number>();
    for (const { doc } of scored) {
      if (!Object.entries(active).every(([k, v]) => k === facet || passes(doc, k, v))) continue;
      for (const value of uniq(def.field(doc))) counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    facets[facet] = [...counts.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
      .slice(0, def.kind === "bool" ? 2 : 30);
  }

  // post_filter, then sort.
  const hits = scored.filter(({ doc }) => Object.entries(active).every(([k, v]) => passes(doc, k, v)));
  let sort = input.sort;
  if (sort === "relevance" && !q) sort = "popularity";
  const byTitle = (a: Doc, b: Doc) => a.title.toLowerCase().localeCompare(b.title.toLowerCase());
  hits.sort((a, b) => {
    switch (sort) {
      case "name":
        return byTitle(a.doc, b.doc);
      case "updated":
        return Date.parse(b.doc.updated_at) - Date.parse(a.doc.updated_at);
      case "rows":
        return (b.doc.row_count ?? -1) - (a.doc.row_count ?? -1) || byTitle(a.doc, b.doc);
      case "popularity":
        return b.doc.downstream_count - a.doc.downstream_count || b.score - a.score || byTitle(a.doc, b.doc);
      default:
        return b.score - a.score || byTitle(a.doc, b.doc);
    }
  });

  const from = (input.page - 1) * input.size;
  const page = hits.slice(from, from + input.size);
  const withScore = sort === "relevance" || sort === "popularity";
  const items: SearchHit[] = page.map(({ doc, score }) => {
    const { column_descriptions: _omit, ...source } = doc;
    void _omit;
    return {
      ...source,
      score: withScore ? Math.round(score * 1000) / 1000 : null,
      highlights: q ? highlights(doc, identTerms, proseTerms) : {},
    };
  });

  return {
    total: hits.length,
    page: input.page,
    size: input.size,
    took_ms: Math.max(1, Math.round(performance.now() - started)),
    items,
    facets,
    did_you_mean: q && items.length < 3 ? didYouMean(index, q) : null,
  };
}

/** Port of app.services.search.highlight_prefixes. */
export function highlightPrefixes(value: string, tokens: string[]): string {
  if (!tokens.length) return escapeHtml(value);
  const sorted = [...tokens].sort((a, b) => b.length - a.length).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(`(?<![A-Za-z0-9])(${sorted.join("|")})`, "gi");
  let out = "";
  let last = 0;
  for (const m of value.matchAll(pattern)) {
    const idx = m.index ?? 0;
    out += escapeHtml(value.slice(last, idx)) + `<mark>${escapeHtml(m[0])}</mark>`;
    last = idx + m[0].length;
  }
  return out + escapeHtml(value.slice(last));
}

/** Search-as-you-type: bool_prefix over name (x3) and title (x2), the last term as a prefix. */
export function suggest(state: DemoState, prefix: string, size: number): Suggestion[] {
  if (!prefix.trim()) return [];
  const index = getIndex(state);
  const terms = identTokens(prefix);
  if (!terms.length) return [];
  const lastTerm = terms[terms.length - 1];
  const head = terms.slice(0, -1);
  const scoreField = (tokens: string[]) => {
    let s = 0;
    for (const t of head) s += Math.max(0, ...tokens.map((tok) => fuzzyWeight(t, tok)));
    if (tokens.some((tok) => tok.startsWith(lastTerm))) s += 1;
    return s;
  };
  const ranked = index.docs
    .map(({ doc }) => {
      const s = 3 * scoreField(identTokens(doc.name)) + 2 * scoreField(identTokens(doc.title));
      return { doc, score: s * (doc.certified ? 1.3 : 1) * Math.log10(2 + doc.downstream_count) };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.doc.title.localeCompare(b.doc.title))
    .slice(0, size);
  const tokens = prefix
    .toLowerCase()
    .split(/[^\w]+/)
    .filter(Boolean);
  return ranked.map(({ doc }) => ({
    id: doc.id,
    urn: doc.urn,
    name: doc.name,
    title: doc.title,
    domain: doc.domain,
    certified: doc.certified,
    owner_team_name: doc.owner_team_name,
    title_highlight: highlightPrefixes(doc.title, tokens),
    name_highlight: highlightPrefixes(doc.name, tokens),
  }));
}
