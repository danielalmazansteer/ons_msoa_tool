// Similar-group search (runs off the main thread).
//
// Each feature is a ratio of summed counts (num / den), optionally log10-transformed,
// then standardised with the mean / SD across all MSOAs. A group's profile is computed
// from its summed counts (never by averaging member percentages).
//
// Search: every eligible MSOA is used as a seed and grown greedily, one neighbour at a
// time, choosing the neighbour that brings the group's combined profile closest to the
// target (with a small compactness penalty). Groups are ranked by
// profile distance + compactness penalty, and the best non-overlapping groups are returned.

self.onmessage = (e) => {
  const t0 = performance.now();
  const res = search(e.data);
  res.ms = Math.round(performance.now() - t0);
  self.postMessage(res);
};

function search(p) {
  const { n, adj, feats, target, k, eligible, x, y, area, pop, popTol, gva, nGroups, lambda } = p;
  const F = feats.length;
  const wSum = feats.reduce((a, f) => a + f.w, 0);

  const zOf = (f, A, B) => {
    let v = A / B;
    if (f.log) v = Math.log10(Math.max(v, 1e-6));
    return (v - f.mu) / f.sd;
  };
  // Target profile
  const zT = new Float64Array(F);
  feats.forEach((f, j) => {
    let A = 0, B = 0;
    for (const i of target) { A += f.num[i]; B += f.den[i]; }
    zT[j] = zOf(f, A, B);
  });
  const targetPop = target.reduce((a, i) => a + pop[i], 0);

  const A = new Float64Array(F), B = new Float64Array(F);
  const dist = (extra) => {
    let s = 0;
    for (let j = 0; j < F; j++) {
      const f = feats[j];
      const a = A[j] + (extra >= 0 ? f.num[extra] : 0);
      const b = B[j] + (extra >= 0 ? f.den[extra] : 0);
      const d = zOf(f, a, b) - zT[j];
      s += f.w * d * d;
    }
    return Math.sqrt(s / wSum);
  };
  const compact = (members) => {
    let cx = 0, cy = 0, ar = 0;
    for (const i of members) { cx += x[i]; cy += y[i]; ar += area[i]; }
    cx /= members.length; cy /= members.length;
    let md = 0;
    for (const i of members) md += Math.hypot(x[i] - cx, y[i] - cy);
    return md / members.length / Math.sqrt(ar);
  };

  const groups = [];
  for (let seed = 0; seed < n; seed++) {
    if (!eligible[seed]) continue;
    const members = [seed];
    const inG = new Set(members);
    for (let j = 0; j < F; j++) { A[j] = feats[j].num[seed]; B[j] = feats[j].den[seed]; }
    let failed = false;
    while (members.length < k) {
      let best = -1, bestScore = Infinity;
      const tried = new Set();
      for (const m of members) for (const c of adj[m]) {
        if (inG.has(c) || tried.has(c) || !eligible[c]) continue;
        tried.add(c);
        members.push(c);
        const sc = dist(c) + lambda * compact(members);
        members.pop();
        if (sc < bestScore) { bestScore = sc; best = c; }
      }
      if (best < 0) { failed = true; break; }
      members.push(best); inG.add(best);
      for (let j = 0; j < F; j++) { A[j] += feats[j].num[best]; B[j] += feats[j].den[best]; }
    }
    if (failed) continue;
    const gp = members.reduce((a, i) => a + pop[i], 0);
    if (popTol > 0 && Math.abs(gp - targetPop) / targetPop > popTol) continue;
    if (gva) {
      let a = 0, b = 0;
      for (const i of members) { a += gva.num[i]; b += gva.den[i]; }
      const r = b > 0 ? a / b : NaN;
      if (!(r >= gva.min && r <= gva.max)) continue;
    }
    const d = dist(-1);
    const c = compact(members);
    groups.push({ members, d, c, score: d + lambda * c, pop: gp });
  }
  groups.sort((a, b) => a.score - b.score);

  // Best non-overlapping groups
  const used = new Set();
  const out = [];
  for (const g of groups) {
    if (g.members.some((i) => used.has(i))) continue;
    g.members.forEach((i) => used.add(i));
    // Per-feature z for explanation
    g.z = feats.map((f) => {
      let a = 0, b = 0;
      for (const i of g.members) { a += f.num[i]; b += f.den[i]; }
      return zOf(f, a, b);
    });
    out.push(g);
    if (out.length >= nGroups) break;
  }
  return { groups: out, zT: Array.from(zT), candidates: groups.length, targetPop };
}
