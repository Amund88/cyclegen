// Page skeleton and small DOM helpers.

import { CHEMISTRIES } from '../core/cell.js';
import { EXAMPLES } from '../core/examples.js';
import { escapeHtml as esc } from '../core/format.js';

export const $ = (sel) => document.querySelector(sel);

// The two charts per view ({ run, detail }), created in main.js.
export const charts = {};

// `action`: { label, run } adds a button (Undo after a delete).
export function toast(msg, kind = '', action = null) {
  const t = $('#toast');
  t.textContent = msg;
  if (action) {
    const b = document.createElement('button');
    b.className = 'link';
    b.textContent = action.label;
    b.addEventListener('click', action.run);
    t.append(' ', b);
  }
  t.className = `toast ${kind}`;
  t.hidden = false;
  clearTimeout(toast.timer);
  // long messages (file warnings) stay long enough to read; a click closes any of them
  t.onclick = () => { t.hidden = true; };
  toast.timer = setTimeout(() => { t.hidden = true; }, Math.min(45000, 4200 + 60 * Math.max(0, String(msg).length - 70)));
}

// A small modal with labelled choices (window.confirm only offers OK/Cancel).
// Resolves to the chosen index, or null when dismissed with Esc.
export function choose(message, options) {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'choose';
    d.innerHTML = `<p>${esc(message)}</p><div class="choose-actions">${options.map((o, k) => `<button class="btn${k === 0 ? ' primary' : ''}" data-k="${k}">${esc(o)}</button>`).join('')}</div>`;
    let result = null;
    // The dialog often opens from an Enter in a field (the capacity box): that same key
    // press must not land on the first button (showModal focuses it) and answer the
    // question unread, so the dialog itself takes focus; Tab reaches the buttons.
    d.tabIndex = -1;
    d.addEventListener('click', (e) => {
      const b = e.target.closest('[data-k]');
      if (!b) return;
      result = Number(b.dataset.k);
      d.close();
    });
    d.addEventListener('close', () => { d.remove(); resolve(result); });
    document.body.append(d);
    if (typeof d.showModal === 'function') { d.showModal(); d.focus(); } else { d.remove(); resolve(null); } // no <dialog> support: treat as cancelled
  });
}

// A small modal asking for one line of text (a name). Resolves to the trimmed text,
// or null when cancelled or left empty.
export function ask(message, value = '', okLabel = 'OK') {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'choose';
    d.innerHTML = `<p>${esc(message)}</p><input class="box ask-input" value="${esc(value)}" spellcheck="false">
      <div class="choose-actions"><button class="btn primary" data-k="ok">${esc(okLabel)}</button><button class="btn" data-k="cancel">Cancel</button></div>`;
    const input = d.querySelector('input');
    let result = null;
    const done = (ok) => { result = ok ? input.value.trim() || null : null; d.close(); };
    d.addEventListener('click', (e) => {
      const b = e.target.closest('[data-k]');
      if (b) done(b.dataset.k === 'ok');
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); done(true); } });
    d.addEventListener('close', () => { d.remove(); resolve(result); });
    document.body.append(d);
    if (typeof d.showModal === 'function') { d.showModal(); input.focus(); input.select(); } else { d.remove(); resolve(null); }
  });
}

// Re-render without losing the user's place: focus, caret and any half-typed value.
// On a phone a redraw also keeps what was pressed under the finger: cards open, close and move,
// and a second tap must not land on something else.
export const PHONE = '(max-width: 700px), (max-height: 500px) and (pointer: coarse)'; // as in style.css
const isPhone = () => !!globalThis.matchMedia?.(PHONE).matches;
export function preserveEdit(fn) {
  const at = () => {
    const n = document.getElementById(pressedId ?? '') ?? (document.activeElement?.closest('#view-build') ? document.activeElement : null);
    const r = n?.getBoundingClientRect();
    return r?.height && r.bottom > 0 && r.top < window.innerHeight ? { id: n.id, top: r.top } : null;
  };
  const before = isPhone() ? at() : null;
  redraw(fn);
  const n = before?.id && document.getElementById(before.id);
  if (n) window.scrollBy(0, n.getBoundingClientRect().top - before.top);
}
function redraw(fn) {
  const a = document.activeElement;
  const id = a?.id;
  const st = a?.tagName === 'INPUT'
    ? { value: a.value, s: a.selectionStart, e: a.selectionEnd, dirty: a.value !== (a.dataset.orig ?? a.value) }
    : null;
  fn();
  if (!id) return;
  const n = document.getElementById(id);
  if (!n || n === a) return; // still the same element: nothing was lost
  n.focus({ preventScroll: true });
  if (st && n.tagName === 'INPUT') {
    if (st.dirty) n.value = st.value;
    try { n.setSelectionRange(st.s, st.e); } catch { /* number inputs */ }
  }
}

// A press on a button becomes a click only if the button is still there on release. Leaving a field
// by pressing a button commits the field and redraws the table, so redraws wait for the release:
// `released()` resolves right after the click (at most 0.6 s after the press, because a native menu
// can swallow the release).
let press = null;
let pressedId = null; // the control (or the step) last pressed
const endPress = () => { const p = press; press = null; if (p) { clearTimeout(p.timer); p.resolve(); } };
export const released = () => press?.promise ?? Promise.resolve();
export function wirePress() {
  document.addEventListener('pointerdown', (e) => {
    pressedId = e.target.closest?.('#view-build [id]')?.id ?? null;
    endPress();
    const p = {};
    p.promise = new Promise((r) => { p.resolve = r; });
    p.timer = setTimeout(() => { if (press === p) endPress(); }, 600);
    press = p;
  }, true);
  document.addEventListener('pointerup', () => { const p = press; setTimeout(() => { if (press === p) endPress(); }, 30); }, true);
  document.addEventListener('pointercancel', endPress, true);
}

// Set innerHTML only when it changed (keeps focus and saves layout work).
export function setHtml(el, html) {
  if (el.dataset.html === html) return;
  el.dataset.html = html;
  el.innerHTML = html;
}

const viewHtml = (v) => `
  <div class="status" id="status-${v}"></div>
  <div class="selbar" id="selbar-${v}" hidden></div>
  <div class="gnotes" id="gnotes-${v}" hidden></div>
  <div class="tablewrap" id="table-${v}"></div>
  <div class="charts">
    <section class="panel">
      <div class="phead"><b>Run</b><span class="viewmode"><button data-mode="full" data-view="${v}">Full</button><button data-mode="compressed" data-view="${v}" title="Loops show their first 2 runs and long steps are shortened; cuts are marked // on the time axis">Compressed</button></span><span class="muted" id="runinfo-${v}"></span><span class="grow"></span>
        <span class="faint small">scroll to zoom · drag to pan</span><button class="link" data-fit="${v}">Fit</button></div>
      <div id="run-${v}"></div>
    </section>
    <section class="panel">
      <div class="phead" id="stephead-${v}"></div>
      <div id="detail-${v}"></div>
      <div class="pcap" id="stepcap-${v}"></div>
    </section>
  </div>`;

export function buildLayout(root) {
  const chemOptions = Object.entries(CHEMISTRIES).map(([k, c]) => `<option value="${k}">${esc(c.label)}</option>`).join('');
  root.innerHTML = `
  <header class="top">
    <span class="brand">CycleGen</span>
    <nav class="tabs">
      <button data-tab="build">Build</button>
      <button data-tab="inspect">Inspect</button>
    </nav>
    <div class="actions" id="actions-build">
      <select id="example" aria-label="Load example"><option value="">New / example…</option><option value="empty">New empty protocol</option>
        ${Object.entries(EXAMPLES).filter(([k]) => k !== 'buggy').map(([k, e]) => `<option value="${k}">${esc(e.label)}</option>`).join('')}</select>
      <select id="library" aria-label="Protocol library (protocols/ folder)" hidden></select>
      <button class="btn" id="btn-save-lib" hidden>Save to library</button>
      <button class="btn" id="btn-saveas-lib" hidden title="Save under a new name; the protocol it came from stays as it is">Save as…</button>
      <button class="btn" id="btn-import">Import</button>
      <select id="export-mode" aria-label="Export with pauses" hidden><option value="single">One file</option><option value="split">Split at pauses</option></select>
      <select id="export-format" aria-label="File format"><option value="bts7">BTS 7 file</option><option value="bts8">BTS 8 file (trial)</option></select>
      <button class="btn primary" id="btn-export">Export XML</button>
    </div>
    <div class="actions" id="actions-inspect" hidden>
      <button class="btn" id="btn-sample">Buggy example</button>
      <button class="btn" id="btn-open">Open file</button>
      <button class="btn primary" id="btn-to-build" disabled>Edit in Build</button>
    </div>
  </header>
  <div class="cellrow">
    <label class="fld"><span>Chemistry</span><select id="c-chemistry">${chemOptions}</select></label>
    <label class="fld"><span>Capacity</span><input class="box" id="c-capacityAh" data-cell="capacityAh"><i>Ah</i></label>
    <span class="fld"><span>Window</span><input class="box" id="c-vMin" data-cell="vMin" aria-label="Min voltage"><i>–</i><input class="box" id="c-vMax" data-cell="vMax" aria-label="Max voltage"><i>V</i></span>
    <span class="fld"><span>Safety</span><input class="box" id="s-vLower" data-safety="vLower" placeholder="off" aria-label="Safety lower"><i>/</i><input class="box" id="s-vUpper" data-safety="vUpper" placeholder="off" aria-label="Safety upper"><i>V</i><input class="box" id="s-cUpper" data-safety="cUpper" placeholder="off" aria-label="Safety max current" title="A C-rate, or a current such as 10A"><i>C</i><span class="faint small" id="safety-note"></span></span>
    <span class="fld"><span>Start</span><input class="box" id="c-start" aria-label="Start SOC"><i>% SOC</i>
      <label class="check"><input type="checkbox" id="c-startEmpty"> 0 V (fresh cell)</label><span class="faint small" id="start-note"></span></span>
    <button class="link" id="btn-model">More ▾</button>
  </div>
  <div class="cellrow more" id="morerow" hidden>
    <label class="fld"><span>Max charge</span><input class="box" id="c-maxChargeC" data-cell="maxChargeC"><i>C</i></label>
    <label class="fld"><span>Max discharge</span><input class="box" id="c-maxDischargeC" data-cell="maxDischargeC"><i>C</i></label>
    <label class="fld"><span>R₀</span><input class="box" id="c-r0" data-cell="r0" data-scale="1000"><i>mV/C</i></label>
    <label class="fld"><span>R₁</span><input class="box" id="c-r1" data-cell="r1" data-scale="1000"><i>mV/C</i></label>
    <label class="fld"><span>τ</span><input class="box" id="c-tau" data-cell="tau"><i>s</i></label>
    <span class="fld" id="record-fields"><span>Record every</span><input class="box" id="r-time" data-record="time" placeholder="off"><i>s or</i><input class="box" id="r-volt" data-record="volt" placeholder="off"><i>V</i></span>
  </div>
  <main>
    <section id="view-build"><div class="formpanel" id="formpanel" hidden></div><div class="formpanel" id="pulsepanel" hidden></div>${viewHtml('build')}</section>
    <section id="view-inspect" hidden>
      <div class="drop" id="drop">
        <div><b>Drop a Neware step file (.xml) or test data (.ndax) here</b> or <button class="link" id="btn-open2">open one</button>.</div>
        <div class="faint">Read in the browser; nothing is uploaded. Currents are converted to C with the capacity above.</div>
        <div class="bad" id="drop-error"></div>
      </div>
      <div id="inspect-body" hidden><section class="cmp" id="compare" hidden></section>${viewHtml('inspect')}</div>
    </section>
  </main>
  <input type="file" id="file" accept=".xml,.ndax,.json,application/json,text/xml,application/xml,application/zip,application/octet-stream" hidden>
  <div class="toast" id="toast" hidden></div>`;
}
