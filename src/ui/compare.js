// The measured-data comparison as HTML (Inspect) and as plain text (command line).

import { fmtAmps, fmtDuration, escapeHtml as esc } from '../core/format.js';
import { fmtAh } from '../core/compare.js';
import { glyph } from './table.js';

const dur = (t) => (t == null ? '—' : fmtDuration(t));
const endedText = (r) => Object.entries(r.ended).map(([k, n]) => (r.runs > 1 ? `${k} ×${n}` : k)).join(', ') || '—';
const cells = (r) => ({
  runs: `${r.runs} of ${r.planned ?? 'many'}`,
  set: r.setCurrent > 0 ? fmtAmps(r.setCurrent) : '—',
  got: r.current == null ? '—' : fmtAmps(r.current),
  cap: r.capFirst == null ? '—' : fmtAh(r.capFirst),
  last: r.capLast == null ? '—' : fmtAh(r.capLast),
});
const SAME_PLAN = 'The steps in the tester\'s file match the plan (recording and remarks not compared).';

// No differences is worth saying.
const withVerdict = (d) => (d.some((x) => x.severity === 'error') ? d : [{ severity: 'info', message: SAME_PLAN }, ...d]);

export function compareHtml(c, planDiff, planName = '') {
  const notes = (list) => list.map((x) => `<div class="gnote note-${x.severity}">${glyph(x.severity)}<span>${esc(x.message)}</span></div>`).join('');
  const sim = c.rows.some((r) => r.simulated != null);
  return `<div class="phead"><b>Measured data</b><span>${esc(c.summary)}</span><span class="grow"></span><button class="link" id="btn-plan" title="Is the step file in this data the protocol now open in Build?">Compare with the Build protocol</button></div>
  ${planDiff ? `<div class="gnotes"><div class="muted">Plan: ${esc(planName)} (in Build)</div>${notes(withVerdict(planDiff))}</div>` : ''}
  <div class="gnotes">${notes(c.findings)}</div>
  <div class="scroll"><table><thead><tr><th>#</th><th class="l">Step</th><th>Runs</th><th>Set current</th><th>Measured</th><th>First run</th>${sim ? '<th title="From the simple cell model with the cell row above">Simulated</th>' : ''}<th>Capacity, first</th><th>last</th><th class="l">Ended by</th></tr></thead><tbody>
  ${c.rows.map((r) => { const x = cells(r); return `<tr><td>${r.step}</td><td class="l">${esc(r.type)}</td><td>${x.runs}</td><td>${x.set}</td><td>${x.got}</td><td>${dur(r.duration)}</td>${sim ? `<td>${dur(r.simulated)}</td>` : ''}<td>${x.cap}</td><td>${x.last}</td><td class="l">${esc(endedText(r))}</td></tr>`; }).join('')}
  </tbody></table></div>`;
}

export function compareText(c, planDiff) {
  const L = [`Measured data: ${c.summary}`];
  if (planDiff) L.push(...withVerdict(planDiff).map((x) => `  [${x.severity}] ${x.message}`));
  for (const x of c.findings) L.push(`  [${x.severity}] ${x.message}`);
  L.push('Steps:');
  for (const r of c.rows) {
    const x = cells(r);
    L.push(`  ${String(r.step).padStart(2)}. ${r.type}: ran ${x.runs}${r.runs ? `, first ${dur(r.duration)}${r.simulated != null ? ` (simulated ${dur(r.simulated)})` : ''}${r.current != null ? `, ${x.got}${r.setCurrent > 0 ? ` (set ${x.set})` : ''}, ${x.cap}${r.capLast != null ? ` → ${x.last}` : ''}` : ''}, ended by ${endedText(r)}` : ''}`);
  }
  return L.join('\n');
}
