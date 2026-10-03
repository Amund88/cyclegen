// Time chart: voltage (left axis) and current in C (right axis) against time,
// a step lane showing which step runs when, issue markers, and an overview
// strip for navigating long tests. Canvas-based with per-pixel min/max
// decimation so 500-cycle runs stay smooth.

import { sampleAt, execAt } from '../core/simulate.js';
import { STEP_TYPES } from '../core/protocol.js';
import { fmtDuration, fmtRate, fmtAmps, escapeHtml } from '../core/format.js';

const PAD = { l: 56, r: 58, t: 20 };
const PLOT_H = 250;
const LANE_GAP = 6;
const LANE_H = 20;
const AXIS_H = 34;
const HEIGHT = PAD.t + PLOT_H + LANE_GAP + LANE_H + AXIS_H;
const OV_H = 40;

const REASONS = {
  voltage: 'cutoff voltage',
  current: 'stop current',
  time: 'time limit',
  capacity: 'capacity limit',
  'safety-upper': 'SAFETY: upper voltage',
  'safety-lower': 'SAFETY: lower voltage',
  'safety-current': 'SAFETY: current',
  runaway: 'runaway (cutoff unreachable)',
  'no-limit': 'no end condition',
  invalid: 'invalid parameters',
  stuck: '60 days without reaching a limit',
  budget: 'simulation budget',
};
export const reasonText = (r) => REASONS[r] ?? r;

function niceStep(span, target) {
  const raw = span / Math.max(target, 1);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * mag;
}

function ticks(lo, hi, target) {
  const step = niceStep(hi - lo, target);
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(+v.toFixed(10));
  return { step, values: out };
}

function timeUnit(span) {
  if (span < 300) return { div: 1, name: 's' };
  if (span < 5 * 3600) return { div: 60, name: 'min' };
  if (span < 5 * 86400) return { div: 3600, name: 'h' };
  return { div: 86400, name: 'days' };
}

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export class TimeChart {
  constructor(root, { onPick, onIssue, emptyText = 'Nothing to show yet.' } = {}) {
    this.root = root;
    this.onPick = onPick;
    this.onIssue = onIssue;
    root.classList.add('tchart');
    root.innerHTML = `
      <div class="tchart-bar">
        <div class="legend">
          <span class="lg lg-v">Voltage (V)</span>
          <span class="lg lg-c">Current (C)</span>
          <span class="lg lg-box lg-chg">charge</span>
          <span class="lg lg-box lg-dchg">discharge</span>
          <span class="lg lg-box lg-rest">rest</span>
          <span class="lg lg-safety">safety limits</span>
        </div>
        <div class="tchart-actions">
          <span class="tchart-hint">scroll to zoom · drag to pan · double-click to fit</span>
          <button class="btn btn-ghost btn-sm" data-act="sel">Zoom to selection</button>
          <button class="btn btn-ghost btn-sm" data-act="fit">Fit</button>
        </div>
      </div>
      <div class="tchart-stage">
        <canvas class="tchart-main"></canvas>
        <div class="tchart-tip" hidden></div>
        <div class="tchart-empty">${escapeHtml(emptyText)}</div>
      </div>
      <canvas class="tchart-ov"></canvas>`;
    this.canvas = root.querySelector('.tchart-main');
    this.ov = root.querySelector('.tchart-ov');
    this.tip = root.querySelector('.tchart-tip');
    this.emptyEl = root.querySelector('.tchart-empty');
    this.data = null;
    this.view = [0, 1];
    this.fitted = true;
    this.sel = new Set();
    this.hoverX = null;
    this.markers = [];

    root.querySelector('[data-act="fit"]').addEventListener('click', () => this.fit());
    root.querySelector('[data-act="sel"]').addEventListener('click', () => this.zoomToSelection());
    this.bindPointer();
    new ResizeObserver(() => this.draw()).observe(this.canvas.parentElement);
  }

  // data: { sim, cell, safety, issues, steps }
  setData(data) {
    const prevDur = this.data?.sim?.duration;
    this.data = data;
    const dur = data?.sim?.duration ?? 0;
    this.emptyEl.hidden = dur > 0;
    if (!dur) { this.view = [0, 1]; this.fitted = true; }
    else if (this.fitted || prevDur == null) this.view = [0, dur];
    else {
      const span = Math.min(this.view[1] - this.view[0], dur);
      const t0 = Math.min(Math.max(0, this.view[0]), dur - span);
      this.view = [t0, t0 + span];
    }
    this.computeRanges();
    this.draw();
  }

  setSelection(indices) {
    this.sel = new Set(indices);
    this.draw();
  }

  fit() {
    const dur = this.data?.sim?.duration;
    if (!dur) return;
    this.view = [0, dur];
    this.fitted = true;
    this.draw();
  }

  zoomTo(t0, t1) {
    const dur = this.data?.sim?.duration;
    if (!dur) return;
    let a = Math.max(0, t0);
    let b = Math.min(dur, t1);
    if (b - a < 2) { const m = (a + b) / 2; a = Math.max(0, m - 1); b = Math.min(dur, m + 1); }
    this.view = [a, b];
    this.fitted = a <= 0 && b >= dur;
    this.draw();
  }

  // Zoom so the first run of the selection (plus context) fills the view.
  zoomToSelection() {
    const ex = this.data?.sim?.execs.find((e) => this.sel.has(e.stepIndex));
    if (!ex) return;
    this.focusExec(ex);
  }

  focusExec(ex) {
    const span = Math.max(ex.t1 - ex.t0, 60);
    this.zoomTo(ex.t0 - span * 0.6, ex.t1 + span * 0.6);
  }

  focusTime(t) {
    const ex = execAt(this.data.sim, t);
    if (ex) this.focusExec(ex);
    else this.zoomTo(t - 1800, t + 1800);
  }

  computeRanges() {
    const d = this.data;
    if (!d?.sim || d.sim.t.length === 0) return;
    const { v, c } = d.sim;
    let vLo = Infinity; let vHi = -Infinity; let cLo = 0; let cHi = 0;
    for (let k = 0; k < v.length; k += 1) {
      if (v[k] < vLo) vLo = v[k];
      if (v[k] > vHi) vHi = v[k];
      if (c[k] < cLo) cLo = c[k];
      if (c[k] > cHi) cHi = c[k];
    }
    for (const x of [d.cell.vMin, d.cell.vMax, d.safety?.vUpper, d.safety?.vLower]) {
      if (Number.isFinite(x)) { vLo = Math.min(vLo, x); vHi = Math.max(vHi, x); }
    }
    // Keep runaway runs readable: clip voltage range to a sane window around the cell limits.
    vLo = Math.max(vLo, d.cell.vMin - 1);
    vHi = Math.min(vHi, d.cell.vMax + 0.6);
    const vp = (vHi - vLo) * 0.06 || 0.1;
    this.vRange = [vLo - vp, vHi + vp];
    if (cHi - cLo < 1e-9) { cLo = -1; cHi = 1; }
    const cp = (cHi - cLo) * 0.08;
    this.cRange = [cLo - cp, cHi + cp];
  }

  geom() {
    const W = this.canvas.parentElement.clientWidth || 800;
    return { W, x0: PAD.l, x1: W - PAD.r, y0: PAD.t, y1: PAD.t + PLOT_H, laneY: PAD.t + PLOT_H + LANE_GAP };
  }

  tToX(t, g) { return g.x0 + ((t - this.view[0]) / (this.view[1] - this.view[0])) * (g.x1 - g.x0); }
  xToT(x, g) { return this.view[0] + ((x - g.x0) / (g.x1 - g.x0)) * (this.view[1] - this.view[0]); }

  draw() {
    const g = this.geom();
    const dpr = window.devicePixelRatio || 1;
    for (const [cv, h] of [[this.canvas, HEIGHT], [this.ov, OV_H]]) {
      cv.style.width = `${g.W}px`;
      cv.style.height = `${h}px`;
      if (cv.width !== Math.round(g.W * dpr) || cv.height !== Math.round(h * dpr)) {
        cv.width = Math.round(g.W * dpr);
        cv.height = Math.round(h * dpr);
      }
    }
    const ctx = this.canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, g.W, HEIGHT);
    this.drawMain(ctx, g);
    const octx = this.ov.getContext('2d');
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    octx.clearRect(0, 0, g.W, OV_H);
    this.drawOverview(octx, g);
  }

  drawMain(ctx, g) {
    const d = this.data;
    const col = {
      grid: css('--chart-grid'), axis: css('--text-3'), text: css('--text-2'),
      v: css('--series-v'), c: css('--series-c'), chg: css('--kind-chg'), dchg: css('--kind-dchg'),
      rest: css('--kind-rest'), err: css('--sev-error'), warn: css('--sev-warn'), info: css('--sev-info'),
      sel: css('--sel-band'), selLine: css('--accent'), limit: css('--text-3'),
    };
    ctx.font = '11px Inter, system-ui, sans-serif';
    ctx.lineJoin = 'round';

    // frame
    ctx.strokeStyle = col.grid;
    ctx.lineWidth = 1;
    ctx.strokeRect(g.x0 + 0.5, g.y0 + 0.5, g.x1 - g.x0, g.y1 - g.y0);
    if (!d?.sim || !d.sim.duration) return;
    const sim = d.sim;
    const [vLo, vHi] = this.vRange;
    const [cLo, cHi] = this.cRange;
    const vY = (v) => g.y1 - ((v - vLo) / (vHi - vLo)) * (g.y1 - g.y0);
    const cY = (c) => g.y1 - ((c - cLo) / (cHi - cLo)) * (g.y1 - g.y0);
    const [ta, tb] = this.view;

    // selected-step bands
    if (this.sel.size) {
      ctx.fillStyle = col.sel;
      for (const ex of this.visibleExecs()) {
        if (!this.sel.has(ex.stepIndex)) continue;
        const xa = Math.max(g.x0, this.tToX(ex.t0, g));
        const xb = Math.min(g.x1, this.tToX(ex.t1, g));
        ctx.fillRect(xa, g.y0, Math.max(1, xb - xa), g.y1 - g.y0);
      }
    }

    // grid + V axis
    const vt = ticks(vLo, vHi, 6);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const v of vt.values) {
      const y = Math.round(vY(v)) + 0.5;
      ctx.strokeStyle = col.grid;
      ctx.beginPath(); ctx.moveTo(g.x0, y); ctx.lineTo(g.x1, y); ctx.stroke();
      ctx.fillStyle = col.v;
      ctx.fillText(v.toFixed(vt.step < 0.1 ? 2 : 1), g.x0 - 6, y);
    }
    // C axis
    const ct = ticks(cLo, cHi, 6);
    ctx.textAlign = 'left';
    for (const c of ct.values) {
      ctx.fillStyle = col.c;
      ctx.fillText(`${+c.toFixed(3)}`, g.x1 + 6, cY(c));
    }
    ctx.save();
    ctx.fillStyle = col.v;
    ctx.translate(14, (g.y0 + g.y1) / 2); ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center'; ctx.fillText('Voltage (V)', 0, 0);
    ctx.restore();
    ctx.save();
    ctx.fillStyle = col.c;
    ctx.translate(g.W - 12, (g.y0 + g.y1) / 2); ctx.rotate(Math.PI / 2);
    ctx.textAlign = 'center'; ctx.fillText('Current (C)   + charge / − discharge', 0, 0);
    ctx.restore();

    // time axis
    const unit = timeUnit(tb - ta);
    const tt = ticks(ta / unit.div, tb / unit.div, Math.max(3, Math.floor((g.x1 - g.x0) / 90)));
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const axisY = g.laneY + LANE_H + 6;
    for (const tv of tt.values) {
      const x = Math.round(this.tToX(tv * unit.div, g)) + 0.5;
      ctx.strokeStyle = col.grid;
      ctx.beginPath(); ctx.moveTo(x, g.y0); ctx.lineTo(x, g.y1); ctx.stroke();
      ctx.fillStyle = col.text;
      ctx.fillText(`${+tv.toFixed(6)}`, x, axisY);
    }
    ctx.textAlign = 'right';
    ctx.fillStyle = col.axis;
    ctx.fillText(`time (${unit.name})`, g.x1, axisY + 14);

    ctx.save();
    ctx.beginPath();
    ctx.rect(g.x0, g.y0, g.x1 - g.x0, g.y1 - g.y0);
    ctx.clip();

    // zero current, cell window, safety
    const hline = (y, color, dash, width = 1) => {
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash);
      ctx.beginPath(); ctx.moveTo(g.x0, y); ctx.lineTo(g.x1, y); ctx.stroke();
      ctx.setLineDash([]);
    };
    hline(Math.round(cY(0)) + 0.5, col.c, [2, 4]);
    hline(vY(d.cell.vMax), col.limit, [1, 3]);
    hline(vY(d.cell.vMin), col.limit, [1, 3]);
    if (Number.isFinite(d.safety?.vUpper)) hline(vY(d.safety.vUpper), col.err, [6, 4], 1.2);
    if (Number.isFinite(d.safety?.vLower)) hline(vY(d.safety.vLower), col.err, [6, 4], 1.2);

    this.drawSeries(ctx, g, sim.c, cY, col.c, 1.4);
    this.drawSeries(ctx, g, sim.v, vY, col.v, 1.8);

    // hover crosshair
    if (this.hoverX != null) {
      ctx.strokeStyle = col.axis; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(this.hoverX + 0.5, g.y0); ctx.lineTo(this.hoverX + 0.5, g.y1); ctx.stroke();
    }
    ctx.restore();

    // cell window labels
    ctx.fillStyle = col.axis;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText('cell max', g.x0 + 4, vY(d.cell.vMax) - 1);
    ctx.textBaseline = 'top';
    ctx.fillText('cell min', g.x0 + 4, vY(d.cell.vMin) + 1);

    this.drawLane(ctx, g, col);
    this.drawMarkers(ctx, g, col);
  }

  drawSeries(ctx, g, arr, toY, color, width) {
    const { t } = this.data.sim;
    const [ta, tb] = this.view;
    const i0 = Math.max(0, sampleAt(this.data.sim, ta) - 1);
    const i1 = Math.min(t.length - 1, sampleAt(this.data.sim, tb) + 1);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    // M4 decimation: per pixel column keep first, min, max, last.
    let col = null; let first = 0; let last = 0; let lo = 0; let hi = 0; let started = false;
    const flush = () => {
      const x = col + 0.5;
      const pts = [first, lo, hi, last];
      for (const y of pts) {
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      }
    };
    const n = i1 - i0;
    if (n < (g.x1 - g.x0) * 2) {
      for (let k = i0; k <= i1; k += 1) {
        const x = this.tToX(t[k], g);
        const y = toY(arr[k]);
        if (k === i0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
    } else {
      for (let k = i0; k <= i1; k += 1) {
        const px = Math.floor(this.tToX(t[k], g));
        const y = toY(arr[k]);
        if (px !== col) {
          if (col !== null) flush();
          col = px; first = y; last = y; lo = y; hi = y;
        } else {
          last = y;
          if (y < lo) lo = y;
          if (y > hi) hi = y;
        }
      }
      if (col !== null) flush();
    }
    ctx.stroke();
  }

  visibleExecs() {
    const ex = this.data?.sim?.execs ?? [];
    const [ta, tb] = this.view;
    let lo = 0; let hi = ex.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (ex[m].t1 < ta) lo = m + 1; else hi = m; }
    const out = [];
    for (let k = lo; k < ex.length && ex[k].t0 <= tb; k += 1) out.push(ex[k]);
    return out;
  }

  drawLane(ctx, g, col) {
    const steps = this.data.steps;
    const y = g.laneY;
    ctx.fillStyle = css('--surface-2');
    ctx.fillRect(g.x0, y, g.x1 - g.x0, LANE_H);
    let lastPx = -1;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    const immediates = [];
    for (const ex of this.visibleExecs()) {
      const xa = Math.max(g.x0, this.tToX(ex.t0, g));
      const xb = Math.min(g.x1, this.tToX(ex.t1, g));
      if (ex.t1 - ex.t0 < 1) { immediates.push(xa); continue; }
      if (xb < lastPx + 0.5) continue;
      const kind = STEP_TYPES[steps[ex.stepIndex]?.type]?.kind ?? 'rest';
      ctx.globalAlpha = this.sel.size && !this.sel.has(ex.stepIndex) ? 0.45 : 1;
      ctx.fillStyle = col[kind] ?? col.rest;
      ctx.fillRect(xa, y + 1, Math.max(1, xb - xa - 1), LANE_H - 2);
      ctx.globalAlpha = 1;
      if (this.sel.has(ex.stepIndex)) {
        ctx.strokeStyle = col.selLine; ctx.lineWidth = 2;
        ctx.strokeRect(xa + 1, y + 1, Math.max(1, xb - xa - 2), LANE_H - 2);
      }
      if (xb - xa > 22) {
        ctx.fillStyle = '#0b1220';
        ctx.fillText(String(ex.stepIndex + 1), (xa + xb) / 2, y + LANE_H / 2 + 0.5);
      }
      lastPx = xb;
    }
    // Zero-length runs are bugs more often than not: mark them.
    ctx.fillStyle = col.warn;
    for (const x of immediates) {
      ctx.beginPath();
      ctx.moveTo(x, y + LANE_H + 1); ctx.lineTo(x - 4, y + LANE_H + 7); ctx.lineTo(x + 4, y + LANE_H + 7);
      ctx.fill();
    }
  }

  drawMarkers(ctx, g, col) {
    this.markers = [];
    const issues = (this.data.issues ?? []).filter((i) => Number.isFinite(i.t));
    const [ta, tb] = this.view;
    for (const iss of issues) {
      if (iss.t < ta || iss.t > tb) continue;
      const x = this.tToX(iss.t, g);
      const c = col[iss.severity === 'error' ? 'err' : iss.severity === 'warn' ? 'warn' : 'info'];
      ctx.fillStyle = c;
      ctx.beginPath();
      ctx.moveTo(x, g.y0 - 2); ctx.lineTo(x - 5, g.y0 - 11); ctx.lineTo(x + 5, g.y0 - 11);
      ctx.fill();
      ctx.strokeStyle = c; ctx.globalAlpha = 0.35; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x + 0.5, g.y0); ctx.lineTo(x + 0.5, g.y1); ctx.stroke();
      ctx.globalAlpha = 1;
      this.markers.push({ x, issue: iss });
    }
  }

  drawOverview(ctx, g) {
    const d = this.data;
    ctx.fillStyle = css('--surface-2');
    ctx.fillRect(g.x0, 0, g.x1 - g.x0, OV_H);
    if (!d?.sim?.duration) return;
    const dur = d.sim.duration;
    const { t, v } = d.sim;
    const [vLo, vHi] = this.vRange;
    const X = (tt) => g.x0 + (tt / dur) * (g.x1 - g.x0);
    const Y = (vv) => OV_H - 4 - ((vv - vLo) / (vHi - vLo)) * (OV_H - 8);
    // min/max per pixel
    ctx.strokeStyle = css('--series-v');
    ctx.globalAlpha = 0.7;
    ctx.lineWidth = 1;
    ctx.beginPath();
    let px = -1; let lo = 0; let hi = 0;
    for (let k = 0; k < t.length; k += 1) {
      const p = Math.floor(X(t[k]));
      const y = Y(v[k]);
      if (p !== px) {
        if (px >= 0) { ctx.moveTo(px + 0.5, lo); ctx.lineTo(px + 0.5, hi + 0.5); }
        px = p; lo = y; hi = y;
      } else { if (y < lo) lo = y; if (y > hi) hi = y; }
    }
    if (px >= 0) { ctx.moveTo(px + 0.5, lo); ctx.lineTo(px + 0.5, hi + 0.5); }
    ctx.stroke();
    ctx.globalAlpha = 1;
    const a = X(this.view[0]);
    const b = X(this.view[1]);
    ctx.fillStyle = css('--ov-window');
    ctx.fillRect(a, 0, Math.max(2, b - a), OV_H);
    ctx.strokeStyle = css('--accent');
    ctx.lineWidth = 1;
    ctx.strokeRect(a + 0.5, 0.5, Math.max(2, b - a) - 1, OV_H - 1);
    // issue ticks on the overview too
    for (const iss of d.issues ?? []) {
      if (!Number.isFinite(iss.t) || iss.severity === 'info') continue;
      ctx.fillStyle = css(iss.severity === 'error' ? '--sev-error' : '--sev-warn');
      ctx.fillRect(X(iss.t) - 1, 0, 2, 6);
    }
  }

  bindPointer() {
    const cv = this.canvas;
    let drag = null;
    const pos = (e) => {
      const r = cv.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    cv.addEventListener('wheel', (e) => {
      if (!this.data?.sim?.duration) return;
      e.preventDefault();
      const g = this.geom();
      const { x } = pos(e);
      const tc = this.xToT(Math.min(Math.max(x, g.x0), g.x1), g);
      const k = Math.exp(e.deltaY * 0.0015);
      const [a, b] = this.view;
      const dur = this.data.sim.duration;
      let na = tc - (tc - a) * k;
      let nb = tc + (b - tc) * k;
      if (nb - na > dur) { na = 0; nb = dur; }
      if (nb - na < 2) return;
      if (na < 0) { nb -= na; na = 0; }
      if (nb > dur) { na -= nb - dur; nb = dur; }
      this.view = [Math.max(0, na), nb];
      this.fitted = this.view[0] <= 0 && this.view[1] >= dur;
      this.draw();
    }, { passive: false });

    cv.addEventListener('pointerdown', (e) => {
      if (!this.data?.sim?.duration) return;
      cv.setPointerCapture(e.pointerId);
      drag = { x: pos(e).x, y: pos(e).y, view: [...this.view], moved: false };
    });
    cv.addEventListener('pointermove', (e) => {
      const p = pos(e);
      const g = this.geom();
      if (drag) {
        const dx = p.x - drag.x;
        if (Math.abs(dx) > 3) drag.moved = true;
        if (drag.moved) {
          const span = drag.view[1] - drag.view[0];
          const dt = (-dx / (g.x1 - g.x0)) * span;
          const dur = this.data.sim.duration;
          const a = Math.min(Math.max(0, drag.view[0] + dt), dur - span);
          this.view = [a, a + span];
          this.fitted = false;
        }
      }
      this.hoverX = p.x >= g.x0 && p.x <= g.x1 ? p.x : null;
      this.draw();
      this.showTip(p, g);
    });
    cv.addEventListener('pointerup', (e) => {
      const p = pos(e);
      if (drag && !drag.moved) this.click(p);
      drag = null;
    });
    cv.addEventListener('pointerleave', () => {
      this.hoverX = null;
      this.tip.hidden = true;
      this.draw();
    });
    cv.addEventListener('dblclick', () => this.fit());

    // overview: click/drag moves the window
    let ovDrag = false;
    const ovMove = (e) => {
      if (!this.data?.sim?.duration) return;
      const g = this.geom();
      const r = this.ov.getBoundingClientRect();
      const dur = this.data.sim.duration;
      const tc = ((e.clientX - r.left - g.x0) / (g.x1 - g.x0)) * dur;
      const span = this.view[1] - this.view[0];
      const a = Math.min(Math.max(0, tc - span / 2), dur - span);
      this.view = [a, a + span];
      this.draw();
    };
    this.ov.addEventListener('pointerdown', (e) => { ovDrag = true; this.ov.setPointerCapture(e.pointerId); ovMove(e); });
    this.ov.addEventListener('pointermove', (e) => { if (ovDrag) ovMove(e); });
    this.ov.addEventListener('pointerup', () => { ovDrag = false; });
  }

  click(p) {
    const g = this.geom();
    const mk = this.markers.find((m) => Math.abs(m.x - p.x) < 7 && p.y < g.y0 + 2);
    if (mk) { this.onIssue?.(mk.issue); return; }
    if (p.x < g.x0 || p.x > g.x1) return;
    const ex = execAt(this.data.sim, this.xToT(p.x, g));
    if (ex) this.onPick?.(ex.stepIndex, ex);
  }

  showTip(p, g) {
    const d = this.data;
    if (!d?.sim?.duration || p.x < g.x0 || p.x > g.x1) { this.tip.hidden = true; return; }
    const mk = this.markers.find((m) => Math.abs(m.x - p.x) < 7 && p.y < g.y0 + 2);
    let html;
    if (mk) {
      html = `<div class="tip-issue sev-${mk.issue.severity}">${escapeHtml(mk.issue.message)}</div>`;
    } else {
      const t = this.xToT(p.x, g);
      const k = sampleAt(d.sim, t);
      const ex = execAt(d.sim, t);
      const step = ex ? d.steps[ex.stepIndex] : null;
      const c = d.sim.c[k];
      const runs = ex ? d.sim.passes[ex.stepIndex] : 0;
      html = `
        <div class="tip-t">${fmtDuration(t, { precise: true })} <span>(${(t / 3600).toFixed(3)} h)</span></div>
        <div><b class="c-v">${d.sim.v[k].toFixed(3)} V</b> · <b class="c-c">${c >= 0 ? '+' : '−'}${fmtRate(Math.abs(c))}</b> (${fmtAmps(c * d.cell.capacityAh)})</div>
        <div>SOC ${(d.sim.soc[k] * 100).toFixed(1)} %</div>
        ${step ? `<div class="tip-step">Step ${ex.stepIndex + 1} · ${escapeHtml(STEP_TYPES[step.type]?.label ?? step.type)}${runs > 1 ? ` · run ${ex.pass}/${runs}` : ''}</div>
        <div class="tip-sub">${fmtDuration(ex.t1 - ex.t0, { precise: true })}, ended by ${escapeHtml(reasonText(ex.reason))}</div>` : ''}`;
    }
    this.tip.innerHTML = html;
    this.tip.hidden = false;
    const tw = this.tip.offsetWidth;
    const left = p.x + 14 + tw > g.W ? p.x - tw - 14 : p.x + 14;
    this.tip.style.left = `${left}px`;
    this.tip.style.top = `${Math.max(4, p.y - 10)}px`;
  }
}
