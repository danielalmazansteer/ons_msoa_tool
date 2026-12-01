// Data card: fixed position card on the map. Shows the current map dataset for the
// hovered area, the selection (combined) and any similar groups the user pinned.
import { D, metricsOf, groupValue, ewStats, fmt, displayName, coverageNote } from "./data.js";

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
export const HOVER_COLOUR = "#2a9fd0";
const $ = (id) => document.getElementById(id);
const DENSE_FROM = 9;   // datasets with this many categories or more use the dense layout

// Bar position (0-100) for a value: linear for shares and scores, log for rates and totals
function scaler(m) {
  if (!m.log) return (v) => Math.max(0, Math.min(100, v));
  const ew = ewStats(m);
  const pos = ew.sorted.find((v) => v > 0) ?? 1;
  const lo = Math.log10(Math.max(pos, ew.max / 1e6)), hi = Math.log10(ew.max);
  return (v) => (v <= 0 ? 0 : Math.max(0, Math.min(100, (100 * (Math.log10(v) - lo)) / (hi - lo || 1))));
}
function tipText(m, s, g, ds) {
  if (!(g.covered > 0 && g.value != null)) return `${s.label}: ${coverageNote(ds) || "no data"}`;
  let t = `${s.label}: ${fmt(m, g.value)}${m.kind === "share" || m.kind === "score" ? "" : " " + m.unit}`;
  if (m.kind === "total" && s.idx.length > 1) t += ` (total ${fmt(m, g.sum)} across ${g.covered} MSOAs)`;
  return t;
}

// series: [{label, colour, idx}]
export function renderDataCard({ ds, metric, hovered, series }) {
  const card = $("datacard");
  if (hovered == null && !series.length) { card.hidden = true; return; }
  card.hidden = false;
  const all = [];
  if (hovered != null) all.push({ label: "This area", colour: HOVER_COLOUR, idx: [hovered] });
  all.push(...series);

  if (hovered != null) {
    $("dc-title").textContent = displayName(hovered);
    $("dc-sub").textContent = `${D.msoa.ons[hovered]} · ${D.msoa.code[hovered]}`;
  } else {
    $("dc-title").textContent = series.length === 1 ? series[0].label : "Your selection and groups";
    $("dc-sub").textContent = "Hover over an area to compare it";
  }
  $("dc-ds").textContent = `${ds.label}${ds.type === "ratio" ? "" : " · " + ds.universe}`;
  $("dc-avg").textContent = ds.coverage === "E" ? "England average" : "England and Wales average";
  $("dc-keys").innerHTML = all.length > 1
    ? all.map((s) => `<span class="k"><span class="sw" style="background:${s.colour}"></span>${esc(s.label)}</span>`).join("")
    : "";

  const ms = metricsOf(ds);
  const body = $("dc-body");
  const dense = ms.length >= DENSE_FROM;
  card.classList.toggle("dense", dense);
  if (dense) { body.innerHTML = denseHTML(ds, ms, metric, all); return; }

  // The card has no scrollbar: it grows with its content, and rows get more compact as
  // series are added so it stays within the map (max: this area + selection + 4 groups).
  const h = all.length <= 1 ? 10 : all.length <= 3 ? 7 : all.length <= 5 ? 5 : 4;
  const rowH = all.length <= 3 ? 14 : all.length <= 5 ? 12 : 11;
  card.classList.toggle("compact", all.length > 3);
  card.style.setProperty("--dc-row", `${rowH}px`);
  const logNote = ms.some((m) => m.log) ? `<p class="small muted dc-note">Bars use a log scale.</p>` : "";

  body.innerHTML = logNote + ms.map((m) => {
    const ew = ewStats(m).value;
    const sx = scaler(m);
    const rows = all.map((s) => {
      const g = groupValue(m, s.idx);
      const covered = g.covered > 0 && g.value != null;
      return `<div class="dc-series" title="${esc(tipText(m, s, g, ds))}">
        <div class="dc-track" style="height:${h}px">
          ${covered ? `<div class="dc-fill" style="width:${sx(g.value)}%;background:${s.colour}"></div>` : ""}
          <div class="dc-tick" style="left:${sx(ew)}%"></div>
        </div>
        <span class="v">${covered ? fmt(m, g.value) : "n/a"}</span>
      </div>`;
    }).join("");
    const unit = m.kind === "rate" || m.kind === "total" ? ` <span class="muted">(${esc(m.unit)})</span>` : "";
    return `<div class="dc-cat"><div class="dc-cat-label ${m.key === metric.key ? "strong" : ""}">${esc(m.short)}${unit}
      <span class="muted">· ${ds.coverage === "E" ? "Eng" : "E&amp;W"} ${fmt(m, ew)}</span></div>${rows}</div>`;
  }).join("");
}

// Dense layout: one line per category (label | thin stacked bars | value of the first series)
function denseHTML(ds, ms, metric, all) {
  const bh = all.length <= 2 ? 5 : all.length <= 4 ? 4 : 3;
  const first = all[0];
  const rows = ms.map((m) => ({ m, ew: ewStats(m).value, gs: all.map((s) => groupValue(m, s.idx)) }));
  // Shared axis from 0 to just above the largest value shown (shares rarely exceed 50%)
  const top = Math.max(...rows.flatMap((r) => [r.ew, ...r.gs.map((g) => g.value ?? 0)]));
  const max = Math.min(100, Math.max(10, Math.ceil((top * 1.02) / 10) * 10));
  const sx = (v) => Math.min(100, (100 * v) / max);
  return `<div class="dc-dense-head"><span></span><span class="muted small">0 to ${max}% · tick = E&amp;W</span>
      <span class="muted small">${esc(first.label === "This area" ? "Area" : first.label.split(" ")[0])}</span></div>` +
    rows.map(({ m, ew, gs }) => {
      const bars = all.map((s, k) => {
        const g = gs[k];
        const ok = g.covered > 0 && g.value != null;
        return `<div class="dc-dbar" style="height:${bh}px" title="${esc(tipText(m, s, g, ds))}">
          ${ok ? `<div class="dc-fill" style="width:${sx(g.value)}%;background:${s.colour}"></div>` : ""}</div>`;
      }).join("");
      return `<div class="dc-drow ${m.key === metric.key ? "strong" : ""}" title="${esc(m.label)} · E&W ${fmt(m, ew)}">
        <span class="dc-dlabel">${esc(m.short)}</span>
        <div class="dc-dbars">${bars}<div class="dc-tick" style="left:${sx(ew)}%"></div></div>
        <span class="v">${fmt(m, gs[0].value)}</span></div>`;
    }).join("");
}
