// The protocol library (protocols/*.json in the repo), shared with the AI agent: open a
// spec into Build, save Build back as a spec. Served by the dev server
// (tools/protocol-library.mjs); in a built, static app there is no library.
//
// Build's protocol remembers which file it came from and the hash it had then
// (protocol.library = { file, hash }), so a save never silently overwrites a file the
// agent changed in the meantime, and a change on disk is offered as a reload.

import { specToProtocol, protocolToSpec, SpecError } from '../agent/spec.js';
import { toAscii, escapeHtml as esc } from '../core/format.js';
import { state, B } from './state.js';
import { $, toast, choose, ask } from './dom.js';
import { replaceProtocol, commit } from './edits.js';

export const libraryAvailable = !!import.meta.env?.DEV;
let entries = [];

const api = (file = '') => `/api/protocols/${encodeURIComponent(file)}`;
const slug = (name) => `${toAscii(name || 'protocol').trim().replace(/[^\w.() -]+/g, '_').replace(/^[^\w]+/, '') || 'protocol'}.json`;

export async function refreshLibrary() {
  if (!libraryAvailable) return;
  try {
    const res = await fetch(api());
    entries = res.ok ? await res.json() : [];
  } catch { entries = []; }
  renderLibrary();
}

export function renderLibrary() {
  const sel = $('#library');
  const btn = $('#btn-save-lib');
  if (!sel || !btn) return;
  sel.hidden = !libraryAvailable;
  btn.hidden = !libraryAvailable;
  if (!libraryAvailable) return;
  const cur = B.protocol.library?.file;
  const as = $('#btn-saveas-lib');
  if (as) as.hidden = !libraryAvailable;
  sel.innerHTML = `<option value="">${cur ? `Library: ${esc(cur)}` : 'Library…'}</option>${
    entries.length
      ? entries.map((e) => `<option value="${esc(e.file)}">${esc(e.name)}${e.cell ? ` · ${esc(e.cell)}` : ''}${e.basedOn ? ` · from ${esc(e.basedOn.replace(/\.json$/, ''))}` : ''}${e.error ? ' (unreadable)' : ''}</option>`).join('')
      : '<option value="" disabled>No protocols in protocols/ yet</option>'}`;
  btn.title = cur ? `Save to protocols/${cur}` : 'Save to protocols/ as a spec the AI agent can read too';
}

async function fetchSpec(file) {
  const res = await fetch(api(file));
  if (!res.ok) throw new Error(`protocols/${file}: ${await res.text()}`);
  const text = await res.text();
  return { text, hash: res.headers.get('ETag') };
}

export async function openFromLibrary(file) {
  try {
    const { text, hash } = await fetchSpec(file);
    let spec;
    try { spec = JSON.parse(text); } catch { throw new Error(`protocols/${file} is not valid JSON.`); }
    const { protocol, cell, notes } = specToProtocol(spec);
    protocol.exportFormat ??= 'bts7'; // a saved protocol does not take over the draft's file format
    protocol.library = { file, hash };
    replaceProtocol(protocol, { cell: { ...state.cell, ...cell } });
    renderLibrary();
    toast(`Opened protocols/${file} (${cell.chemistry} ${cell.capacityAh} Ah). Undo goes back to the previous draft.${notes.length ? ` ${notes.join(' ')}` : ''}`);
  } catch (err) {
    toast(err instanceof SpecError ? `protocols/${file}: ${err.problems.join(' ')}` : err.message, 'error');
  }
}

async function put(file, text, ifMatch) {
  const res = await fetch(api(file), {
    method: 'PUT', body: text, headers: { 'Content-Type': 'application/json', ...(ifMatch ? { 'If-Match': ifMatch } : {}) },
  });
  const body = await res.text();
  let json = null;
  try { json = JSON.parse(body); } catch { /* plain text */ }
  return { status: res.status, json, body };
}

export async function saveToLibrary() {
  const p = B.protocol;
  if (!p.steps.length) { toast('Nothing to save yet.', 'error'); return; }
  const text = `${JSON.stringify(protocolToSpec(p, state.cell), null, 2)}\n`;
  try { specToProtocol(JSON.parse(text)); } catch (err) {
    toast(`Can't save: ${err instanceof SpecError ? err.problems.join(' ') : err.message}`, 'error');
    return;
  }
  let file = p.library?.file;
  let ifMatch = p.library?.hash;
  if (!file) {
    file = slug(p.name);
    if (entries.some((e) => e.file === file)) {
      const pick = await choose(`protocols/${file} already exists.`, ['Overwrite it', 'Save under a new name', 'Cancel']);
      if (pick === 2 || pick == null) return;
      if (pick === 1) {
        let k = 2;
        const base = file.replace(/\.json$/, '');
        while (entries.some((e) => e.file === `${base}-${k}.json`)) k += 1;
        file = `${base}-${k}.json`;
      } else ifMatch = '*';
    }
  }
  let r = await put(file, text, ifMatch);
  if (r.status === 409) {
    const pick = await choose(`protocols/${file} was changed on disk since you opened it (by the AI agent or another window).`,
      ['Overwrite with this draft', 'Open the version on disk', 'Cancel']);
    if (pick === 1) { await openFromLibrary(file); return; }
    if (pick !== 0) return;
    r = await put(file, text, '*');
  }
  if (r.status === 200 || r.status === 201) {
    B.protocol.library = { file, hash: r.json?.hash ?? null }; // not an edit: no undo entry
    await refreshLibrary();
    toast(`Saved to protocols/${file}.`);
  } else toast(`Save failed: ${r.json?.error ?? r.body}`, 'error');
}

// A name for the next version of a protocol: "X" -> "X v2", "X v2" -> "X v3", free in the library.
export function nextName(name, taken = entries.map((e) => e.file)) {
  const m = String(name || 'protocol').match(/^(.*?)(?:\s+v(\d+))?$/);
  const base = m[1] || 'protocol';
  let k = m[2] ? Number(m[2]) + 1 : 2;
  while (taken.includes(slug(`${base} v${k}`))) k += 1;
  return `${base} v${k}`;
}

// Save the draft as a new protocol, leaving the one it came from as it is. The new spec
// records where it came from (basedOn), and Build now edits the new file.
export async function saveAsToLibrary() {
  const p = B.protocol;
  if (!p.steps.length) { toast('Nothing to save yet.', 'error'); return; }
  const from = p.library?.file ?? null;
  const name = await ask(from ? `Save as a new protocol based on protocols/${from} (which stays as it is). Name:` : 'Save to the library as:', from ? nextName(p.name) : p.name, 'Save');
  if (!name) return;
  const file = slug(name);
  let ifMatch;
  if (entries.some((e) => e.file === file)) {
    if (file === from) { await saveToLibrary(); return; } // same name: that's a plain save
    const pick = await choose(`protocols/${file} already exists.`, ['Overwrite it', 'Cancel']);
    if (pick !== 0) return;
    ifMatch = '*';
  }
  const draft = { ...p, name, ...(from ? { basedOn: from } : {}) };
  const text = `${JSON.stringify(protocolToSpec(draft, state.cell), null, 2)}\n`;
  const r = await put(file, text, ifMatch);
  if (r.status !== 200 && r.status !== 201) { toast(`Save failed: ${r.json?.error ?? r.body}`, 'error'); return; }
  // one undo step: the name and the file link change together
  commit((cur) => { cur.name = name; if (from) cur.basedOn = from; cur.library = { file, hash: r.json?.hash ?? null }; });
  await refreshLibrary();
  toast(`Saved as protocols/${file}${from ? ` (based on ${from}, which is unchanged)` : ''}.`);
}

// The file the draft came from changed on disk (usually the agent editing it): offer it.
async function onChanged({ file }) {
  await refreshLibrary();
  const lib = B.protocol.library;
  if (!lib || lib.file !== file) return;
  let disk;
  try { disk = await fetchSpec(file); } catch {
    toast(`protocols/${file} was removed or can't be read; the draft here is unchanged. Save writes it again.`);
    B.protocol.library = { file, hash: null };
    return;
  }
  if (disk.hash === lib.hash) return; // our own save
  const pick = await choose(`protocols/${file} was changed on disk (by the AI agent?).`, ['Open the new version', 'Keep this draft']);
  if (pick === 0) await openFromLibrary(file);
}

export function wireLibrary() {
  if (!libraryAvailable) { renderLibrary(); return; }
  $('#library').addEventListener('change', (e) => {
    const file = e.target.value;
    e.target.value = '';
    if (file) openFromLibrary(file);
  });
  $('#btn-save-lib').addEventListener('click', saveToLibrary);
  $('#btn-saveas-lib').addEventListener('click', saveAsToLibrary);
  import.meta.hot?.on('protocols:changed', onChanged);
  refreshLibrary();
}
