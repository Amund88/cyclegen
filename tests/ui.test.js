// @vitest-environment jsdom
// Smoke test of the app itself (DOM, state, events): boots main.js in jsdom and
// drives the paths that only exist in the UI. No Worker in jsdom, so simulations run inline.
import {
  describe, it, expect, beforeAll,
} from 'vitest';
import { readFileSync } from 'fs';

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
});
