/**
 * Protocol Visualization — Dual Y-axis SVG chart
 * Left Y: Voltage (V), Right Y: Current (A), X: Time (s)
 */

const STEP_DEFAULTS = {
  Rest:       { durationKey: 'Time', duration: 60,  volt: null, curr: 0 },
  CC_Chg:     { durationKey: null,   duration: 3600, volt: null, curr: null },
  CC_DChg:    { durationKey: null,   duration: 3600, volt: null, curr: null },
  CV_Chg:     { durationKey: null,   duration: 3600, volt: null, curr: null },
  CV_DChg:    { durationKey: null,   duration: 3600, volt: null, curr: null },
  CCCV_Chg:   { durationKey: null,   duration: 5400, volt: null, curr: null },
  CCCV_DChg:  { durationKey: null,   duration: 5400, volt: null, curr: null },
  Cycle:      { durationKey: null,   duration: 0,    volt: null, curr: 0 },
};

/**
 * Convert an array of step objects into a series of (time, volt, curr) segments.
 * Each segment is { t0, t1, v0, v1, i0, i1 }
 */
function buildProfile(steps) {
  const segments = [];
  let t = 0;
  let lastVolt = 0; // carry forward voltage

  for (const step of steps) {
    const { type, params } = step;
    if (type === 'Cycle') continue;

    const def = STEP_DEFAULTS[type] || { duration: 60 };
    const duration = params.Time ?? def.duration;
    const volt = params.Volt ?? lastVolt;
    const curr = params.Curr ?? (params.Stop_Curr ?? 0);

    if (type === 'CCCV_Chg') {
      const ccDur = duration * 0.6;
      const cvDur = duration * 0.4;
      segments.push({ t0: t, t1: t + ccDur, v0: volt * 0.85, v1: volt, i0: curr, i1: curr, label: 'CC' });
      t += ccDur;
      segments.push({ t0: t, t1: t + cvDur, v0: volt, v1: volt, i0: curr, i1: params.Stop_Curr ?? curr * 0.1, label: 'CV' });
      t += cvDur;
      lastVolt = volt;
      continue;
    }
    if (type === 'CCCV_DChg') {
      const ccDur = duration * 0.6;
      const cvDur = duration * 0.4;
      segments.push({ t0: t, t1: t + ccDur, v0: volt * 1.15, v1: volt, i0: -curr, i1: -curr, label: 'CC' });
      t += ccDur;
      segments.push({ t0: t, t1: t + cvDur, v0: volt, v1: volt, i0: -curr, i1: -(params.Stop_Curr ?? curr * 0.1), label: 'CV' });
      t += cvDur;
      lastVolt = volt;
      continue;
    }

    let i0 = curr, i1 = curr, v0 = volt, v1 = volt;
    if (type === 'CC_DChg') { i0 = -curr; i1 = -curr; }
    if (type === 'CV_DChg') { i0 = -(params.Stop_Curr ?? 0.05); i1 = 0; }
    if (type === 'Rest') {
      v0 = lastVolt; v1 = lastVolt; // hold voltage
      i0 = 0; i1 = 0;
    }

    segments.push({ t0: t, t1: t + duration, v0, v1, i0, i1, label: type });
    t += duration;
    lastVolt = v1;
  }
  return segments;
}

export function renderViz(steps, container) {
  if (!steps || steps.length === 0) {
    container.innerHTML = '<span style="color:var(--text-muted);font-size:0.85rem;">Add steps to see visualization.</span>';
    return;
  }

  const segments = buildProfile(steps.filter(s => s.type !== 'Cycle'));
  if (segments.length === 0) {
    container.innerHTML = '<span style="color:var(--text-muted);font-size:0.85rem;">No visualizable steps.</span>';
    return;
  }

  const totalTime = segments[segments.length - 1].t1;
  const allV = segments.flatMap(s => [s.v0, s.v1]).filter(v => v > 0);
  const allI = segments.flatMap(s => [s.i0, s.i1]);
  const vMin = Math.min(...allV) * 0.9;
  const vMax = Math.max(...allV) * 1.1;
  const iMin = Math.min(...allI, 0) * 1.2;
  const iMax = Math.max(...allI, 0) * 1.2 || 1;

  // SVG dimensions
  const W = container.clientWidth || 900;
  const H = 260;
  const PAD = { top: 20, right: 55, bottom: 40, left: 55 };
  const chartW = W - PAD.left - PAD.right;
  const chartH = H - PAD.top - PAD.bottom;

  const tX  = t => PAD.left + (t / totalTime) * chartW;
  const vY  = v => PAD.top + chartH - ((v - vMin) / (vMax - vMin)) * chartH;
  const iY  = i => PAD.top + chartH - ((i - iMin) / (iMax - iMin)) * chartH;

  // Build paths — continuous lines connecting all segments
  let voltPath = '';
  let currPath = '';
  segments.forEach((seg, idx) => {
    if (idx === 0) {
      voltPath += `M ${tX(seg.t0)} ${vY(seg.v0)} `;
      currPath += `M ${tX(seg.t0)} ${iY(seg.i0)} `;
    } else {
      // Vertical jump for discontinuities
      voltPath += `M ${tX(seg.t0)} ${vY(seg.v0)} `;
      currPath += `M ${tX(seg.t0)} ${iY(seg.i0)} `;
    }
    voltPath += `L ${tX(seg.t1)} ${vY(seg.v1)} `;
    currPath += `L ${tX(seg.t1)} ${iY(seg.i1)} `;
  });

  // X-axis ticks
  const tickCount = 6;
  const xTicks = Array.from({ length: tickCount + 1 }, (_, i) => ({
    t: (i / tickCount) * totalTime,
    label: formatTime((i / tickCount) * totalTime)
  }));

  // Y axis ticks (5 ticks each)
  const vTicks = Array.from({ length: 5 }, (_, i) => {
    const v = vMin + (i / 4) * (vMax - vMin);
    return { v, label: v.toFixed(2) };
  });
  const iTicks = Array.from({ length: 5 }, (_, i) => {
    const curr = iMin + (i / 4) * (iMax - iMin);
    return { i: curr, label: curr.toFixed(2) };
  });

  container.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" style="display:block; overflow:visible;">
      <defs>
        <linearGradient id="voltGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#3b82f6" stop-opacity="0.3"/>
          <stop offset="100%" stop-color="#3b82f6" stop-opacity="0"/>
        </linearGradient>
        <linearGradient id="currGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#10b981" stop-opacity="0.3"/>
          <stop offset="100%" stop-color="#10b981" stop-opacity="0"/>
        </linearGradient>
      </defs>

      <!-- Grid lines -->
      ${vTicks.map(t => `
        <line x1="${PAD.left}" y1="${vY(t.v)}" x2="${PAD.left + chartW}" y2="${vY(t.v)}"
              stroke="rgba(255,255,255,0.04)" stroke-width="1"/>
      `).join('')}

      <!-- Voltage area fill -->
      <path d="${voltPath} L ${tX(totalTime)} ${vY(vMin)} L ${tX(0)} ${vY(vMin)} Z"
            fill="url(#voltGrad)" opacity="0.5"/>

      <!-- Current area fill -->
      <path d="${currPath} L ${tX(totalTime)} ${iY(0)} L ${tX(0)} ${iY(0)} Z"
            fill="url(#currGrad)" opacity="0.4"/>

      <!-- Zero line for current -->
      <line x1="${PAD.left}" y1="${iY(0)}" x2="${PAD.left + chartW}" y2="${iY(0)}"
            stroke="rgba(16,185,129,0.2)" stroke-width="1" stroke-dasharray="4,4"/>

      <!-- Voltage line -->
      <path d="${voltPath}" fill="none" stroke="#3b82f6" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>

      <!-- Current line -->
      <path d="${currPath}" fill="none" stroke="#10b981" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>

      <!-- Step dividers -->
      ${segments.map(seg => `
        <line x1="${tX(seg.t0)}" y1="${PAD.top}" x2="${tX(seg.t0)}" y2="${PAD.top + chartH}"
              stroke="rgba(255,255,255,0.05)" stroke-width="1"/>
      `).join('')}

      <!-- X axis -->
      <line x1="${PAD.left}" y1="${PAD.top + chartH}" x2="${PAD.left + chartW}" y2="${PAD.top + chartH}"
            stroke="rgba(255,255,255,0.1)" stroke-width="1"/>

      <!-- X ticks & labels -->
      ${xTicks.map(tick => `
        <text x="${tX(tick.t)}" y="${PAD.top + chartH + 16}" text-anchor="middle"
              fill="#64748b" font-size="10" font-family="Inter, sans-serif">${tick.label}</text>
      `).join('')}

      <!-- Left Y axis (Voltage) -->
      <line x1="${PAD.left}" y1="${PAD.top}" x2="${PAD.left}" y2="${PAD.top + chartH}"
            stroke="rgba(59,130,246,0.3)" stroke-width="1"/>
      ${vTicks.map(t => `
        <text x="${PAD.left - 6}" y="${vY(t.v) + 4}" text-anchor="end"
              fill="#3b82f6" font-size="10" font-family="Inter, sans-serif" opacity="0.8">${t.label}</text>
      `).join('')}
      <text x="${PAD.left - 40}" y="${PAD.top + chartH / 2}" text-anchor="middle"
            fill="#3b82f6" font-size="11" font-family="Inter, sans-serif"
            transform="rotate(-90, ${PAD.left - 40}, ${PAD.top + chartH / 2})">Voltage (V)</text>

      <!-- Right Y axis (Current) -->
      <line x1="${PAD.left + chartW}" y1="${PAD.top}" x2="${PAD.left + chartW}" y2="${PAD.top + chartH}"
            stroke="rgba(16,185,129,0.3)" stroke-width="1"/>
      ${iTicks.map(t => `
        <text x="${PAD.left + chartW + 6}" y="${iY(t.i) + 4}" text-anchor="start"
              fill="#10b981" font-size="10" font-family="Inter, sans-serif" opacity="0.8">${t.label}</text>
      `).join('')}
      <text x="${PAD.left + chartW + 45}" y="${PAD.top + chartH / 2}" text-anchor="middle"
            fill="#10b981" font-size="11" font-family="Inter, sans-serif"
            transform="rotate(90, ${PAD.left + chartW + 45}, ${PAD.top + chartH / 2})">Current (A)</text>

      <!-- Legend -->
      <circle cx="${PAD.left + chartW - 160}" cy="${PAD.top + 12}" r="4" fill="#3b82f6"/>
      <text x="${PAD.left + chartW - 152}" y="${PAD.top + 16}" fill="#94a3b8" font-size="11" font-family="Inter, sans-serif">Voltage</text>
      <circle cx="${PAD.left + chartW - 90}" cy="${PAD.top + 12}" r="4" fill="#10b981"/>
      <text x="${PAD.left + chartW - 82}" y="${PAD.top + 16}" fill="#94a3b8" font-size="11" font-family="Inter, sans-serif">Current</text>
    </svg>
  `;
}

function formatTime(seconds) {
  if (seconds < 60) return `${Math.round(seconds)}s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  return `${(seconds / 3600).toFixed(1)}h`;
}
