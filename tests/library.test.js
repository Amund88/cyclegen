// @vitest-environment jsdom
// The protocol library end to end: the app's Library menu and Save button against the
// real dev-server handler (tools/protocol-library.mjs) on a folder in tests/.out.
import {
  describe, it, expect, beforeAll,
} from 'vitest';
import fs from 'fs';
import path from 'path';
import { EventEmitter } from 'events';
import { protocolLibrary, hashOf } from '../tools/protocol-library.mjs';

const tick = (ms = 150) => new Promise((r) => { setTimeout(r, ms); });
const dir = path.resolve('tests/.out/library');
let handler;
let app;

const spec = (name, extra = {}) => ({
  name,
  cell: { chemistry: 'LFP', capacityAh: 5 },
  start: { soc: '100%' },
  steps: [
    { type: 'CC_DChg', label: 'Check', rate: 'C/3', volt: 2.5 },
    { type: 'Rest', time: '30m' },
    { type: 'CCCV_Chg', rate: 'C/2', volt: 3.65, stopRate: 'C/20' },
    { type: 'Cycle', target: 'Check', count: 3 },
  ],
  ...extra,
});
const write = (file, s) => fs.writeFileSync(path.join(dir, file), `${JSON.stringify(s, null, 2)}\n`);
const read = (file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));

// fetch -> the plugin's middleware, with just enough of Node's req/res.
function fakeFetch(url, opts = {}) {
  return new Promise((resolve) => {
    const req = new EventEmitter();
    req.url = url.replace(/^\/api\/protocols/, '') || '/';
    req.method = opts.method ?? 'GET';
    req.headers = Object.fromEntries(Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    req.setEncoding = () => {};
    let status = 0;
    let headers = {};
    const res = {
      writeHead(s, h) { status = s; headers = h; },
      end(body) { resolve(new Response(body, { status, headers })); },
    };
    handler(req, res);
    setTimeout(() => { if (opts.body != null) req.emit('data', opts.body); req.emit('end'); });
  });
}

beforeAll(async () => {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  write('LFP_check.json', spec('LFP_check', { notes: 'from the agent' }));
  const server = {
    config: { root: process.cwd() },
    middlewares: { use: (route, fn) => { handler = fn; } },
    watcher: { add() {}, on() {} },
    ws: { send() {} },
  };
  protocolLibrary({ dir }).configureServer(server);
  globalThis.fetch = fakeFetch;

  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  Element.prototype.scrollIntoView ??= function scrollIntoView() {};
  globalThis.answers = [];
  HTMLDialogElement.prototype.showModal = function showModal() {
    const k = globalThis.answers.shift();
    setTimeout(() => {
      if (k == null) this.dispatchEvent(new Event('close'));
      else this.querySelector(`[data-k="${k}"]`).click();
    });
  };
  HTMLDialogElement.prototype.close = function close() { this.dispatchEvent(new Event('close')); };
  localStorage.clear();
  document.body.innerHTML = '<div id="app"></div><div id="toast" hidden></div>';
  await import('../src/main.js');
  app = { state: await import('../src/app/state.js'), lib: await import('../src/app/library.js') };
  await tick();
});

const pick = (file) => {
  const sel = document.querySelector('#library');
  sel.value = file;
  sel.dispatchEvent(new Event('change'));
};
const save = () => document.querySelector('#btn-save-lib').click();

describe('protocol library', () => {
  it('lists protocols/ in the Build menu', () => {
    const sel = document.querySelector('#library');
    expect(sel.hidden).toBe(false);
    expect(sel.innerHTML).toContain('LFP_check · LFP 5 Ah');
  });

  it('opens a spec into Build with its cell, as one undo step', async () => {
    const { B, state } = app.state;
    const before = B.protocol.name;
    pick('LFP_check.json');
    await tick();
    expect(B.protocol.name).toBe('LFP_check');
    expect(B.protocol.steps).toHaveLength(4);
    expect(state.cell.capacityAh).toBe(5);
    expect(state.cell.chemistry).toBe('LFP');
    expect(B.protocol.library.file).toBe('LFP_check.json');
    expect(document.querySelector('#library').innerHTML).toContain('Library: LFP_check.json');
    expect(B.undo.length).toBeGreaterThan(0);
    void before;
  });

  it('saves edits back to the same file, keeping notes, and reads back the same protocol', async () => {
    const { B } = app.state;
    B.protocol.steps[1].time = 3600;
    save();
    await tick();
    const s = read('LFP_check.json');
    expect(s.notes).toBe('from the agent');
    expect(s.steps[1].time).toBe(3600);
    expect(s.steps[3].target).toBe('step1');
    expect(B.protocol.library.hash).toBe(hashOf(fs.readFileSync(path.join(dir, 'LFP_check.json'), 'utf8')));
  });

  it('does not overwrite a file the agent changed meanwhile unless told to', async () => {
    const { B } = app.state;
    write('LFP_check.json', spec('LFP_check', { notes: 'agent v2' }));
    B.protocol.steps[1].time = 7200;
    globalThis.answers.push(2); // Cancel
    save();
    await tick(300);
    expect(read('LFP_check.json').notes).toBe('agent v2');
    globalThis.answers.push(1); // Open the version on disk
    save();
    await tick(300);
    expect(B.protocol.notes).toBe('agent v2');
    expect(B.protocol.steps[1].time).toBe(1800);
    B.protocol.steps[1].time = 900;
    save(); // now based on the disk version: saves without asking
    await tick(300);
    expect(read('LFP_check.json').steps[1].time).toBe(900);
    expect(read('LFP_check.json').notes).toBe('agent v2');
  });

  it('a new draft is saved under its name, without clobbering an existing file', async () => {
    const { B } = app.state;
    const { replaceProtocol } = await import('../src/app/edits.js');
    const { EXAMPLES } = await import('../src/core/examples.js');
    replaceProtocol({ ...EXAMPLES.cycleLife.build(app.state.state.cell), name: 'LFP_check' });
    expect(B.protocol.library).toBeUndefined();
    globalThis.answers.push(1); // Save under a new name
    save();
    await tick(300);
    expect(fs.existsSync(path.join(dir, 'LFP_check-2.json'))).toBe(true);
    expect(read('LFP_check.json').notes).toBe('agent v2'); // untouched
    expect(B.protocol.library.file).toBe('LFP_check-2.json');
  });

  it('Save as… makes a new protocol from an earlier one and leaves the original alone', async () => {
    const { B } = app.state;
    pick('LFP_check.json');
    await tick();
    const original = fs.readFileSync(path.join(dir, 'LFP_check.json'), 'utf8');
    B.protocol.steps[1].time = 600; // the change that makes the new version
    globalThis.answers.push('ok'); // accept the suggested name
    document.querySelector('#btn-saveas-lib').click();
    await tick(300);
    expect(fs.readFileSync(path.join(dir, 'LFP_check.json'), 'utf8')).toBe(original);
    const v2 = read('LFP_check v2.json');
    expect(v2.name).toBe('LFP_check v2');
    expect(v2.basedOn).toBe('LFP_check.json');
    expect(v2.steps[1].time).toBe(600);
    expect(v2.notes).toBe('agent v2'); // carried over from the original
    expect(B.protocol.library.file).toBe('LFP_check v2.json');
    expect(document.querySelector('#library').innerHTML).toContain('from LFP_check');
    // Save now writes the new file, not the original
    B.protocol.steps[1].time = 300;
    save();
    await tick(300);
    expect(read('LFP_check v2.json').steps[1].time).toBe(300);
    expect(fs.readFileSync(path.join(dir, 'LFP_check.json'), 'utf8')).toBe(original);
    // undo takes back the rename and the link (the file itself stays)
    app.state.B.undo.length && (await import('../src/app/edits.js')).actions.undo();
    await tick();
    expect(B.protocol.library.file).toBe('LFP_check.json');
  });

  it('suggests the next free version name', () => {
    const { nextName } = app.lib;
    expect(nextName('Formation', [])).toBe('Formation v2');
    expect(nextName('Formation v2', [])).toBe('Formation v3');
    expect(nextName('Formation', ['Formation v2.json', 'Formation v3.json'])).toBe('Formation v4');
  });
});

