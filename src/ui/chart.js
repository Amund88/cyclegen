// Time chart (SVG): voltage pane (left axis), current pane in C (right axis),
// a step lane and the time axis, all on one time scale. Used twice: the whole
// run (zoom/pan) and a zoom on the selected step's run.
//
// Long runs are thinned per pixel column (first/min/max/last), so a 500-cycle
// test draws as fast as a single cycle.

import { sampleAt, execAt } from '../core/simulate.js';
import { STEP_TYPES } from '../core/protocol.js';
import { fmtDuration, fmtRate, fmtAmps, escapeHtml as esc } from '../core/format.js';
import { reasonText } from './describe.js';
import { FRESH_SOC } from '../core/cell.js';

const COL = { v: '#2a78d6', c: '#e0632a', err: '#c62828', warn: '#d08a00' };
const L = 46;
const R = 86;

// Issues that happen at a moment (marked on the trace). Step-level findings
// stay in the table.
const POINT_EVENTS = new Set(['run-safety-ignored', 'immediate', 'run-safety-upper', 'run-safety-lower',
  'run-safety-current', 'run-runaway', 'run-stuck']);

function nice(span, maxTicks, steps = [1, 2, 2.5, 5]) {
  const raw = span / Math.max(1, maxTicks);
  const mag = 10 ** Math.floor(Math.log10(raw));
  for (const s of steps) if (s * mag >= raw) return s * mag;
  return 10 * mag;
}
function ticks(lo, hi, maxTicks, steps) {
  const st = nice(hi - lo, maxTicks, steps);
  const out = [];
  for (let v = Math.ceil(lo / st - 1e-9) * st; v <= hi + 1e-9; v += st) out.push(+v.toFixed(9));
  return out;
}
// Unit for an axis showing `span` seconds that ends at `end`: deep into a long run,
// a short zoom still reads in hours rather than thousands of minutes.
function axisUnit(span, end = 0) {
  return timeUnit(Math.min(Math.max(span, end / 20), span * 10));
}

// Deep into a long run a zoom of seconds or minutes would label ticks 1621940 s:
// there, ticks read as test-clock time instead (18d 18:32:20).
const CLOCK_FROM = 10000; // labels of this many units or more switch to clock time
export function clock(t, step) {
  const d = Math.floor(t / 86400);
  let r = t - d * 86400;
  const hh = Math.floor(r / 3600); r -= hh * 3600;
  const mm = Math.floor(r / 60); r -= mm * 60;
  const p2 = (x) => String(x).padStart(2, '0');
  const dec = step < 1 ? Math.min(3, Math.ceil(-Math.log10(step))) : 0;
  const ss = step < 60 ? `:${r.toFixed(dec).padStart(dec ? dec + 3 : 2, '0')}` : '';
  return `${d ? `${d}d ` : ''}${p2(hh)}:${p2(mm)}${ss}`;
}

function timeUnit(span) {
  if (span <= 300) return { div: 1, name: 's' };
  if (span <= 5 * 3600) return { div: 60, name: 'min' };
  if (span <= 5 * 86400) return { div: 3600, name: 'h' };
  return { div: 86400, name: 'd' };
}

export class TimeChart {
  // opts: { interactive, fitY: 'all' | 'view', vH, cH, onPick(stepIndex), onView(view) }
  constructor(el, opts = {}) {
    this.el = el;
    this.opts = { interactive: true, fitY: 'all', vH: 150, cH: 70, ...opts };
    this.data = null;
    this.view = null;
    el.classList.add('tchart');
    el.innerHTML = '<div class="tc-plot"></div><div class="tc-cross" hidden></div><div class="tc-tip" hidden></div>';
    this.plot = el.querySelector('.tc-plot');
    this.cross = el.querySelector('.tc-cross');
    this.tip = el.querySelector('.tc-tip');
    this.bind();
    // Width comes from the observer: reading clientWidth while rendering would force a
    // layout of the whole page (the step table) on every redraw.
    this.width = 0;
    new ResizeObserver((entries) => {
      const w = Math.round(entries[entries.length - 1].contentRect.width);
      if (w === this.width) return;
      this.width = w;
      this.render();
    }).observe(el);
  }

  // Redraw at most once per frame (wheel and drag fire faster than that).
  requestRender() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = null; this.render(); });
  }

  // data: { sim, steps, cell, safety, issues, selected: number[], view?: [a, b], empty?: string }
  set(data) {
    if (this.unchanged(data)) { this.data = data; return; }
    const prev = this.data?.sim;
    this.data = data;
    const dur = data.sim?.duration ?? 0;
    if (data.view) this.view = data.view.slice();
    else if (!this.view || data.sim !== prev && (this.fitted || this.fitNext || !prev)) {
      this.view = [0, dur];
      if (data.sim) this.fitNext = false;
    }
    if (this.view && dur) {
      // keep the window inside the (possibly shorter) new run
      const span = Math.min(this.view[1] - this.view[0], dur);
      const a = Math.min(Math.max(0, this.view[0]), dur - span);
      this.view = [a, a + span];
    }
    if (data.sim !== prev) this.cache = null;
    this.fitted = !this.view || (this.view[0] <= 0 && this.view[1] >= dur);
    this.render();
  }

  // Same inputs as the last set(): nothing to redraw.
  unchanged(data) {
    const d = this.data;
    if (!d) return false;
    const same = (a, b) => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, k) => x === b[k]));
    return ['sim', 'steps', 'rev', 'cell', 'safety', 'issues', 'empty', 'focusStep'].every((k) => d[k] === data[k])
      && same(d.selected ?? [], data.selected ?? []) && same(d.view, data.view);
  }

  // Show the whole of the next run that arrives (a new protocol, a view mode change),
  // even if the chart is redrawn with the old run in between.
  fitNextRun() { this.fitNext = true; }

  fit() {
    if (!this.data?.sim) return;
    this.view = [0, this.data.sim.duration];
    this.fitted = true;
    this.render();
    this.opts.onView?.(this.view);
  }

  zoomTo(a, b) {
    const dur = this.data?.sim?.duration;
    if (!dur) return;
    let lo = Math.max(0, a);
    let hi = Math.min(dur, b);
    if (hi - lo < 2) { const m = (lo + hi) / 2; lo = Math.max(0, m - 1); hi = Math.min(dur, m + 1); }
    this.view = [lo, hi];
    this.fitted = lo <= 0 && hi >= dur;
    this.requestRender();
    this.opts.onView?.(this.view);
  }

  geom() {
    const W = Math.max(280, this.width || this.el.clientWidth || 800);
    const { vH, cH } = this.opts;
    // room for loop brackets above the plot in the compressed view
    const levels = this.data?.sim?.loops?.length ? Math.max(...this.data.sim.loops.map((l) => l.depth)) + 1 : 0;
    const brTop = 6;
    const vTop = 22 + levels * 18 + (levels ? 8 : 0);
    const cTop = vTop + vH + 28;
    const laneTop = cTop + cH + 10;
    const laneH = 16;
    const axTop = laneTop + laneH + 16;
    return { W, H: axTop + 6, pw: W - L - R, vTop, vH, cTop, cH, laneTop, laneH, axTop, RX: W - R, brTop };
  }

  x(t, g) { return L + ((t - this.view[0]) / (this.view[1] - this.view[0])) * g.pw; }
  t(x, g) { return this.view[0] + ((x - L) / g.pw) * (this.view[1] - this.view[0]); }

  domains() {
    const { sim, cell, safety, steps } = this.data;
    const all = this.opts.fitY === 'all';
    if (all && this.cache) return this.cache;
    let i0 = 0;
    let i1 = sim.t.length - 1;
    if (!all) {
      i0 = Math.max(0, sampleAt(sim, this.view[0]));
      i1 = Math.min(sim.t.length - 1, sampleAt(sim, this.view[1]) + 1);
    }
    let vLo = Infinity;
    let vHi = -Infinity;
    let cMax = 0;
    for (let k = i0; k <= i1; k += 1) {
      const v = sim.v[k];
      if (v < vLo) vLo = v;
      if (v > vHi) vHi = v;
      const c = Math.abs(sim.c[k]);
      if (c > cMax) cMax = c;
    }
    const refs = all ? [cell.vMin, cell.vMax, safety?.vUpper, safety?.vLower] : [];
    if (!all && this.data.focusStep != null) refs.push(steps[this.data.focusStep]?.volt);
    for (const r of refs) if (Number.isFinite(r)) { vLo = Math.min(vLo, r); vHi = Math.max(vHi, r); }
    // A runaway trace shouldn't squash the useful range.
    vLo = Math.max(vLo, Math.min(cell.vMin - 1, 0)); // down to 0 V (fresh cell), not into reversal
    vHi = Math.min(vHi, cell.vMax + 0.6);
    const pad = Math.max((vHi - vLo) * 0.08, 0.02);
    const cLim = Math.max(cMax * 1.15, 0.05);
    const d = { v: [vLo - pad, vHi + pad], cLim };
    if (all) this.cache = d;
    return d;
  }

  render() {
    if (this.raf) { cancelAnimationFrame(this.raf); this.raf = null; }
    const d = this.data;
    if (!d?.sim || !(d.sim.duration > 0) || !this.view) {
      this.plot.innerHTML = `<div class="tc-empty">${esc(d?.empty ?? 'Nothing to plot yet.')}</div>`;
      return;
    }
    const g = this.geom();
    const { sim, steps } = d;
    const dom = this.domains();
    const [v0, v1] = dom.v;
    const yV = (v) => g.vTop + g.vH - ((Math.max(v0, Math.min(v1, v)) - v0) / (v1 - v0)) * g.vH;
    const yC = (c) => g.cTop + g.cH / 2 - (c / dom.cLim) * (g.cH / 2);
    const X = (t) => this.x(t, g);
    const P = [];
    const sel = new Set(d.selected ?? []);
    const [ta, tb] = this.view;

    // executions in view
    const execs = sim.execs;
    let e0 = 0;
    let lo = 0;
    let hi = execs.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (execs[m].t1 < ta) lo = m + 1; else hi = m; }
    e0 = lo;
    const vis = [];
    for (let k = e0; k < execs.length && execs[k].t0 <= tb; k += 1) vis.push(execs[k]);

    P.push(`<defs><clipPath id="${this.clipId()}"><rect x="${L}" y="0" width="${g.pw}" height="${g.H}"/></clipPath>
      <pattern id="${this.clipId()}-h" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="5" height="5" fill="#fff"/><line x1="0" y1="0" x2="0" y2="5" stroke="#c9c9c9" stroke-width="2"/></pattern></defs>`);
    // Off-tester time (e.g. degassing): hatched across both panes.
    for (const e of vis) {
      if (steps[e.stepIndex]?.type !== 'Pause') continue;
      const xa = Math.max(L, X(e.t0));
      const w = Math.max(Math.min(g.RX, X(e.t1)) - xa, 1);
      P.push(`<rect x="${xa}" y="${g.vTop}" width="${w}" height="${g.vH}" fill="url(#${this.clipId()}-h)" opacity=".5"/>`);
      P.push(`<rect x="${xa}" y="${g.cTop}" width="${w}" height="${g.cH}" fill="url(#${this.clipId()}-h)" opacity=".5"/>`);
    }
    P.push(`<g clip-path="url(#${this.clipId()})">`);
    // selected-step shading in both panes
    for (const e of vis) {
      if (!sel.has(e.stepIndex)) continue;
      const xa = X(e.t0);
      const w = Math.max(X(e.t1) - xa, 1.5);
      P.push(`<rect x="${xa}" y="${g.vTop}" width="${w}" height="${g.vH}" class="tc-sel"/>`);
      P.push(`<rect x="${xa}" y="${g.cTop}" width="${w}" height="${g.cH}" class="tc-sel"/>`);
    }
    P.push('</g>');

    // voltage grid (left axis)
    for (const t of ticks(v0, v1, 5, [1, 2, 2.5, 5])) {
      const y = yV(t);
      P.push(`<line x1="${L}" x2="${g.RX}" y1="${y}" y2="${y}" class="tc-grid"/>`);
      P.push(`<text class="tc-num" x="${L - 7}" y="${y + 3.5}" text-anchor="end">${t.toFixed(v1 - v0 < 1 ? 2 : 1)}</text>`);
    }
    // current grid (right axis)
    for (const t of ticks(-dom.cLim, dom.cLim, 4, [1, 2, 2.5, 5])) {
      const y = yC(t);
      P.push(`<line x1="${L}" x2="${g.RX}" y1="${y}" y2="${y}" class="${t === 0 ? 'tc-zero' : 'tc-grid'}"/>`);
      P.push(`<text class="tc-num" x="${g.RX + 7}" y="${y + 3.5}">${t === 0 ? '0' : `${t > 0 ? '+' : '−'}${+Math.abs(t).toFixed(3)}`}</text>`);
    }
    P.push(`<line x1="${L}" x2="${g.RX}" y1="${g.vTop + g.vH}" y2="${g.vTop + g.vH}" class="tc-axis"/>`);
    P.push(`<line x1="${L}" x2="${L}" y1="${g.vTop}" y2="${g.vTop + g.vH}" class="tc-axis"/>`);
    P.push(`<line x1="${g.RX}" x2="${g.RX}" y1="${g.cTop}" y2="${g.cTop + g.cH}" class="tc-axis"/>`);

    // cell window (dotted) and safety limits (red), labelled in the right gutter
    const sf = d.safety ?? {};
    const labels = [];
    const hline = (val, cls, label) => {
      if (!Number.isFinite(val) || val < v0 || val > v1) return;
      const y = yV(val);
      P.push(`<line x1="${L}" x2="${g.RX}" y1="${y}" y2="${y}" class="${cls}"/>`);
      labels.push({ y, html: `${label} <tspan class="tc-num">${val.toFixed(2)}</tspan>` });
    };
    hline(sf.vUpper, 'tc-safety', 'safety');
    hline(sf.vLower, 'tc-safety', 'safety');
    if (Math.abs((sf.vUpper ?? -9) - d.cell.vMax) > 0.005) hline(d.cell.vMax, 'tc-window', 'max');
    if (Math.abs((sf.vLower ?? -9) - d.cell.vMin) > 0.005) hline(d.cell.vMin, 'tc-window', 'min');
    // keep gutter labels from overlapping when limits sit close together
    labels.sort((p1, p2) => p1.y - p2.y);
    for (let k = 1; k < labels.length; k += 1) labels[k].y = Math.max(labels[k].y, labels[k - 1].y + 12);
    for (const lb of labels) P.push(`<text class="tc-lim" x="${g.RX + 7}" y="${lb.y + 3.5}">${lb.html}</text>`);

    // series
    P.push(`<g clip-path="url(#${this.clipId()})">`);
    // Selection changes redraw the chart but not the traces: reuse them.
    const key = `${ta}|${tb}|${g.pw}|${v0}|${v1}|${dom.cLim}|${g.vTop}`;
    if (this.lines?.sim !== sim || this.lines.key !== key) {
      this.lines = { sim, key, v: this.series(sim.v, yV, g), c: this.series(sim.c, yC, g) };
    }
    P.push(`<polyline points="${this.lines.v}" class="tc-v"/>`);
    P.push(`<polyline points="${this.lines.c}" class="tc-c"/>`);

    // moments where something goes wrong
    for (const iss of d.issues ?? []) {
      if (!Number.isFinite(iss.t) || !POINT_EVENTS.has(iss.code) || iss.t < ta || iss.t > tb) continue;
      const cx = X(iss.t);
      const cy = yV(sim.v[sampleAt(sim, iss.t)]);
      if (iss.severity === 'error') P.push(`<circle cx="${cx}" cy="${cy}" r="4.5" fill="${COL.err}" stroke="#fff" stroke-width="2"/>`);
      else P.push(`<path d="M${cx},${cy - 6}L${cx + 5.5},${cy + 4}L${cx - 5.5},${cy + 4}Z" fill="${COL.warn}" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>`);
    }

    // compressed view: a faint line where time was cut (the // marks go on the axis)
    for (const br of sim.breaks ?? []) {
      if (br.t < ta || br.t > tb) continue;
      const bx = X(br.t);
      P.push(`<line x1="${bx}" x2="${bx}" y1="${g.vTop}" y2="${g.laneTop + g.laneH}" class="tc-break"/>`);
    }

    // step lane
    let lastX = -Infinity;
    for (const e of vis) {
      const xa = Math.max(L, X(e.t0));
      const xb = Math.min(g.RX, X(e.t1));
      if (e.t1 - e.t0 < 1) {
        P.push(`<rect x="${xa - 1}" y="${g.laneTop - 3}" width="2" height="${g.laneH + 6}" fill="${COL.warn}"/>`);
        continue;
      }
      if (xb < lastX + 0.5) continue; // sub-pixel runs at this zoom
      lastX = xb;
      const isSel = sel.has(e.stepIndex);
      const st = steps[e.stepIndex];
      const kind = STEP_TYPES[st?.type]?.kind;
      const cls = isSel ? 'tc-run tc-run-sel' : kind === 'rest' ? 'tc-run tc-run-rest' : 'tc-run';
      // inline style: a CSS class fill would beat a fill attribute
      const fill = kind === 'pause' && !isSel ? ` style="fill:url(#${this.clipId()}-h)"` : '';
      P.push(`<rect x="${xa + 0.5}" y="${g.laneTop + 0.5}" width="${Math.max(xb - xa - 1, 1)}" height="${g.laneH - 1}" rx="1.5" class="${cls}"${fill}/>`);
      // Step number, plus its label (Aging, Degassing…) when there is room.
      const withLabel = st?.label ? `${e.stepIndex + 1} ${st.label}` : '';
      const txt = withLabel && xb - xa > withLabel.length * 6.2 + 10 ? withLabel : xb - xa > 18 ? String(e.stepIndex + 1) : '';
      if (txt) {
        P.push(`<text class="tc-lane${isSel ? ' sel' : ''}" x="${(xa + xb) / 2}" y="${g.laneTop + g.laneH / 2 + 3.5}" text-anchor="middle">${esc(txt)}</text>`);
      }
    }
    P.push('</g>');
    P.push(`<text class="tc-lbl" x="${L - 7}" y="${g.laneTop + g.laneH / 2 + 3.5}" text-anchor="end">Step</text>`);

    // time axis
    if (sim.tReal) {
      // Compressed: ticks at even spacing, labelled with the real test time there.
      const real = (t) => { const k = sampleAt(sim, t); return sim.tReal[k] + (t - sim.t[k]); };
      // unit and decimals from the real time the view spans, so zoomed-in labels stay distinct
      const u = axisUnit(Math.max(real(tb) - real(ta), 1), real(tb));
      const nT = Math.max(4, Math.floor(g.pw / 90));
      const realStep = (real(tb) - real(ta)) / nT / u.div;
      const dec = Math.min(3, Math.max(u.div >= 3600 ? 1 : 0, Math.ceil(-Math.log10(Math.max(realStep, 1e-9)))));
      const useClock = real(tb) / u.div >= CLOCK_FROM;
      for (let j = 0; j < nT; j += 1) { // last tick would collide with the axis label
        const t = ta + ((tb - ta) * j) / nT;
        const xx = X(t);
        P.push(`<line x1="${xx}" x2="${xx}" y1="${g.laneTop + g.laneH + 3}" y2="${g.laneTop + g.laneH + 7}" class="tc-axis"/>`);
        P.push(`<text class="tc-num" x="${xx}" y="${g.axTop + 3}" text-anchor="middle">${useClock ? clock(real(t), realStep * u.div) : +(real(t) / u.div).toFixed(dec)}</text>`);
      }
      P.push(`<text class="tc-lbl" x="${g.RX + 7}" y="${g.axTop + 3}">test time${useClock ? '' : `, ${u.name}`}</text>`);
    } else {
      const u = axisUnit(tb - ta, tb);
      const useClock = tb / u.div >= CLOCK_FROM;
      // clock labels are wider: fewer ticks
      const tks = ticks(ta / u.div, tb / u.div, Math.max(useClock ? 2 : 4, Math.floor(g.pw / (useClock ? 120 : 75))), [1, 2, 3, 5, 6]);
      const step = tks.length > 1 ? (tks[1] - tks[0]) * u.div : tb - ta;
      for (const tk of tks) {
        const xx = X(tk * u.div);
        if (xx > g.RX - 16) continue; // would run into the "time, h" label
        P.push(`<line x1="${xx}" x2="${xx}" y1="${g.laneTop + g.laneH + 3}" y2="${g.laneTop + g.laneH + 7}" class="tc-axis"/>`);
        P.push(`<text class="tc-num" x="${xx}" y="${g.axTop + 3}" text-anchor="middle">${useClock ? clock(tk * u.div, step) : +tk.toFixed(4)}</text>`);
      }
      P.push(`<text class="tc-lbl" x="${g.RX + 7}" y="${g.axTop + 3}">time${useClock ? '' : `, ${u.name}`}</text>`);
    }

    // axis breaks: // on the voltage-pane baseline and on the time axis
    const slash = (x, y) => `<rect x="${x - 5}" y="${y - 5}" width="10" height="10" fill="#fff"/><path d="M${x - 6},${y + 4} l4,-8 M${x},${y + 4} l4,-8" class="tc-slash"/>`;
    for (const br of sim.breaks ?? []) {
      if (br.t < ta || br.t > tb) continue;
      const bx = X(br.t);
      P.push(slash(bx, g.vTop + g.vH));
      P.push(slash(bx, g.laneTop + g.laneH + 5));
    }
    // loop brackets: ×count, how many runs are shown
    for (const lp of sim.loops ?? []) {
      if (lp.t1 < ta || lp.t0 > tb) continue;
      const xa = Math.max(L, X(lp.t0)) + 1;
      const xb = Math.min(g.RX, X(lp.t1)) - 1;
      if (xb - xa < 4) continue;
      const y = g.brTop + lp.depth * 18 + 10;
      P.push(`<path d="M${xa},${y + 5} V${y} H${xb} V${y + 5}" class="tc-bracket"/>`);
      const label = lp.shown < lp.count ? `×${lp.count} · ${lp.shown} shown` : `×${lp.count}`;
      if (xb - xa > label.length * 6 + 12) {
        P.push(`<rect x="${(xa + xb) / 2 - label.length * 3.1 - 4}" y="${y - 7}" width="${label.length * 6.2 + 8}" height="13" fill="#fff"/>`);
        P.push(`<text class="tc-brlabel" x="${(xa + xb) / 2}" y="${y + 3.5}" text-anchor="middle">${label}</text>`);
      } else if (xb - xa > 26) {
        P.push(`<rect x="${(xa + xb) / 2 - 12}" y="${y - 7}" width="24" height="13" fill="#fff"/>`);
        P.push(`<text class="tc-brlabel" x="${(xa + xb) / 2}" y="${y + 3.5}" text-anchor="middle">×${lp.count}</text>`);
      }
    }

    // pane labels
    P.push(`<line x1="${L}" x2="${L + 14}" y1="${g.vTop - 11}" y2="${g.vTop - 11}" stroke="${COL.v}" stroke-width="2" stroke-linecap="round"/>`);
    P.push(`<text class="tc-head" x="${L + 20}" y="${g.vTop - 7}">Voltage <tspan class="tc-unit">V</tspan></text>`);
    P.push(`<text class="tc-head" x="${g.RX - 20}" y="${g.cTop - 8}" text-anchor="end">Current <tspan class="tc-unit">C, + charge</tspan></text>`);
    P.push(`<line x1="${g.RX - 14}" x2="${g.RX}" y1="${g.cTop - 12}" y2="${g.cTop - 12}" stroke="${COL.c}" stroke-width="2" stroke-linecap="round"/>`);

    this.plot.innerHTML = `<svg width="${g.W}" height="${g.H}" viewBox="0 0 ${g.W} ${g.H}" role="img" aria-label="Simulated voltage and current over time">${P.join('')}</svg>`;
    this.g = g;
  }

  clipId() {
    if (!this._clip) this._clip = `tc${Math.random().toString(36).slice(2, 8)}`;
    return this._clip;
  }

  // Polyline points for samples in view, at most ~4 points per pixel column.
  series(arr, toY, g) {
    const { t } = this.data.sim;
    const i0 = Math.max(0, sampleAt(this.data.sim, this.view[0]) - 1);
    const i1 = Math.min(t.length - 1, sampleAt(this.data.sim, this.view[1]) + 1);
    const out = [];
    const pt = (x, y) => out.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    if (i1 - i0 < g.pw * 2) {
      for (let k = i0; k <= i1; k += 1) pt(this.x(t[k], g), toY(arr[k]));
      return out.join(' ');
    }
    let col = null; let first = 0; let last = 0; let mn = 0; let mx = 0;
    const flush = () => { const x = col + 0.5; pt(x, first); pt(x, mn); pt(x, mx); pt(x, last); };
    for (let k = i0; k <= i1; k += 1) {
      const px = Math.floor(this.x(t[k], g));
      const y = toY(arr[k]);
      if (px !== col) {
        if (col !== null) flush();
        col = px; first = y; last = y; mn = y; mx = y;
      } else {
        last = y;
        if (y < mn) mn = y;
        if (y > mx) mx = y;
      }
    }
    if (col !== null) flush();
    return out.join(' ');
  }

  bind() {
    const el = this.el;
    const pos = (e) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const inPlot = (p) => this.g && p.x >= L && p.x <= this.g.RX;
    let drag = null;

    el.addEventListener('wheel', (e) => {
      if (!this.opts.interactive || !this.data?.sim?.duration || !this.g) return;
      const dur = this.data.sim.duration;
      const span = this.view[1] - this.view[0];
      // sideways (trackpad swipe, shift+wheel): pan
      const dx = e.deltaX || (e.shiftKey ? e.deltaY : 0);
      if (Math.abs(dx) > Math.abs(e.shiftKey ? 0 : e.deltaY)) {
        if (span >= dur) return;
        e.preventDefault();
        const a = Math.min(Math.max(0, this.view[0] + (dx / this.g.pw) * span), dur - span);
        this.zoomTo(a, a + span);
        this.hover(pos(e)); // the moment under the cursor changed
        return;
      }
      // zooming out when already showing everything: let the page scroll
      if (e.deltaY > 0 && span >= dur) return;
      e.preventDefault();
      const p = pos(e);
      const tc = this.t(Math.min(Math.max(p.x, L), this.g.RX), this.g);
      const k = Math.exp(e.deltaY * 0.0015);
      let a = tc - (tc - this.view[0]) * k;
      let b = tc + (this.view[1] - tc) * k;
      if (b - a >= dur) { a = 0; b = dur; }
      if (b - a < 2) return;
      if (a < 0) { b -= a; a = 0; }
      if (b > dur) { a -= b - dur; b = dur; }
      this.zoomTo(a, b);
      this.hover(p); // the moment under the cursor changed
    }, { passive: false });

    el.addEventListener('pointerdown', (e) => {
      if (!this.data?.sim?.duration) return;
      drag = { x: pos(e).x, view: this.view.slice(), moved: false };
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener('pointermove', (e) => {
      const p = pos(e);
      if (drag && this.opts.interactive) {
        const dx = p.x - drag.x;
        if (Math.abs(dx) > 3) drag.moved = true;
        if (drag.moved) {
          const span = drag.view[1] - drag.view[0];
          const dur = this.data.sim.duration;
          const a = Math.min(Math.max(0, drag.view[0] - (dx / this.g.pw) * span), dur - span);
          this.view = [a, a + span];
          this.fitted = false;
          this.requestRender();
        }
      }
      this.hover(p);
    });
    el.addEventListener('pointerup', (e) => {
      const p = pos(e);
      if (drag && !drag.moved && inPlot(p)) {
        const ex = execAt(this.data.sim, this.t(p.x, this.g));
        if (ex) this.opts.onPick?.(ex.stepIndex, ex);
      }
      if (drag?.moved) this.opts.onView?.(this.view);
      drag = null;
    });
    el.addEventListener('pointercancel', () => { drag = null; }); // the browser took over the touch to scroll the page
    el.addEventListener('pointerleave', () => { this.cross.hidden = true; this.tip.hidden = true; });
    el.addEventListener('dblclick', () => { if (this.opts.interactive) this.fit(); });
  }

  breakNear(x, g) {
    const br = (this.data.sim.breaks ?? []).find((b) => Math.abs(this.x(b.t, g) - x) < 6);
    if (!br) return '';
    return `<div class="tt-break">// ${br.kind === 'time' ? `${fmtDuration(br.time)} of this step cut` : `${br.runs} runs cut (${fmtDuration(br.time)})`}</div>`;
  }

  hover(p) {
    const d = this.data;
    const g = this.g;
    if (!d?.sim?.duration || !g || p.x < L || p.x > g.RX || p.y > g.axTop) {
      this.cross.hidden = true;
      this.tip.hidden = true;
      return;
    }
    const t = this.t(p.x, g);
    const k = sampleAt(d.sim, t);
    const ex = execAt(d.sim, t);
    const step = ex ? d.steps[ex.stepIndex] : null;
    const c = d.sim.c[k];
    const runs = ex ? d.sim.passes[ex.stepIndex] : 0;
    this.cross.hidden = false;
    this.cross.style.left = `${Math.round(p.x)}px`;
    this.cross.style.top = `${g.vTop}px`;
    this.cross.style.height = `${g.laneTop + g.laneH - g.vTop}px`;
    this.tip.innerHTML = `
      <div class="tt-t">${fmtDuration(d.sim.tReal ? d.sim.tReal[k] + (t - d.sim.t[k]) : t, { precise: true, parts: this.view[1] - this.view[0] < 3600 ? 4 : 2 })}</div>${this.breakNear(p.x, g)}
      <div><span class="tt-v">${d.sim.v[k].toFixed(3)} V</span>  <span class="tt-c">${c > 0 ? '+' : c < 0 ? '−' : ''}${fmtRate(Math.abs(c))}</span> <span class="tt-dim">${fmtAmps(Math.abs(c) * d.cell.capacityAh)}</span></div>
      <div class="tt-dim">${d.sim.soc[k] <= FRESH_SOC + 5e-4 ? 'fresh cell, 0 V' : d.sim.soc[k] < 0 ? 'below 0 % SOC (fresh cell)' : `SOC ${(d.sim.soc[k] * 100).toFixed(1)} %`}</div>
      ${step ? `<div>Step ${ex.stepIndex + 1} · ${esc(STEP_TYPES[step.type]?.label ?? step.type)}${step.label ? ` · ${esc(step.label)}` : ''}${runs > 1 ? ` · run ${ex.pass}/${runs}` : ''}</div>
      <div class="tt-dim">${fmtDuration(ex.t1 - ex.t0, { precise: true })}, ended by ${esc(reasonText(ex.reason))}</div>` : ''}`;
    this.tip.hidden = false;
    const tw = this.tip.offsetWidth;
    this.tip.style.left = `${p.x + 14 + tw > g.W ? p.x - tw - 14 : p.x + 14}px`;
    this.tip.style.top = `${Math.max(0, p.y - 12)}px`;
  }
}
