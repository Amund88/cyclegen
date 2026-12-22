// @vitest-environment jsdom
// Smoke test of the app itself (DOM, state, events): boots main.js in jsdom and
// drives the paths that only exist in the UI. No Worker in jsdom, so simulations run inline.
import {
  describe, it, expect, beforeAll, vi,
} from 'vitest';
import { readFileSync } from 'fs';
import { buildFormation } from '../src/core/examples.js';

const tick = (ms = 150) => new Promise((r) => { setTimeout(r, ms); });
let app;

beforeAll(async () => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  Element.prototype.scrollIntoView ??= function scrollIntoView() {};
  // jsdom has <dialog> without showModal: answer each choice with the button queued in `answers`.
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
  sessionStorage.clear();
  document.body.innerHTML = '<div id="app"></div><div id="toast" hidden></div>';
  await import('../src/main.js');
  app = {
    state: await import('../src/app/state.js'),
    sim: await import('../src/app/simulation.js'),
    edits: await import('../src/app/edits.js'),
    render: await import('../src/app/render.js'),
  };
  await tick();
});

// The Formation example with an Aux protection on step 2 and Start_Step = 2 (the 0 V precharge, so nothing trips).
const file = () => readFileSync('examples/Formation_cycling.xml', 'utf8')
  .replace(/(<Step2 [\s\S]*?<Protect>[\s\S]*?<\/Main>\s*)<Aux \/>/, '$1<Aux><Temp><Upper Is_Select="1" Value="600" /></Temp></Aux>')
  .replace('<Start_Step Value="1" />', '<Start_Step Value="2" />');

describe('app', () => {
  it('boots with the formation example and simulates it', () => {
    const { B } = app.state;
    expect(B.protocol.steps.length).toBeGreaterThan(5);
    expect(B.sim).not.toBeNull();
    expect(document.querySelector('#table-build').innerHTML).toContain('<table');
  });

  it('refuses to export a protocol opened from a BTS 8 file', async () => {
    const { B } = app.state;
    const { exportBuild } = await import('../src/app/files.js');
    const before = B.protocol.fileMeta;
    B.protocol.fileMeta = { version: '17', scale: '1' };
    exportBuild();
    expect(document.querySelector('#toast').textContent).toMatch(/BTS 8/);
    if (before) B.protocol.fileMeta = before; else delete B.protocol.fileMeta;
  });

  it('Inspect shows measured data next to the step file, and compares it with Build', async () => {
    const { state } = app.state;
    state.tab = 'inspect';
    const run = (step, code, x) => ({ step, code, points: 5, duration: 60, timed: true, capAh: 0, vStart: 3.2, vEnd: 3.2, vMin: 3.2, vMax: 3.2, iMedian: 0, iAbsMax: 0, iEnd: 0, ...x });
    app.sim.openFileText(file(), 'd.ndax', [run(2, 1), run(9, 4)]);
    await tick();
    const el = document.querySelector('#compare');
    expect(el.hidden).toBe(false);
    expect(el.textContent).toMatch(/The order differs/);
    el.querySelector('#btn-plan').click();
    await tick();
    expect(el.textContent).toMatch(/looks like a different protocol/);
    // the verdict follows edits in Build
    const { B } = app.state;
    const kept = B.protocol;
    B.protocol = JSON.parse(JSON.stringify(app.state.I.protocol));
    B.version += 1;
    app.render.render();
    expect(el.textContent).toMatch(/match the plan/);
    B.protocol.steps[1].rate *= 2;
    B.version += 1;
    app.render.render();
    expect(el.textContent).not.toMatch(/match the plan/);
    B.protocol = kept;
    B.version += 1;
    app.sim.openFileText(file(), 'f.xml');
    await tick();
    expect(el.hidden).toBe(true);
  });

  it('Inspect shows kept Aux settings, the start step and the mid-file End', async () => {
    const { state, I } = app.state;
    state.tab = 'inspect';
    app.sim.openFileText(file(), 'f.xml');
    await tick();
    const table = document.querySelector('#table-inspect').innerHTML;
    expect(table).toContain('+Aux');
    expect(table).toContain('class="tag"');
    expect(document.querySelector('#gnotes-inspect').textContent).toMatch(/auxiliary-channel \(Aux\)/);
    expect(I.sim.stopped).toBe('end-mid');
    const toggle = document.querySelector('#opt-restart-inspect');
    expect(toggle).not.toBeNull();
    toggle.checked = true;
    toggle.dispatchEvent(new Event('change', { bubbles: true }));
    await tick();
    expect(I.sim.stopped).toBe('end');
  });

  it('a capacity change in Inspect leaves the Build draft alone', async () => {
    const { state, I } = app.state;
    state.tab = 'inspect';
    const build = state.cell.capacityAh;
    await app.edits.updateCell({ capacityAh: 5 });
    await tick();
    expect(I.cell.capacityAh).toBe(5);
    expect(state.cell.capacityAh).toBe(build);
    expect(document.querySelector('#c-capacityAh').value).toBe('5');
  });

  it('Edit in Build takes the file and its cell in one undo step', async () => {
    const { state, B, I } = app.state;
    document.querySelector('#btn-to-build').click();
    await tick();
    expect(state.tab).toBe('build');
    expect(state.cell.capacityAh).toBe(5);
    expect(B.protocol.steps.length).toBe(I.protocol.steps.length);
    app.edits.actions.undo();
    await tick();
    expect(state.cell.capacityAh).toBe(3);
    app.edits.actions.redo();
    await tick();
    expect(state.cell.capacityAh).toBe(5);
  });

  it('a Build capacity change asks: keep amps, keep C-rates, or cancel', async () => {
    const { state, B } = app.state;
    state.tab = 'build';
    const step = () => B.protocol.steps.find((s) => s.rate > 0);
    const amps = () => step().rate * state.cell.capacityAh;
    const a0 = amps();
    globalThis.answers.push(2); // Cancel
    await app.edits.updateCell({ capacityAh: 10 });
    expect(state.cell.capacityAh).toBe(5);
    globalThis.answers.push(0); // Keep amps
    await app.edits.updateCell({ capacityAh: 10 });
    expect(state.cell.capacityAh).toBe(10);
    expect(amps()).toBeCloseTo(a0, 9);
    const r = step().rate;
    globalThis.answers.push(1); // Keep C-rates
    await app.edits.updateCell({ capacityAh: 2 });
    expect(step().rate).toBe(r);
    app.edits.actions.undo();
    await tick();
    expect(state.cell.capacityAh).toBe(10);
  });

  it('rejects an ambiguous time in the table', async () => {
    const { B } = app.state;
    const rest = B.protocol.steps.find((s) => s.type === 'Rest');
    const input = document.querySelector(`#f-${rest.id}-time`);
    const before = rest.time;
    input.value = '1:30';
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await tick();
    expect(rest.time).toBe(before);
    expect(document.querySelector('#toast').textContent).toMatch(/ambiguous/);
  });

  it('loading another example closes the formation form', async () => {
    const { state } = app.state;
    state.tab = 'build';
    const sel = document.querySelector('#example');
    sel.value = 'formation';
    sel.dispatchEvent(new Event('change'));
    await tick();
    expect(document.querySelector('#formpanel').hidden).toBe(false);
    sel.value = 'cycleLife';
    sel.dispatchEvent(new Event('change'));
    await tick();
    expect(state.showFormation).toBe(false);
    expect(document.querySelector('#formpanel').hidden).toBe(true);
  });

  it('the choice dialog takes focus itself, so the Enter that opened it cannot answer it', async () => {
    const { choose } = await import('../src/app/dom.js');
    globalThis.answers.push(null);
    const p = choose('q?', ['A', 'B']);
    const d = document.querySelector('dialog.choose');
    expect(d.tabIndex).toBe(-1);
    expect(await p).toBe(null);
  });

  it('SOC below 0 reads as 0 V only for a fresh cell, otherwise as an over-discharge', async () => {
    const { socText } = await import('../src/app/render.js');
    expect(socText(-0.02, true)).toBe('0 V');
    expect(socText(-0.27, false)).toBe('−27 %');
    expect(socText(0.5, false)).toBe('50 %');
  });

  it('Import XML into Build warns when the file does not fit the Build cell', async () => {
    const { importToBuild } = await import('../src/app/files.js');
    app.state.state.tab = 'build';
    importToBuild(readFileSync('examples/bts-check.xml', 'utf8'), 'bts-check.xml');
    await tick();
    const t = document.querySelector('#toast');
    expect(t.className).toMatch(/error/);
    expect(t.textContent).toMatch(/may not be the cell this file was written for/);
  });

  it('builds a pulse test from its panel, keeps the BTS 8 choice, and asks before a trial export', async () => {
    const { B } = app.state;
    const pick = (sel, v) => { const el = document.querySelector(sel); el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); };
    pick('#export-format', 'bts8');
    pick('#example', 'pulse');
    await tick();
    expect(document.querySelector('#pulsepanel').hidden).toBe(false);
    document.querySelector('#pp-points').value = '12';
    document.querySelector('#pp-create').click();
    expect(document.querySelector('#toast').textContent).toMatch(/more than the cell holds/);
    document.querySelector('#pp-points').value = '3';
    document.querySelector('#pp-create').click();
    await tick();
    expect(document.querySelector('#pulsepanel').hidden).toBe(true);
    expect(B.protocol.steps.at(-1).count).toBe(3);
    expect(B.protocol.exportFormat).toBe('bts8');
    expect(document.querySelector('#export-format').value).toBe('bts8');
    const asked = [];
    const before = window.confirm;
    window.confirm = (m) => { asked.push(m); return false; };
    document.querySelector('#btn-export').click();
    window.confirm = before;
    expect(asked.at(-1)).toMatch(/trial/);
  });

  it('edits a constant-power step in watts and refuses to export it', async () => {
    const { B } = app.state;
    app.edits.replaceProtocol({ ...B.protocol, steps: [{ id: 'cp1', type: 'CP_DChg', power: 2, volt: 2.5 }] });
    await tick();
    const input = document.querySelector('#f-cp1-power');
    expect(input.value).toBe(`${+(2 * app.state.state.cell.capacityAh).toPrecision(4)} W`);
    input.value = '6 W';
    app.edits.commitInput(input);
    await tick();
    expect(B.protocol.steps[0].power).toBeCloseTo(6 / app.state.state.cell.capacityAh);
    document.querySelector('#btn-export').click();
    expect(document.querySelector('#toast').textContent).toMatch(/not exported/);
  });

  // ---- second review round ----
  const change = (sel, v) => { const el = document.querySelector(sel); el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); return el; };
  const toastText = () => document.querySelector('#toast').textContent;

  it('refuses "1,000" as a repeat count instead of writing 1', async () => {
    const { B } = app.state;
    change('#example', 'cycleLife');
    await tick();
    const loop = B.protocol.steps.find((s) => s.type === 'Cycle');
    const before = loop.count;
    const input = document.querySelector(`#f-${loop.id}-count`);
    for (const [t, want] of [['1,000', before], ['1.000', before], ['1000', 1000]]) {
      input.value = t;
      app.edits.commitInput(input);
      expect(B.protocol.steps.find((s) => s.type === 'Cycle').count).toBe(want);
    }
  });

  it('formation steps follow the Safety row, except the limit switched off for them', async () => {
    const { B } = app.state;
    app.edits.replaceProtocol(buildFormation(app.state.state.cell));
    await tick();
    change('#s-vUpper', '4.3');
    await tick();
    change('#s-cUpper', '3A');
    await tick();
    const c = 3 / app.state.state.cell.capacityAh;
    expect(B.protocol.safety).toMatchObject({ vUpper: 4.3, cUpper: c });
    expect(B.protocol.steps[0].safety).toEqual({ vUpper: 4.3, vLower: null, cUpper: c });
    change('#s-vLower', '2.3');
    await tick();
    expect(B.protocol.steps[0].safety.vLower).toBeNull();
    document.querySelector(`[data-plansafety="${B.protocol.steps[0].id}"]`).click();
    await tick();
    expect(B.protocol.steps[0].safety).toBeUndefined();
  });

  it('refuses a negative current or upper voltage limit', async () => {
    const { B } = app.state;
    const before = { ...B.protocol.safety };
    for (const sel of ['#s-cUpper', '#s-vUpper']) {
      change(sel, '-3');
      expect(toastText()).toMatch(/above 0|voltage/);
      await tick();
    }
    expect(B.protocol.safety).toEqual(before);
  });

  it('shows times and voltages as they are written', async () => {
    const { B } = app.state;
    app.edits.replaceProtocol({ ...B.protocol, safety: { vUpper: 4.255, vLower: 2.4, cUpper: null }, steps: [{ id: 'r1', type: 'Rest', time: 90060 }, { id: 'r2', type: 'Rest', time: 90.5 }, { id: 'r3', type: 'Rest', time: 0.125 }] });
    await tick();
    expect(['r1', 'r2', 'r3'].map((id) => document.querySelector(`#f-${id}-time`).value)).toEqual(['1d 1h 1m', '1m 30.5s', '0.125s']);
    expect(document.querySelector('#s-vUpper').value).toBe('4.255');
  });

  it('the formation form keeps exact currents, ignores parts that are off, and keeps what is typed', async () => {
    const { state, B } = app.state;
    const cap = state.cell.capacityAh;
    state.cell.capacityAh = 3.5;
    const open = async () => { change('#example', 'formation'); await tick(); };
    await open();
    document.querySelector('#fp-formRate').value = '1.5A';
    document.querySelector('#fp-wettingH').value = '2d';
    document.querySelector('#fp-zeroV').checked = false;
    document.querySelector('#fp-zeroVolt').value = '';
    state.tab = 'inspect'; app.render.render(); state.tab = 'build'; app.render.render();
    expect(document.querySelector('#fp-formRate').value).toBe('1.5A');
    document.querySelector('#fp-create').click();
    await tick();
    const rate = () => B.protocol.steps.find((s) => s.label === 'Formation charge').rate;
    expect(rate()).toBe(1.5 / 3.5);
    expect(B.protocol.steps[0].time).toBe(2 * 86400);
    await open();
    document.querySelector('#fp-create').click();
    await tick();
    expect(rate()).toBe(1.5 / 3.5);
    state.cell.capacityAh = cap;
  });

  it('starts an empty protocol without the old name, remark or start state', async () => {
    const { B } = app.state;
    change('#example', 'empty');
    await tick();
    expect(B.protocol.steps).toEqual([]);
    expect(B.protocol.remark).toBe('');
    expect(B.protocol.start?.empty).toBeFalsy();
    expect(B.protocol.safety.vUpper).toBeGreaterThan(app.state.state.cell.vMax);
  });

  it('Ctrl+Z undoes from an unchanged field, but not while typing in it', async () => {
    const { B } = app.state;
    app.edits.replaceProtocol({ ...B.protocol, steps: [{ id: 'z1', type: 'Rest', time: 60 }] });
    app.edits.actions.updateStep('z1', { time: 120 });
    await tick();
    const input = document.querySelector('#f-z1-time');
    const undo = () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
    input.focus();
    input.value = '3m';
    undo();
    expect(B.protocol.steps[0].time).toBe(120);
    input.value = input.dataset.orig;
    undo();
    expect(B.protocol.steps[0].time).toBe(60);
  });

  it('a reload keeps this tab\'s plan and its undo, whatever another tab saved', async () => {
    const { B, load } = app.state;
    app.edits.actions.updateStep('z1', { time: 300 });
    const mine = JSON.parse(JSON.stringify(B.protocol));
    const other = JSON.parse(localStorage.getItem('cyclegen.v3'));
    other.protocol.steps = [];
    localStorage.setItem('cyclegen.v3', JSON.stringify(other));
    const n = B.undo.length;
    B.undo = []; B.protocol = { ...mine, steps: [] };
    expect(load()).toBe(true);
    expect(B.protocol.steps).toEqual(mine.steps);
    expect(B.undo.length).toBe(n);
    app.edits.actions.undo();
    expect(B.protocol.steps[0].time).toBe(60);
  });

  it('saves the plan to a file that brings back labels, cell and start state', async () => {
    const { B, state } = app.state;
    const { savePlan, importToBuild } = await import('../src/app/files.js');
    app.edits.replaceProtocol(buildFormation(state.cell));
    const want = JSON.parse(JSON.stringify(B.protocol));
    let blob;
    const { createObjectURL, revokeObjectURL } = URL;
    URL.createObjectURL = (b) => { blob = b; return 'blob:x'; }; URL.revokeObjectURL = () => {};
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = () => {};
    savePlan();
    HTMLAnchorElement.prototype.click = click;
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const text = await new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsText(blob); });
    change('#example', 'empty');
    state.cell = { ...state.cell, capacityAh: 9 };
    importToBuild(text, 'Formation.json');
    expect(B.protocol.steps.map((s) => s.label)).toEqual(want.steps.map((s) => s.label));
    expect(B.protocol.start).toMatchObject({ empty: true });
    expect(state.cell.capacityAh).not.toBe(9);
    importToBuild('{}', 'x.json');
    expect(toastText()).toMatch(/x\.json: /);
  });

  it('a step file dropped on Build is imported', async () => {
    const { B } = app.state;
    const e = new Event('drop', { bubbles: true, cancelable: true });
    e.dataTransfer = { types: ['Files'], files: [new File([readFileSync('examples/bts-check.xml')], 'bts-check.xml')] };
    document.body.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(B.protocol.name).toBe('bts-check'), { timeout: 4000 }); // reading takes as long as it takes
    await tick();
  });

  it('edits the safety limits of one step in the table', async () => {
    const { B, state } = app.state;
    state.tab = 'build';
    app.edits.replaceProtocol({ ...B.protocol, exportFormat: 'bts7', safety: { vUpper: 4.25, vLower: 2.4, cUpper: 2 }, steps: [{ id: 'q1', type: 'CC_Chg', rate: 0.5, volt: 4.2 }, { id: 'q2', type: 'CC_DChg', rate: 0.5, volt: 2.5 }] });
    await tick();
    document.querySelector('[data-id="q1"] [data-act="safety"]').click();
    const set = async (key, v) => { const el = document.querySelector(`#f-q1-${key}`); el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); await tick(); };
    await set('vUpper', '4.3');
    expect(B.protocol.steps[0].safety).toEqual({ vUpper: 4.3, vLower: 2.4, cUpper: 2 });
    expect(B.protocol.steps[1].safety).toBeUndefined();
    await set('vLower', '');
    expect(B.protocol.steps[0].safety.vLower).toBeNull();
    await set('cUpper', '-1');
    expect(toastText()).toMatch(/above 0/);
    expect(B.protocol.steps[0].safety.cUpper).toBe(2);
    const { exportFiles } = await import('../src/neware/format.js');
    const xml = exportFiles(B.protocol, state.cell)[0].xml;
    expect([...xml.matchAll(/<Upper Is_Select="1" Value="(\d+)" \/>\s*<Lower/g)].map((m) => m[1]).slice(0, 1)).toEqual(['43000']);
    // back to the protocol's values: the step follows the Safety row again
    await set('vUpper', '4.25');
    await set('vLower', '2.4');
    expect(B.protocol.steps[0].safety).toBeUndefined();
  });

  it('offers to move voltages and safety limits when the chemistry changes', async () => {
    const { B, state } = app.state;
    await app.edits.updateCell({ capacityAh: state.cell.capacityAh });
    state.cell = { ...state.cell, chemistry: 'NMC', vMin: 2.5, vMax: 4.2 };
    app.edits.replaceProtocol(buildFormation(state.cell));
    await tick();
    const before = JSON.stringify(B.protocol);
    const pick = async (k) => { globalThis.answers.push(k); change('#c-chemistry', 'LFP'); await tick(); };
    await pick(2); // Cancel
    expect([state.cell.chemistry, JSON.stringify(B.protocol)]).toEqual(['NMC', before]);
    expect(document.querySelector('#c-chemistry').value).toBe('NMC');
    await pick(1); // only the cell
    expect([state.cell.vMax, JSON.stringify(B.protocol)]).toEqual([3.65, before]);
    app.edits.actions.undo();
    await tick();
    await pick(0);
    expect(B.protocol.safety).toMatchObject({ vUpper: 3.7, vLower: 2.4 });
    expect(Math.max(...B.protocol.steps.map((s) => s.volt ?? 0))).toBe(3.65);
    expect(B.protocol.steps[0].safety).toMatchObject({ vUpper: 3.7, vLower: null });
    app.edits.actions.undo(); // one step back for cell and protocol together
    expect([state.cell.chemistry, JSON.stringify(B.protocol)]).toEqual(['NMC', before]);
  });

  describe('while a question is open', () => {
    const start = async () => {
      const { B, state } = app.state;
      state.cell = { ...state.cell, chemistry: 'NMC', vMin: 2.5, vMax: 4.2 };
      app.edits.replaceProtocol({ ...B.protocol, exportFormat: 'bts7', safety: { vUpper: 4.55, vLower: 2.4, cUpper: null }, steps: [{ id: 'd1', type: 'CC_Chg', rate: 0.5, volt: 4.2 }, { id: 'd2', type: 'CC_Chg', rate: 0.5, volt: 4.0 }] });
      await tick();
    };
    // Opens the chemistry question, does something while it is open, then answers it.
    const during = async (fn, answer) => {
      const show = HTMLDialogElement.prototype.showModal;
      HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
      change('#c-chemistry', 'LFP');
      await tick();
      const d = document.querySelector('dialog');
      const text = d.textContent;
      await fn();
      d.querySelector(`[data-k="${answer}"]`).click();
      HTMLDialogElement.prototype.showModal = show;
      await tick();
      return text;
    };

    it('undo, Delete and a dropped file do nothing', async () => {
      const { B } = app.state;
      await start();
      app.edits.actions.select('d2');
      const before = JSON.stringify(B.protocol);
      const n = B.undo.length;
      const text = await during(async () => {
        document.body.focus();
        document.activeElement?.blur?.();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
        const e = new Event('drop', { bubbles: true, cancelable: true });
        e.dataTransfer = { types: ['Files'], files: [new File([readFileSync('examples/bts-check.xml')], 'bts-check.xml')] };
        document.body.dispatchEvent(e);
        await tick(400);
      }, 2);
      expect([JSON.stringify(B.protocol), B.undo.length]).toEqual([before, n]);
      expect(text).toMatch(/Not changed, check these yourself:\s*Step 2: voltage\s*Protocol: upper safety limit 4\.55 V/);
    });

    it('an answer about a protocol that was replaced meanwhile changes nothing', async () => {
      const { B, state } = app.state;
      await start();
      await during(async () => app.edits.replaceProtocol({ ...B.protocol, steps: [{ id: 'n1', type: 'CC_Chg', rate: 0.1, volt: 4.2 }] }), 0);
      expect(B.protocol.steps.map((s) => [s.id, s.volt])).toEqual([['n1', 4.2]]);
      expect(state.cell.chemistry).toBe('NMC');
      expect(toastText()).toMatch(/changed while the question was open/);
    });

    it('says what was left when nothing follows the window, and keeps amps when both change', async () => {
      const { B, state } = app.state;
      await start();
      app.edits.replaceProtocol({ ...B.protocol, steps: [{ id: 'k1', type: 'CC_Chg', rate: 0.5, volt: 4.1 }] });
      change('#c-chemistry', 'LFP');
      await tick();
      expect(toastText()).toMatch(/Step 1: voltage; Protocol: upper safety limit 4\.55 V/);
      await start();
      const amps = 0.5 * state.cell.capacityAh;
      globalThis.answers.push(0, 0);
      await app.edits.updateCell({ chemistry: 'LFP', vMin: 2.5, vMax: 3.65, capacityAh: state.cell.capacityAh * 2 });
      expect(B.protocol.steps[0].volt).toBe(3.65);
      expect(B.protocol.steps[0].rate * state.cell.capacityAh).toBeCloseTo(amps);
    });
  });

  describe('safety limits stay what they were set to', () => {
    const type = async (sel, v) => { change(sel, v); await tick(); };
    const start = async (extra = {}) => {
      const { B, state } = app.state;
      state.tab = 'build';
      state.cell = { ...state.cell, chemistry: 'NMC', vMin: 2.5, vMax: 4.2, capacityAh: 3 };
      app.edits.replaceProtocol({ ...buildFormation(state.cell), exportFormat: 'bts7', ...extra });
      await tick();
      return B;
    };

    it('undo from a Safety field shows the value that is exported', async () => {
      const B = await start();
      const el = document.querySelector('#s-vUpper');
      el.focus();
      await type('#s-vUpper', '4.3');
      el.blur(); app.render.render(); el.focus();
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
      await tick();
      expect([B.protocol.safety.vUpper, el.value]).toEqual([4.25, '4.25']);
      el.blur();
    });

    it('a limit switched off for a step stays off when the Safety row is cleared and set again', async () => {
      const B = await start();
      await type('#s-vLower', '');
      await type('#s-vLower', '2.4');
      expect(B.protocol.steps.slice(0, 3).map((s) => s.safety?.vLower)).toEqual([null, null, undefined]);
      await type('#s-cUpper', '1');
      expect(B.protocol.steps[0].safety.cUpper).toBe(1); // the limits it has no own value for still follow
    });

    it('a step set back to the same current follows the Safety row again', async () => {
      const B = await start({ safety: { vUpper: 4.25, vLower: 2.4, cUpper: 1.42857143 } });
      const id = B.protocol.steps[3].id;
      app.edits.actions.toggleSafety(id);
      await tick();
      const own = `#f-${id}-cUpper`;
      await type(own, '0.5');
      expect(B.protocol.steps[3].safety.cUpper).toBe(0.5);
      await type(own, '1.429C');
      expect(B.protocol.steps[3].safety).toBeUndefined();
    });

    it('names a rest step that keeps another limit', async () => {
      await start({ steps: [{ id: 'w1', type: 'Rest', time: 60, safety: { vUpper: 4.6, vLower: null, cUpper: null } }] });
      await type('#s-vUpper', '4.3');
      expect(toastText()).toMatch(/^Step 1 keeps another value/);
    });

    it('a button pressed right after typing is still there on release', async () => {
      const B = await start();
      const id = B.protocol.steps[0].id;
      app.edits.actions.toggleSafety(id);
      await tick();
      const button = document.querySelector(`tr.saf [data-plansafety="${id}"]`);
      button.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      change(`#f-${id}-vLower`, '2.2');
      await tick(300);
      expect(button.isConnected).toBe(true);
      button.dispatchEvent(new Event('pointerup', { bubbles: true }));
      button.click();
      await tick();
      expect(B.protocol.steps[0].safety).toBeUndefined();
      expect(document.querySelector(`#f-${id}-vLower`).value).toBe('2.40');
    });
  });

  it('a double tap on × deletes one step, and the message can undo it', async () => {
    const { B } = app.state;
    app.edits.replaceProtocol({ ...B.protocol, steps: ['x1', 'x2', 'x3'].map((id) => ({ id, type: 'Rest', time: 60 })) });
    await tick();
    const ids = () => B.protocol.steps.map((s) => s.id);
    document.querySelector('#a-x1-del').click();
    await tick(50);
    document.querySelector('#a-x2-del').click();
    expect(ids()).toEqual(['x2', 'x3']);
    expect(toastText()).toMatch(/^Deleted step 1\./);
    const undo = document.querySelector('#toast button');
    undo.click();
    expect(ids()).toEqual(['x1', 'x2', 'x3']);
    undo.click(); // an old message doesn't undo anything else
    expect(ids()).toEqual(['x1', 'x2', 'x3']);
  });

  it('selects several steps without a keyboard', async () => {
    const { B } = app.state;
    app.edits.actions.select('x1');
    const tap = async (what) => { document.querySelector(`[data-bulk="${what}"]`).click(); await tick(); };
    await tap('next');
    expect([...B.selected]).toEqual(['x1', 'x2']);
    document.querySelector('#btn-wrap').click();
    expect(B.protocol.steps.map((s) => s.type)).toEqual(['Rest', 'Rest', 'Cycle', 'Rest']);
    await tap('none');
    expect(B.selected.size).toBe(0);
  });
});
