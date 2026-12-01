import { D, isNeighbour, isContiguous, displayName, groupBBox } from "./data.js";
import { datasetBarsHTML } from "./hovercard.js";

const CFG = window.MSOA_CONFIG;
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

export const sel = { idx: [] };

// Returns {ok, message}
export function toggle(i) {
  const pos = sel.idx.indexOf(i);
  if (pos >= 0) { sel.idx.splice(pos, 1); return { ok: true }; }
  if (sel.idx.length >= CFG.MAX_SELECTION) {
    return { ok: false, message: `You can select up to ${CFG.MAX_SELECTION} MSOAs. Remove one first.` };
  }
  if (sel.idx.length && !sel.idx.some((j) => isNeighbour(i, j))) {
    return { ok: false, message: `${displayName(i)} doesn't border your selection. Selected areas must be neighbouring.` };
  }
  sel.idx.push(i);
  return { ok: true };
}

export function remove(i) { sel.idx = sel.idx.filter((j) => j !== i); }
export function clear() { sel.idx = []; }
export function contiguous() { return isContiguous(sel.idx); }

export function renderSelection(state, { onRemove, onZoom }) {
  const list = document.getElementById("sel-list");
  const n = sel.idx.length;
  document.getElementById("sel-count").textContent = `${n} / ${CFG.MAX_SELECTION}`;
  document.getElementById("sel-clear").hidden = n === 0;
  document.getElementById("sel-help").hidden = n > 0;
  list.innerHTML = sel.idx.map((i) => `
    <li data-i="${i}">
      <div class="sel-text" title="Zoom to area">
        <div class="sel-name">${esc(displayName(i))}</div>
        <div class="sel-meta">${esc(D.msoa.code[i])} · ${esc(D.msoa.ons[i])}</div>
      </div>
      <button class="x" data-remove="${i}" aria-label="Remove ${esc(displayName(i))}">✕</button>
    </li>`).join("");
  list.querySelectorAll("[data-remove]").forEach((b) =>
    b.addEventListener("click", (e) => { e.stopPropagation(); onRemove(+b.dataset.remove); }));
  list.querySelectorAll("li").forEach((li) =>
    li.addEventListener("click", () => onZoom(groupBBox([+li.dataset.i]))));

  const warn = document.getElementById("sel-warn");
  const ok = contiguous();
  warn.hidden = ok;
  if (!ok) warn.textContent = "These areas no longer form one connected group. Add a linking area or remove one to find similar groups.";

  const stats = document.getElementById("sel-stats");
  if (!n) { stats.innerHTML = ""; return; }
  const ds = state.ds;
  const welsh = ds.coverage === "E" && sel.idx.some((i) => D.msoa.code[i].startsWith("W"));
  stats.innerHTML = `<h4>${n > 1 ? "Combined" : "Selected area"}: ${esc(ds.label)}</h4>
    ${welsh ? `<p class="small muted">Land use covers England only; Welsh areas are left out of this total.</p>` : ""}
    ${datasetBarsHTML(ds, sel.idx, state.metric.key)}
    <p class="small muted"><span class="tick-key"></span> England and Wales average</p>`;
}
