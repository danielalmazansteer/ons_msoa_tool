// Data card: fixed position/size card on the map. Shows the current map dataset for
// the hovered area, the selection (combined) and any similar groups the user pinned.
import { D, metricsOf, groupValue, ewStats, fmt, displayName, coverageNote } from "./data.js";

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
export const HOVER_COLOUR = "#2a9fd0";
const $ = (id) => document.getElementById(id);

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

  // The card has no scrollbar: it grows with its content, and rows get more compact as
  // series are added so it stays within the map (max: this area + selection + 4 groups).
  const h = all.length <= 1 ? 10 : all.length <= 3 ? 7 : all.length <= 5 ? 5 : 4;
  const rowH = all.length <= 3 ? 14 : all.length <= 5 ? 12 : 11;
  card.classList.toggle("compact", all.length > 3);
  card.style.setProperty("--dc-row", `${rowH}px`);
  const body = $("dc-body");
  if (ds.type === "ratio") { body.innerHTML = ratioHTML(ds, all, h); return; }

  body.innerHTML = metricsOf(ds).map((m) => {
    const ew = ewStats(m).value;
    const rows = all.map((s) => {
      const g = groupValue(m, s.idx);
      const covered = g.covered > 0 && g.value != null;
      return `<div class="dc-series" title="${esc(s.label)}: ${covered ? fmt(m, g.value) : esc(coverageNote(ds) || "no data")}">
        <div class="dc-track" style="height:${h}px">
          ${covered ? `<div class="dc-fill" style="width:${g.value}%;background:${s.colour}"></div>` : ""}
          <div class="dc-tick" style="left:${ew}%"></div>
        </div>
        <span class="v">${covered ? fmt(m, g.value) : "n/a"}</span>
      </div>`;
    }).join("");
    return `<div class="dc-cat"><div class="dc-cat-label ${m.key === metric.key ? "strong" : ""}">${esc(m.label)}
      <span class="muted">· E&amp;W ${fmt(m, ew)}</span></div>${rows}</div>`;
  }).join("");
}

function ratioHTML(ds, all, h) {
  const m = metricsOf(ds)[0];
  const ew = ewStats(m);
  const lo = Math.log10(Math.max(ew.min, 1)), hi = Math.log10(ew.max);
  const pos = (v) => Math.max(0, Math.min(100, (100 * (Math.log10(Math.max(v, 1)) - lo)) / (hi - lo)));
  const rows = all.map((s) => {
    const g = groupValue(m, s.idx).value;
    return `<div class="dc-cat"><div class="dc-cat-label">${esc(s.label)}</div>
      <div class="dc-series"><div class="dc-track" style="height:${Math.max(h, 8)}px">
        <div class="dc-fill" style="width:${g == null ? 0 : pos(g)}%;background:${s.colour}"></div>
        <div class="dc-tick" style="left:${pos(ew.value)}%"></div></div>
        <span class="v">${fmt(m, g)}</span></div></div>`;
  }).join("");
  return `<p class="small muted" style="margin:0 0 6px">${esc(m.unit)} · log scale · E&amp;W ${fmt(m, ew.value)}</p>${rows}`;
}
