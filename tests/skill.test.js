// The agent skill ships with the app (.claude/skills/neware-protocol): keep its
// documentation in step with the code it describes.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { specToProtocol, SPEC_TYPES } from '../src/agent/spec.js';
import { analyze } from '../src/agent/report.js';
import { FORMATION_DEFAULTS, EXAMPLES } from '../src/core/examples.js';
import { CHEMISTRIES } from '../src/core/cell.js';

const dir = '.claude/skills/neware-protocol';
// line endings as checked out (CRLF on Windows with core.autocrlf) must not matter
const text = (f) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const skill = text(`${dir}/SKILL.md`);
const spec = text(`${dir}/references/spec.md`);
const cli = readFileSync('tools/cyclegen.mjs', 'utf8');

describe('neware-protocol skill', () => {
  it('has a name and a description, and no machine-specific paths', () => {
    const front = skill.match(/^---\n([\s\S]*?)\n---/)[1];
    expect(front).toMatch(/^name: neware-protocol$/m);
    expect(front).toMatch(/^description: .{100,}/m);
    expect(skill + spec).not.toMatch(/[A-Z]:\\Users\\|\/Users\/|\/home\//);
  });

  it('every JSON example in the spec reference is valid and checks without errors', () => {
    const blocks = [...spec.matchAll(/```json\n(\{\n[\s\S]*?\n\})\n```/g)].map((m) => m[1]);
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    for (const b of blocks) {
      const { protocol, cell } = specToProtocol(JSON.parse(b));
      expect(analyze(protocol, cell).report.counts.error).toBe(0);
    }
  });

  it('documents every step type the spec accepts', () => {
    for (const t of SPEC_TYPES) expect(spec).toContain(`\`${t}\``);
  });

  it('lists the formation builder options with their defaults', () => {
    for (const [k, v] of Object.entries(FORMATION_DEFAULTS)) {
      const shown = typeof v === 'number' && !Number.isInteger(v) && k === 'checkRate' ? '0.333' : String(v);
      expect(spec, k).toMatch(new RegExp(`\`${k}\` \\(${shown.replace('.', '\\.')}`));
    }
  });

  it('names chemistries with the windows the cell model uses', () => {
    for (const [k, c] of Object.entries(CHEMISTRIES)) expect(spec).toMatch(new RegExp(`${k} \\(${c.vMax}/${c.vMin}`));
  });

  it('uses only commands and examples the CLI has', () => {
    for (const cmd of [...skill.matchAll(/cyclegen\.mjs (\w+)/g)].map((m) => m[1])) expect(cli, cmd).toMatch(new RegExp(`^  (?:async )?${cmd}\\(`, 'm'));
    for (const ex of ['formationCycling', 'cycleLife']) expect(EXAMPLES[ex]).toBeTruthy();
  });

  it('every spec in the protocol library (protocols/) is valid', () => {
    for (const f of readdirSync('protocols').filter((x) => x.endsWith('.json'))) {
      expect(() => specToProtocol(JSON.parse(readFileSync(`protocols/${f}`, 'utf8'))), f).not.toThrow();
    }
  });
});
