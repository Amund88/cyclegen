// Static, DOM-free plot of a simulated run (voltage and current against time, a step
// lane, issue markers) and a self-contained HTML report around it. Meant for an agent
// to write to disk and show the user; the app's interactive chart needs a browser.

import { compressSim } from '../core/compress.js';
import { STEP_TYPES } from '../core/protocol.js';
import { fmtDuration, escapeHtml as esc } from '../core/format.js';

const KIND_FILL = { rest: '#9aa5b1', chg: '#2f9e6b', dchg: '#d0603a', loop: '#7b61c9', pause: '#c9a227', unknown: '#888', end: '#444' };

function niceStep(span, n) {
  const raw = span / Math.max(1, n);
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  for (const s of [1, 2, 2.5, 5]) if (s * mag >= raw) return s * mag;
  return 10 * mag;
}
function ticks(lo, hi, n) {
  const st = niceStep(hi - lo, n);
  const out = [];
  for (let v = Math.ceil(lo / st - 1e-9) * st; v <= hi + 1e-9; v += st) out.push(+v.toFixed(9));
  return out;
}
function timeUnit(span) {
  if (span <= 300) return { div: 1, name: 's' };
  if (span <= 5 * 3600) return { div: 60, name: 'min' };
  if (span <= 5 * 86400) return { div: 3600, name: 'h' };
  return { div: 86400, name: 'd' };
}

// Per pixel column keep first/min/max/last so long runs draw fast and keep their spikes.
function thin(t, y, x0, x1, toX) {
  const out = [];
  let col = null;
  let bucket = null;
  const flush = () => {
    if (!bucket) return;
    const pts = [bucket.first, bucket.min, bucket.max, bucket.last].sort((a, b) => a[0] - b[0]);
    let prev = null;
    for (const p of pts) { if (p !== prev) out.push(p); prev = p; }
  };
  for (let k = 0; k < t.length; k += 1) {
    if (t[k] < x0 || t[k] > x1) continue;
    const x = toX(t[k]);
    const c = Math.round(x);
    const p = [x, y[k]];
    if (c !== col) { flush(); col = c; bucket = { first: p, min: p, max: p, last: p }; } else {
      if (p[1] < bucket.min[1]) bucket.min = p;
      if (p[1] > bucket.max[1]) bucket.max = p;
      bucket.last = p;
    }
  }
  flush();
  return out;
}

const path = (pts, toY) => pts.map(([x, y], k) => `${k ? 'L' : 'M'}${x.toFixed(1)},${toY(y).toFixed(1)}`).join('');

// compress: 'auto' (compress loops/long steps when the run is long), true, false
export function plotSvg(sim, protocol, cell, issues = [], { width = 1100, compress = 'auto' } = {}) {
  if (!sim || sim.t.length < 2) return '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="40"><text x="8" y="24" font-family="sans-serif" font-size="13">Nothing to plot.</text></svg>';
  let data = sim;
  if (compress === true || (compress === 'auto' && sim.duration > 3 * 86400)) data = compressSim(sim, protocol.steps) ?? sim;
  const compressed = data !== sim;
  const L = 56;
  const R = 64;
  const W = width;
  const vTop = 28;
  const vH = 220;
  const cTop = vTop + vH + 14;
  const cH = 110;
  const laneTop = cTop + cH + 10;
  const laneH = 22;
  const axisY = laneTop + laneH + 4;
  const H = axisY + 46;
  const t0 = 0;
  const t1 = data.duration || data.t[data.t.length - 1];
  const toX = (t) => L + ((t - t0) / (t1 - t0 || 1)) * (W - L - R);

  // Y ranges: voltage from the cell window (plus whatever the run reached), current in C.
  let vLo = cell.vMin - 0.1;
  let vHi = cell.vMax + 0.1;
  let cLo = 0;
  let cHi = 0;
  for (let k = 0; k < data.v.length; k += 1) {
    if (data.v[k] < vLo) vLo = data.v[k];
    if (data.v[k] > vHi) vHi = data.v[k];
    const c = data.c[k];
    if (c < cLo) cLo = c;
    if (c > cHi) cHi = c;
  }
  vLo = Math.max(vLo, -0.2);
  const cPad = Math.max(0.05, (cHi - cLo) * 0.08);
  cLo -= cPad; cHi += cPad;
  const vY = (v) => vTop + vH - ((v - vLo) / (vHi - vLo)) * vH;
  const cY = (c) => cTop + cH - ((c - cLo) / (cHi - cLo)) * cH;

  const g = [];
  g.push(`<rect x="${L}" y="${vTop}" width="${W - L - R}" height="${vH}" class="pane"/>`);
  g.push(`<rect x="${L}" y="${cTop}" width="${W - L - R}" height="${cH}" class="pane"/>`);
  for (const v of ticks(vLo, vHi, 6)) {
    g.push(`<line x1="${L}" x2="${W - R}" y1="${vY(v).toFixed(1)}" y2="${vY(v).toFixed(1)}" class="grid"/>`);
    g.push(`<text x="${L - 6}" y="${(vY(v) + 4).toFixed(1)}" text-anchor="end" class="tick">${v.toFixed(2)}</text>`);
  }
  for (const c of ticks(cLo, cHi, 4)) {
    g.push(`<line x1="${L}" x2="${W - R}" y1="${cY(c).toFixed(1)}" y2="${cY(c).toFixed(1)}" class="grid"/>`);
    g.push(`<text x="${W - R + 6}" y="${(cY(c) + 4).toFixed(1)}" class="tick">${+c.toFixed(3)}</text>`);
  }
  g.push(`<text x="${L}" y="${vTop - 8}" class="axl v">Voltage (V)</text>`);
  g.push(`<text x="${W - R}" y="${cTop - 4}" text-anchor="end" class="axl c">Current (C) · charge +</text>`);
  // cell window and safety limits
  // window labels outside the pane on the right, safety labels inside it (they are close together)
  const hline = (v, cls, label, below) => {
    if (!Number.isFinite(v) || v < vLo || v > vHi) return;
    g.push(`<line x1="${L}" x2="${W - R}" y1="${vY(v).toFixed(1)}" y2="${vY(v).toFixed(1)}" class="${cls}"/>`);
    if (cls === 'win') g.push(`<text x="${W - R + 6}" y="${(vY(v) + 4).toFixed(1)}" class="lim ${cls}">${label}</text>`);
    else {
      // below the line unless that runs out of the voltage pane (into the current pane's title)
      const under = below && vY(v) + 11 < vTop + vH - 2;
      g.push(`<text x="${W - R - 4}" y="${(vY(v) + (under ? 11 : -3)).toFixed(1)}" text-anchor="end" class="lim ${cls}">${label}</text>`);
    }
  };
  hline(cell.vMax, 'win', `max ${cell.vMax}`);
  hline(cell.vMin, 'win', `min ${cell.vMin}`);
  hline(protocol.safety?.vUpper, 'safe', `safety ${protocol.safety?.vUpper} V`, false);
  hline(protocol.safety?.vLower, 'safe', `safety ${protocol.safety?.vLower} V`, true);
  g.push(`<line x1="${L}" x2="${W - R}" y1="${cY(0).toFixed(1)}" y2="${cY(0).toFixed(1)}" class="zero"/>`);

  // step lane: one block per run of a step
  for (const e of data.execs) {
    const s = protocol.steps[e.stepIndex];
    const kind = STEP_TYPES[s?.type]?.kind ?? 'unknown';
    const x0 = toX(e.t0);
    const w = Math.max(0.6, toX(e.t1) - x0);
    const tip = `Step ${e.stepIndex + 1} ${STEP_TYPES[s?.type]?.label ?? ''}${s?.label ? ` (${s.label})` : ''}: ${fmtDuration(e.t1 - e.t0)}, ended by ${e.reason}`;
    g.push(`<rect x="${x0.toFixed(1)}" y="${laneTop}" width="${w.toFixed(1)}" height="${laneH}" fill="${KIND_FILL[kind]}"><title>${esc(tip)}</title></rect>`);
  }
  // labels of labelled steps, at their first run, if there is room
  let lastX = -Infinity;
  const seen = new Set();
  let row = 0;
  for (const e of data.execs) {
    const s = protocol.steps[e.stepIndex];
    if (!s?.label || seen.has(e.stepIndex)) continue;
    seen.add(e.stepIndex);
    const x = toX(e.t0);
    if (x - lastX < 24) continue;
    row = x - lastX < 120 ? (row + 1) % 3 : 0; // stagger labels that are close together
    lastX = x;
    g.push(`<line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${vTop}" y2="${laneTop + laneH}" class="mark"/>`);
    const end = x > W - R - 90; // near the right edge: write it to the left of the mark
    g.push(`<text x="${(end ? x - 3 : x + 3).toFixed(1)}" y="${vTop + 12 + row * 13}"${end ? ' text-anchor="end"' : ''} class="slabel">${esc(s.label)}</text>`);
  }
  // breaks of a compressed run
  for (const b of data.breaks ?? []) {
    const x = toX(b.t);
    const what = b.kind === 'runs' ? `${b.runs} step runs cut (${fmtDuration(b.time)})` : `${fmtDuration(b.time)} of a long step cut`;
    g.push(`<g class="brk"><line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${vTop}" y2="${axisY}"/><text x="${x.toFixed(1)}" y="${axisY + 28}" text-anchor="middle">//</text><title>${esc(what)}</title></g>`);
  }
  // traces
  const tv = thin(data.t, data.v, t0, t1, toX);
  const tc = thin(data.t, data.c, t0, t1, toX);
  g.push(`<path d="${path(tv, vY)}" class="tv"/>`);
  g.push(`<path d="${path(tc, cY)}" class="tc"/>`);
  // issues that happen at a moment
  for (const x of issues) {
    if (!Number.isFinite(x.t) || x.severity === 'info') continue;
    const tt = compressed ? data.mapT(x.t) : x.t;
    if (tt == null) continue;
    const X = toX(tt);
    g.push(`<g class="iss ${x.severity}"><line x1="${X.toFixed(1)}" x2="${X.toFixed(1)}" y1="${vTop}" y2="${cTop + cH}"/><circle cx="${X.toFixed(1)}" cy="${vTop + 4}" r="4"/><title>${esc(`${x.severity}: ${x.message}`)}</title></g>`);
  }
  // time axis (real test time even when compressed)
  const span = compressed ? data.realDuration : t1;
  const u = timeUnit(span);
  const realOf = (t) => (compressed ? data.realT(t) : t);
  const nT = Math.floor((W - L - R) / 90);
  if (!compressed) {
    for (const t of ticks(0, t1 / u.div, nT)) {
      const X = toX(t * u.div);
      g.push(`<line x1="${X.toFixed(1)}" x2="${X.toFixed(1)}" y1="${axisY}" y2="${axisY + 5}" class="axis"/><text x="${X.toFixed(1)}" y="${axisY + 17}" text-anchor="middle" class="tick">${+t.toFixed(3)}</text>`);
    }
  } else {
    for (let k = 0; k <= nT; k += 1) {
      const t = (k / nT) * t1;
      const X = toX(t);
      g.push(`<line x1="${X.toFixed(1)}" x2="${X.toFixed(1)}" y1="${axisY}" y2="${axisY + 5}" class="axis"/><text x="${X.toFixed(1)}" y="${axisY + 17}" text-anchor="middle" class="tick">${+(realOf(t) / u.div).toFixed(1)}</text>`);
    }
  }
  g.push(`<text x="${W - R}" y="${axisY + 42}" text-anchor="end" class="axl">${compressed ? `test time (${u.name}) — compressed: loops show their first 2 runs, long steps their ends` : `time (${u.name})`}</text>`);

  const css = `
    .pane{fill:var(--pane,#fff);stroke:var(--line,#d5d9de)}
    .grid{stroke:var(--grid,#eef0f2)} .zero{stroke:var(--line,#c4c9cf);stroke-dasharray:2 3}
    .tick{font:11px ui-monospace,Consolas,monospace;fill:var(--muted,#667)} .axl{font:12px system-ui,sans-serif;fill:var(--muted,#556)}
    .axl.v{fill:#2a78d6} .axl.c{fill:#e0632a} .axis{stroke:var(--muted,#889)}
    .tv{fill:none;stroke:#2a78d6;stroke-width:1.4} .tc{fill:none;stroke:#e0632a;stroke-width:1.2}
    .win{stroke:#2a78d6;stroke-opacity:.35;stroke-dasharray:4 3} .safe{stroke:#c62828;stroke-opacity:.6;stroke-dasharray:6 3}
    .lim{font:10px ui-monospace,Consolas,monospace;stroke:none;fill:var(--muted,#667)} .lim.safe{fill:#c62828}
    .mark{stroke:var(--muted,#99a);stroke-opacity:.4} .slabel{font:11px system-ui,sans-serif;fill:var(--text,#223)}
    .brk line{stroke:var(--muted,#99a);stroke-dasharray:1 3} .brk text{font:12px monospace;fill:var(--muted,#667)}
    .iss line{stroke-width:1.2;stroke-dasharray:3 2} .iss.error line,.iss.error circle{stroke:#c62828;fill:#c62828} .iss.warn line,.iss.warn circle{stroke:#d08a00;fill:#d08a00}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Simulated voltage and current against time"><style>${css}</style>${g.join('')}</svg>`;
}

// Self-contained HTML page: summary, plot, issues, step table.
export function reportHtml(report, svg) {
  const sev = { error: 'Error', warn: 'Warning', info: 'Note' };
  const issues = report.issues.length
    ? `<ul class="issues">${report.issues.map((x) => `<li class="${x.severity}"><b>${sev[x.severity]}</b>${x.step ? ` · step ${x.step}` : ''}${x.at ? ` · at ${esc(x.at)}` : ''} — ${esc(x.message)}</li>`).join('')}</ul>`
    : '<p class="ok">No issues found by the checks.</p>';
  const rows = report.steps.map((s) => {
    const ended = s.endedBy ? Object.entries(s.endedBy).map(([k, n]) => (s.runs > 1 ? `${esc(k)} ×${n}` : esc(k))).join(', ') : '';
    const notes = report.issues.filter((x) => x.step === s.step && x.severity !== 'info').map((x) => `<div class="n ${x.severity}">${esc(x.message)}</div>`).join('');
    return `<tr><td class="num">${s.step}</td><td>${esc(s.typeLabel)}${s.label ? `<div class="lbl">${esc(s.label)}</div>` : ''}</td><td>${esc(s.does)}${s.amps ? `<div class="sub">${esc(s.amps)}</div>` : ''}${s.keptFromFile ? `<div class="sub">kept from file, not simulated: ${esc(s.keptFromFile.join('; '))}</div>` : ''}${notes}</td>`
      + `<td class="num">${s.type === 'Cycle' ? `${s.loopReached ?? 0}×` : s.runs || '—'}</td><td>${s.type === 'Cycle' ? 'loop step' : s.type === 'Unknown' ? 'skipped (not simulated)' : s.runs ? (s.runs > 1 ? `${esc(s.firstRun)} first · ${esc(s.totalTime)} total` : esc(s.firstRun)) : 'never runs'}</td><td>${ended}</td></tr>`;
  }).join('');
  const r = report.run;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(report.name)} — simulated run</title>
<style>
:root{--bg:#f7f8fa;--text:#1d232b;--muted:#5d6670;--line:#d5d9de;--grid:#eef0f2;--pane:#fff;--card:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#15181c;--text:#e6e8eb;--muted:#9aa3ad;--line:#3a4048;--grid:#23282e;--pane:#1b1f24;--card:#1b1f24}}
body{margin:0;background:var(--bg);color:var(--text);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1180px;margin:0 auto;padding:20px 16px 48px}
h1{font-size:20px;margin:0 0 4px} .meta{color:var(--muted);margin:0 0 14px}
.facts{display:flex;flex-wrap:wrap;gap:8px 22px;margin:0 0 14px;padding:0;list-style:none} .facts b{font-weight:600}
.plot{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:8px;overflow-x:auto} .plot svg{max-width:100%;height:auto}
.legend{color:var(--muted);font-size:12px;margin:6px 2px 0} .legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin:0 4px 0 10px;vertical-align:-1px}
h2{font-size:15px;margin:22px 0 8px}
.issues{list-style:none;padding:0;margin:0} .issues li{padding:6px 10px;border-left:3px solid var(--line);margin:4px 0;background:var(--card)}
.issues li.error{border-color:#c62828} .issues li.warn{border-color:#d08a00} .ok{color:#2f9e6b}
table{border-collapse:collapse;width:100%;background:var(--card)} th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-weight:600;color:var(--muted);font-size:12px} .num{text-align:right;font-variant-numeric:tabular-nums}
.lbl,.sub{color:var(--muted);font-size:12px} .n{font-size:12px;margin-top:3px} .n.error{color:#c62828} .n.warn{color:#b07400}
.foot{color:var(--muted);font-size:12px;margin-top:20px}
</style></head><body><main>
<h1>${esc(report.name)}</h1>
<p class="meta">${esc(report.cell.chemistry)} ${report.cell.capacityAh} Ah · window ${esc(report.cell.window)} · start ${esc(report.start)} · safety ${esc(report.safety.lower)} / ${esc(report.safety.upper)}, current ${esc(report.safety.current)}</p>
${r ? `<ul class="facts"><li><b>${esc(r.duration)}</b> test time</li><li><b>${r.equivalentFullCycles}</b> equivalent full cycles</li><li>SOC <b>${esc(r.socRange)}</b></li><li>stops at <b>${esc(r.stoppedBy)}</b></li><li><b>${report.counts.error}</b> errors · <b>${report.counts.warn}</b> warnings</li></ul>` : ''}
<div class="plot">${svg}</div>
<p class="legend">Step lane:<i style="background:${KIND_FILL.chg}"></i>charge<i style="background:${KIND_FILL.dchg}"></i>discharge<i style="background:${KIND_FILL.rest}"></i>rest<i style="background:${KIND_FILL.pause}"></i>off tester. Hover a block or marker for details.</p>
<h2>Checks</h2>${issues}
<h2>Steps</h2>
<table><thead><tr><th class="num">#</th><th>Step</th><th>Does</th><th class="num">Runs</th><th>Time</th><th>Ended by</th></tr></thead><tbody>${rows}</tbody></table>
<p class="foot">Simulated on a simple cell model (OCV + R + one RC pair) by CycleGen. It is for timing, order and end conditions, not capacity prediction. The checks catch common mistakes, not every mistake: review currents, cutoffs, safety limits and end conditions in BTS before running the file on a channel.</p>
</main></body></html>`;
}
