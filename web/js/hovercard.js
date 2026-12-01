import { D, metricsOf, groupValue, ewStats, fmt, percentileRank, displayName, coverageNote } from "./data.js";

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// Bars for every category of a dataset for a set of MSOAs, with the E&W tick.
// highlightKey: the category currently mapped (shown in bold).
export function datasetBarsHTML(ds, idx, highlightKey) {
  const ms = metricsOf(ds);
  if (ds.type === "ratio") {
    const m = ms[0];
    const g = groupValue(m, idx).value;
    const ew = ewStats(m);
    if (g == null) return `<p class="muted">No data</p>`;
    // Bar on a log scale between the E&W MSOA min and max, so very dense areas still fit
    const lo = Math.log10(Math.max(ew.min, 1)), hi = Math.log10(ew.max);
    const pos = (v) => Math.max(0, Math.min(100, (100 * (Math.log10(Math.max(v, 1)) - lo)) / (hi - lo)));
    return `<div class="big-number">${fmt(m, g)} <span class="small muted">${esc(m.unit)}</span></div>
      <div class="bar-track"><div class="bar-fill" style="width:${pos(g)}%"></div><div class="bar-tick" style="left:${pos(ew.value)}%"></div></div>
      <p class="small muted" style="margin-top:6px">E&amp;W: ${fmt(m, ew.value)} ${esc(m.unit)} · denser than ${Math.round(percentileRank(m, g))}% of MSOAs (log scale)</p>`;
  }
  const rows = ms.map((m) => {
    const g = groupValue(m, idx).value;
    const ew = ewStats(m).value;
    const strong = m.key === highlightKey;
    const v = g == null ? 0 : g;
    return `<div class="bar-row">
      <div class="bar-label"><span>${strong ? `<b>${esc(m.label)}</b>` : esc(m.label)}</span><b>${fmt(m, g)}</b></div>
      <div class="bar-track" title="E&amp;W ${fmt(m, ew)}"><div class="bar-fill" style="width:${v}%;${strong ? "" : "opacity:.55"}"></div>
      <div class="bar-tick" style="left:${ew}%"></div></div></div>`;
  });
  return rows.join("");
}

const card = () => document.getElementById("hovercard");

export function updateHoverCard(i, ev, state) {
  const el = card();
  if (i == null || window.matchMedia("(max-width: 760px)").matches) { el.hidden = true; return; }
  const ds = state.ds;
  const isLand = ds.coverage === "E" && D.msoa.code[i].startsWith("W");
  document.getElementById("hc-title").textContent = displayName(i);
  document.getElementById("hc-sub").textContent = `${D.msoa.ons[i]} · ${D.msoa.code[i]}`;
  document.getElementById("hc-ds").textContent = `${ds.label}${ds.type === "ratio" ? "" : " · " + ds.universe}`;
  document.getElementById("hc-body").innerHTML = isLand
    ? `<p class="muted small">${coverageNote(ds)}</p>`
    : datasetBarsHTML(ds, [i], state.metric.key);
  el.hidden = false;
  position(el, ev);
}

export function moveHoverCard(ev) {
  const el = card();
  if (!el.hidden && ev) position(el, ev);
}

function position(el, ev) {
  if (!ev) return;
  const w = 300, h = 250, pad = 16;
  let x = ev.clientX + pad, y = ev.clientY + pad;
  if (x + w > window.innerWidth - 8) x = ev.clientX - w - pad;
  if (y + h > window.innerHeight - 8) y = ev.clientY - h - pad;
  el.style.left = `${Math.max(8, x)}px`;
  el.style.top = `${Math.max(8, y)}px`;
}
