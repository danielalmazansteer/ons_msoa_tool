// Data loading and aggregation. All values are stored as counts, so any group of
// MSOAs (selection, similar group, England and Wales) is summed first, then divided.

export const D = {
  n: 0,
  msoa: null,       // columnar attributes: code, ons, hcl, lad, ladnm, ruc, lng, lat, x, y
  datasets: [],     // dataset metadata (from pipeline)
  dsById: {},
  values: null,     // values[ds][key] -> array (counts, null where not covered)
  adj: null,        // adjacency: array of neighbour index arrays
  geo: null,        // MSOA GeoJSON
  lad: null,        // LAD GeoJSON
  bbox: null,       // per-MSOA [w,s,e,n]
  meta: null
};

export async function loadData() {
  const get = (p) => fetch(p).then((r) => {
    if (!r.ok) throw new Error(`Failed to load ${p} (${r.status})`);
    return r.json();
  });
  const [metrics, adj, topo] = await Promise.all([
    get("data/metrics.json"), get("data/adjacency.json"), get("data/boundaries.topo.json")
  ]);
  const geo = topojson.feature(topo, topo.objects.msoa);
  // LAD outlines as lines (mesh = each shared boundary drawn once)
  const lad = { type: "FeatureCollection", features: [{ type: "Feature", properties: {},
    geometry: topojson.mesh(topo, topo.objects.lad) }] };
  D.n = metrics.meta.n;
  D.meta = metrics.meta;
  D.msoa = metrics.msoa;
  D.datasets = metrics.datasets;
  D.values = metrics.values;
  D.adj = adj.map((a) => (Array.isArray(a) ? a : [a]));   // jsonlite unboxes length-1 arrays
  D.geo = geo;
  D.lad = lad;
  D.datasets.forEach((d) => { D.dsById[d.id] = d; });
  D.bbox = new Array(D.n);
  for (const f of geo.features) D.bbox[f.properties.i] = featureBBox(f.geometry);
  return D;
}

function featureBBox(g) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const polys = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
  for (const p of polys) for (const [x, y] of p[0]) {
    if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y;
  }
  return [w, s, e, n];
}

export function groupBBox(idx) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const i of idx) {
    const b = D.bbox[i];
    if (b[0] < w) w = b[0]; if (b[1] < s) s = b[1]; if (b[2] > e) e = b[2]; if (b[3] > n) n = b[3];
  }
  return [[w, s], [e, n]];
}

// ---- Metrics ---------------------------------------------------------------
// Every metric is value = mult x sum(num) / sum(den) over any group of MSOAs. Kinds:
//   share : % of a total (mult 100)                       e.g. Census categories, land use
//   score : population-weighted mean score, 0-100         e.g. transport connectivity
//   rate  : ratio on a log scale                          e.g. density, GVA per job
//   total : sum / number of MSOAs (average per MSOA), log e.g. total GVA
const MEMO = {};
export function metricsOf(ds) {
  if (MEMO[ds.id]) return MEMO[ds.id];
  let ms;
  if (ds.type === "ratio") {
    ms = [{ id: ds.id, ds: ds.id, key: null, label: ds.label, short: ds.label, unit: ds.unit, kind: "rate",
            log: true, numKey: "num", denKey: "den", mult: 1, dp: 0, prefix: "" }];
  } else {
    ms = ds.cats.map((c) => {
      const kind = c.kind || (ds.type === "score" ? "score" : "share");
      return { id: `${ds.id}.${c.key}`, ds: ds.id, key: c.key, label: c.label, short: c.short || c.label, kind,
               unit: c.unit || (kind === "share" ? "%" : kind === "score" ? "score (0–100)" : ""),
               log: kind === "rate" || kind === "total", numKey: c.num || c.key, denKey: c.den || "denom",
               mult: kind === "share" ? 100 : (c.mult || 1), dp: c.dp, prefix: c.prefix || "" };
    });
  }
  return (MEMO[ds.id] = ms);
}
export function allMetrics() { return D.datasets.flatMap(metricsOf); }
export function metricById(id) { return allMetrics().find((m) => m.id === id); }
export const isPct = (m) => m.kind === "share";

function numDen(m) {
  const v = D.values[m.ds];
  return [v[m.numKey], v[m.denKey]];
}

// Value of a metric for one MSOA, or null when not covered
export function msoaValue(m, i) {
  const [num, den] = numDen(m);
  if (num[i] == null || den[i] == null || den[i] === 0) return null;
  return (m.mult * num[i]) / den[i];
}

// Combined value for a group of MSOAs (sum of counts). Areas without coverage are skipped.
// For "total" metrics, `sum` is the group total (value is the average per MSOA).
export function groupValue(m, idx) {
  const [num, den] = numDen(m);
  let a = 0, b = 0, covered = 0;
  for (const i of idx) {
    if (num[i] == null || den[i] == null) continue;
    a += num[i]; b += den[i]; covered++;
  }
  if (!b) return { value: null, num: 0, den: 0, covered, sum: null };
  return { value: (m.mult * a) / b, num: a, den: b, covered, sum: m.mult * a };
}

const cache = {};
// E&W (or England-only where coverage = "E") combined value + MSOA-level distribution
export function ewStats(m) {
  if (cache[m.id]) return cache[m.id];
  const all = [];
  const vals = [];
  for (let i = 0; i < D.n; i++) {
    const v = msoaValue(m, i);
    if (v != null) { vals.push(v); all.push(i); }
  }
  const sorted = Float64Array.from(vals).sort();
  const q = (p) => {
    const pos = (sorted.length - 1) * p, lo = Math.floor(pos), hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  };
  const res = {
    value: groupValue(m, all).value,
    p10: q(0.1), p25: q(0.25), p50: q(0.5), p75: q(0.75), p90: q(0.9),
    min: sorted[0], max: sorted[sorted.length - 1], sorted, count: sorted.length
  };
  cache[m.id] = res;
  return res;
}

// Share of MSOAs with a lower value (0-100)
export function percentileRank(m, v) {
  const s = ewStats(m).sorted;
  let lo = 0, hi = s.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (s[mid] < v) lo = mid + 1; else hi = mid; }
  return (100 * lo) / s.length;
}

export function coverageNote(ds) {
  return ds.coverage === "E" ? "England only (no data for Wales)" : "";
}

// ---- Contiguity -------------------------------------------------------------
export function isNeighbour(i, j) { return D.adj[i].includes(j); }

export function isContiguous(idx) {
  if (idx.length <= 1) return true;
  const set = new Set(idx);
  const seen = new Set([idx[0]]);
  const stack = [idx[0]];
  while (stack.length) {
    const c = stack.pop();
    for (const nb of D.adj[c]) if (set.has(nb) && !seen.has(nb)) { seen.add(nb); stack.push(nb); }
  }
  return seen.size === set.size;
}

// ---- Formatting -------------------------------------------------------------
export function fmt(m, v, digits) {
  if (v == null || Number.isNaN(v)) return "n/a";
  const kind = m.kind || "share";
  if (kind === "share") {
    const d = digits ?? (v < 10 ? 1 : 0);
    return `${v.toFixed(d)}%`;
  }
  if (kind === "score") return v.toFixed(digits ?? 1);
  const d = digits ?? m.dp ?? (Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : 2);
  return `${m.prefix || ""}${v.toLocaleString("en-GB", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}
// Axis tick label (shorter than fmt)
export function fmtTick(m, t) {
  if (isPct(m)) return `${t}%`;
  return `${m.prefix || ""}${t.toLocaleString("en-GB")}`;
}
export function displayName(i) {
  return D.msoa.hcl[i] || D.msoa.ons[i];
}
export function isWales(i) { return D.msoa.code[i].startsWith("W"); }
