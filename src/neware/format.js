// Neware BTS7 step file (config version 15) read/write.
//
// Units in the file (with Head_Info/Scale = 1000):
//   voltage  0.1 mV   (V  x 1e4)
//   current  uA       (A  x 1e6)
//   time     ms       (s  x 1e3)
//   capacity uA*s     (Ah x 3.6e9)
// All values are written as integers.
//
// BTS 8 step files (config version 17) are read here and written, on trial, by bts8.js; an
// opened BTS 8 file is never written back. They leave Is_Select
// out on fields that are set, and with Scale = 1 hold currents in mA (decimals) and
// capacity in mA*s; voltage and time are as above. See README "BTS 8 step files".

import { XMLParser, XMLBuilder } from 'fast-xml-parser';
import { STEP_TYPES, CODE_TO_TYPE, isPower, makeStep, splitAtPauses, loopCount } from '../core/protocol.js';
import { toAscii } from '../core/format.js';
import { writeBts8 } from './bts8.js';

export const UNITS = { volt: 1e4, curr: 1e6, time: 1e3, cap: 3.6e9 };
// Current units confirmed against the measured current in a BTS 8 data file. Capacity is
// inferred: the same factor 1000 as the current, so mA*s.
const UNITS_SCALE1 = { ...UNITS, curr: 1e3, cap: 3.6e6 };
// Version 17 is the only BTS 8 version seen so far.
export const isBts8 = (fileMeta) => Number(fileMeta?.version) >= 17;
export const BTS8_NO_EXPORT = 'This protocol was opened from a BTS 8 step file. Writing such a file back is not supported: settings could be lost or changed on the way, so it is not exported.';
export const BTS8_KEEP_NO_EXPORT = 'This protocol carries settings from an opened file that can\'t be converted to BTS 8. Export it as BTS 7, or build it from new steps.';
export const BTS8_TRIAL = 'BTS 8 export is a trial: nobody has opened one of these files in BTS 8 yet. Compare every current, voltage, capacity and safety limit in BTS with the plan here before starting.';
export const wantsBts8 = (p) => p.exportFormat === 'bts8';
export const CP_NO_EXPORT = 'Constant-power steps can be planned and simulated, but not exported: the unit Neware files use for power is not confirmed, and a wrong one could be off by a factor 1000.';
const raw = (kind, value) => Math.round(value * UNITS[kind]);

const EOL = '\r\n';
const PULSE_ARG = '0'.repeat(1024);
const LIMIT_FIELDS = ['Curr', 'Volt', 'Time', 'Cap', 'Pow', 'RI', 'Stop_Curr', 'Stop_Volt', 'DV'];

const val = (name, v, ind) => (v == null
  ? `${ind}<${name} Is_Select="0" Value="0" />`
  : `${ind}<${name} Is_Select="1" Value="${v}" />`);

// `keep` carries raw values from an imported file that the model does not
// represent (pulse/sim definitions, extra limits and protections), so an
// import -> export round trip does not silently drop them.
const SIM_FIELDS = ['Sim_Mode', 'Sim_TimeUnit', 'Sim_ValueUnit', 'Sim_TimeColume', 'Sim_ValueColume', 'Sim_Mult', 'Sim_StartRow', 'Sim_EndRow', 'Sim_FilePath'];
const PULSE_FIELDS = ['Pulse_Mode', 'Pulse_VolHi', 'Pulse_VolLo', 'Pulse_StepArg'];
const PROTECT_EXTRA = ['Delay_Time', 'Plat_Volt1', 'Plat_Volt2', 'Plat_Volt3', 'Step_Delay_Time', 'Continue_Delay_Time', 'MainAux_Delay_Time'];

function stepXml(id, code, { limit = {}, other = {}, record = {}, protect = {}, keep = {} }) {
  const i = (n) => ' '.repeat(n);
  const kp = keep.protect ?? {};
  // Raw XML the model doesn't represent (Aux channels, unknown fields), written back where it was.
  const x = keep.xml ?? {};
  const ins = (path, ind) => (x[path] ? [`${ind}${x[path]}`] : []);
  const aux = (path, ind) => (x[path] ? `${ind}<Aux>${x[path]}</Aux>` : `${ind}<Aux />`);
  const plain = (name, v, ind, fallback) => `${ind}<${name} Value="${xmlAttr(v ?? fallback)}" />`;
  const L = [];
  L.push(`${i(12)}<Step${id} Step_ID="${id}" Step_Type="${code}"${x.attrs ?? ''}>`);
  L.push(`${i(16)}<Record>`, `${i(20)}<Main>`);
  L.push(val('Time', record.Time, i(24)), val('Volt', record.Volt, i(24)), val('Curr', record.Curr, i(24)), ...ins('Record/Main', i(24)));
  L.push(`${i(20)}</Main>`, aux('Record/Aux', i(20)), ...ins('Record', i(20)), `${i(16)}</Record>`);
  L.push(`${i(16)}<Limit>`, `${i(20)}<Main>`);
  for (const f of LIMIT_FIELDS) L.push(val(f, limit[f], i(24)));
  L.push(...ins('Limit/Main', i(24)), `${i(20)}</Main>`, aux('Limit/Aux', i(20)), `${i(20)}<Other>`);
  L.push(val('Start_Step', other.Start_Step ?? keep.other?.Start_Step, i(24)), val('Cycle_Count', other.Cycle_Count ?? keep.other?.Cycle_Count, i(24)), val('Param1', keep.other?.Param1, i(24)), ...ins('Limit/Other', i(24)));
  L.push(`${i(20)}</Other>`, ...ins('Limit', i(20)), `${i(16)}</Limit>`);
  L.push(`${i(16)}<Protect>`, `${i(20)}<Main>`);
  L.push(`${i(24)}<Volt>`, val('Upper', protect.VoltUpper, i(28)), val('Lower', protect.VoltLower, i(28)), ...ins('Protect/Main/Volt', i(28)), `${i(24)}</Volt>`);
  L.push(`${i(24)}<Curr>`, val('Upper', protect.CurrUpper, i(28)), val('Lower', kp.CurrLower, i(28)), ...ins('Protect/Main/Curr', i(28)), `${i(24)}</Curr>`);
  if (kp.CapUpper != null || x['Protect/Main/Cap']) L.push(`${i(24)}<Cap>`, val('Upper', kp.CapUpper, i(28)), ...ins('Protect/Main/Cap', i(28)), `${i(24)}</Cap>`);
  L.push(val('Delay_Time', kp.Delay_Time, i(24)));
  L.push(`${i(24)}<Bgfs>`, val('Time', kp.BgfsTime, i(28)), val('Volt', kp.BgfsVolt, i(28)), ...ins('Protect/Main/Bgfs', i(28)), `${i(24)}</Bgfs>`);
  for (const f of PROTECT_EXTRA.slice(1)) L.push(val(f, kp[f], i(24)));
  L.push(...ins('Protect/Main', i(24)), `${i(20)}</Main>`, aux('Protect/Aux', i(20)), ...ins('Protect', i(20)), `${i(16)}</Protect>`);
  L.push(`${i(16)}<Sim>`);
  for (const f of SIM_FIELDS) L.push(plain(f, keep.sim?.[f], i(20), f === 'Sim_FilePath' ? '' : '0'));
  L.push(...ins('Sim', i(20)), `${i(16)}</Sim>`, `${i(16)}<Pulse>`);
  for (const f of PULSE_FIELDS) L.push(plain(f, keep.pulse?.[f], i(20), f === 'Pulse_StepArg' ? PULSE_ARG : '0'));
  L.push(...ins('Pulse', i(20)), `${i(16)}</Pulse>`, ...ins('Step', i(16)));
  L.push(`${i(12)}</Step${id}>`);
  return L.join(EOL);
}

// The file is declared GB2312 but saved as UTF-8: write ASCII only (see toAscii);
// what toAscii can't spell becomes an XML character reference.
const xmlAttr = (s) => toAscii(s)
  .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  .replace(/[^\x00-\x7e]/gu, (c) => `&#${c.codePointAt(0)};`);

// Anything from an opened file that the BTS 8 writer would drop or change. Head values are
// compared with what this app itself writes, so its own BTS 7 files can be converted.
function carriesFile(p) {
  const fm = p.fileMeta ?? {};
  const other = (v, usual) => v != null && String(v) !== usual;
  return !!(fm.extraXml || fm.endKeep || fm.pn) || String(fm.scq?.sel ?? '0') === '1'
    || other(fm.version, '15') || other(fm.scale, '1000') || other(fm.operate, '65') || other(fm.fileType, 'Step File')
    || p.steps.some((s) => s.type === 'Unknown' || Object.keys(s.keep ?? {}).length > 0);
}
// Why this protocol can't be written to a step file (in its chosen format), or null.
export const noExport = (p) => (isBts8(p.fileMeta) ? BTS8_NO_EXPORT
  : p.steps.some((s) => isPower(s.type)) ? CP_NO_EXPORT
    : wantsBts8(p) && carriesFile(p) ? BTS8_KEEP_NO_EXPORT : null);

// protocol (C-rates) + cell capacity -> XML string
export function writeNeware(protocol, cell) {
  const why = noExport(protocol);
  if (why) throw new Error(why);
  if (wantsBts8(protocol)) return writeBts8(protocol, cell);
  const cap = cell.capacityAh;
  const A = (c) => (c > 0 ? raw('curr', c * cap) : null);
  const V = (v) => (Number.isFinite(v) ? raw('volt', v) : null);
  const S = (t) => (t > 0 ? raw('time', t) : null);
  const Q = (f) => (f > 0 ? raw('cap', f * cap) : null);

  // An off-tester pause (degassing) becomes an End step: the test stops there and
  // the same file is started again from the next step. Indices stay 1:1, so loop
  // targets are unaffected.
  const fm = protocol.fileMeta ?? {};
  const steps = protocol.steps.map((x) => (x.type === 'Pause' ? { type: 'End', ...(x.keep ? { keep: x.keep } : {}) } : x));
  if (!steps.length || steps[steps.length - 1].type !== 'End') steps.push({ type: 'End', ...(fm.endKeep ? { keep: fm.endKeep } : {}) });
  // Where the channel starts: the step the file named (a part that doesn't hold it starts at 1).
  const startAt = protocol.startId != null ? protocol.steps.findIndex((x) => x.id === protocol.startId) : -1;

  const blocks = steps.map((s, idx) => {
    const id = idx + 1;
    const def = STEP_TYPES[s.type];
    const code = s.type === 'Unknown' ? s.code : def.code;
    const sf = s.safety ?? protocol.safety ?? {};
    const endRaw = s.keep?.endRaw ?? {};
    const protect = s.type === 'End' ? { ...(endRaw.protect ?? {}) } : {
      VoltUpper: V(sf.vUpper),
      VoltLower: V(sf.vLower),
      CurrUpper: A(sf.cUpper),
    };
    const rec = s.record ?? protocol.record ?? {};
    const record = s.type === 'End' ? { ...(endRaw.record ?? {}) } : { Time: S(rec.time), Volt: rec.volt > 0 ? raw('volt', rec.volt) : null, Curr: A(rec.curr) };
    const limit = { ...(s.keep?.limit ?? {}) };
    const other = {};
    switch (s.type) {
      case 'Rest':
        limit.Time = S(s.time);
        break;
      case 'CC_Chg': case 'CC_DChg':
        Object.assign(limit, { Curr: A(s.rate), Stop_Volt: V(s.volt), Time: S(s.time), Cap: Q(s.cap) });
        break;
      case 'CV_Chg': case 'CV_DChg':
      case 'CCCV_Chg': case 'CCCV_DChg':
        Object.assign(limit, { Curr: A(s.rate), Volt: V(s.volt), Stop_Curr: A(s.stopRate), Time: S(s.time), Cap: Q(s.cap) });
        break;
      case 'Cycle': {
        const target = protocol.steps.findIndex((x) => x.id === s.target);
        other.Start_Step = target >= 0 ? target + 1 : null;
        other.Cycle_Count = loopCount(s); // same rounding as the simulation
        break;
      }
      case 'Unknown':
        Object.assign(limit, s.rawLimit ?? {});
        break;
      default:
        break;
    }
    return stepXml(id, code, { limit, other, record, protect, keep: s.keep ?? {} });
  });

  const remark = protocol.remark || protocol.name || '';
  const scq = fm.scq ?? { sel: '0', val: '0' };
  const ex = fm.extraXml ?? {};
  const extra = (s, ind) => (s ? [`${ind}${s}`] : []);
  const head = [
    '<?xml version="1.0" encoding="GB2312" ?>',
    '<root>',
    `    <config version="${xmlAttr(fm.version ?? '15')}" type="${xmlAttr(fm.fileType ?? 'Step File')}">`,
    '        <Head_Info>',
    `            <Operate Value="${xmlAttr(fm.operate ?? '65')}" />`,
    `            <Scale Value="${xmlAttr(fm.scale ?? '1000')}" />`,
    `            <Start_Step Value="${startAt >= 0 ? startAt + 1 : 1}" />`,
    `            <Creator Value="${xmlAttr(protocol.creator ?? '')}" />`,
    `            <PN Value="${xmlAttr(fm.pn ?? '')}" />`,
    `            <Remark Value="${xmlAttr(remark)}" />`,
    `            <SCQ Is_Select="${xmlAttr(scq.sel)}" Value="${xmlAttr(scq.val)}" />`,
    ...extra(ex.head, '            '),
    '        </Head_Info>',
    ...extra(ex.configBefore, '        '),
    `        <Step_Info Num="${steps.length}">`,
  ];
  const tail = [...extra(ex.stepInfo, '            '), '        </Step_Info>', ...extra(ex.configAfter, '        '), '    </config>', ...extra(ex.rootAfter, '    '), '</root>', ''];
  return [...head, ...blocks, ...tail].join(EOL);
}

// The restart instruction from an earlier export is dropped from the remark of an opened file:
// the step numbers may have changed since. It is kept, with its label, when it is still right.
const STOP_NOTE = /(?:^| - )stops at step \d+(?: \(.*?\))?, restart from step \d+(?:(?:; | - )stops at step \d+(?: \(.*?\))?, restart from step \d+)*$/;
const stopNumbers = (note) => (note.match(/(?:at|from) step \d+/g) ?? []).join();

// One file per part of the protocol (split at off-tester pauses such as
// degassing). Returns [{ name, xml }]; a protocol without pauses is one file.
export function exportFiles(opened, cell) {
  const oldNote = (opened.remark ?? '').match(STOP_NOTE)?.[0] ?? '';
  const protocol = oldNote ? { ...opened, remark: opened.remark.slice(0, -oldNote.length) } : opened;
  const base = toAscii(protocol.name || 'protocol').replace(/[^\w.-]+/g, '_') + (wantsBts8(protocol) ? '_bts8' : '');
  const parts = splitAtPauses(protocol);
  // Split mode always splits: a pause first or last leaves one part, and that part
  // must not fall back to one-file mode (which would write the pause as an End step).
  if (protocol.exportMode !== 'split' || !parts.length) {
    // One file: each pause is an End step; say in the remark where to restart.
    const stops = protocol.steps.map((x, i) => (x.type === 'Pause' ? i : -1)).filter((i) => i >= 0 && i < protocol.steps.length - 1);
    const note = stops.map((i) => `stops at step ${i + 1}${protocol.steps[i].label ? ` (${protocol.steps[i].label})` : ''}, restart from step ${i + 2}`).join('; ');
    const keep = oldNote && stopNumbers(oldNote) === stopNumbers(note);
    const remark = [protocol.remark || protocol.name || '', keep ? oldNote.replace(/^ - /, '') : note].filter(Boolean).join(' - ');
    return [{ name: `${base}.xml`, xml: writeNeware({ ...protocol, remark }, cell) }];
  }
  if (parts.length === 1) {
    const what = protocol.steps.find((x) => x.type === 'Pause')?.label;
    const remark = `${protocol.remark || protocol.name || ''}${what ? ` (${what} done off the tester)` : ''}`.trim();
    return [{ name: `${base}.xml`, xml: writeNeware({ ...parts[0].protocol, remark }, cell) }];
  }
  return parts.map((part, k) => {
    const before = k > 0 ? parts[k - 1].pause?.label : null;
    const after = part.pause?.label;
    const note = [`part ${k + 1}/${parts.length}`, before ? `after ${before}` : '', after ? `until ${after}` : ''].filter(Boolean).join(', ');
    const remark = `${protocol.remark || protocol.name || ''} (${note})`.trim();
    return { name: `${base}_part${k + 1}.xml`, xml: writeNeware({ ...part.protocol, remark }, cell) };
  });
}

// ---------- reading ----------

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseAttributeValue: false,
  parseTagValue: false,
  htmlEntities: true, // decode &#nnnn; character references in Remark/Creator
});

// Second, order-preserving parse: anything the model doesn't know is cut out of
// it as raw XML and written back verbatim, so an import -> export round trip
// keeps Aux (temperature, auxiliary voltage) limits and protections, unknown
// fields and file-level settings.
const ORDERED = {
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseAttributeValue: false,
  parseTagValue: false,
  preserveOrder: true,
  htmlEntities: true,
  trimValues: true,
};
const orderedParser = new XMLParser(ORDERED);
const builder = new XMLBuilder({ ...ORDERED, suppressEmptyNode: true, format: false });
const tagOf = (node) => Object.keys(node).find((k) => k !== ':@');
const kidsOf = (node) => (node ? node[tagOf(node)] ?? [] : []);
const named = (list, name) => list.find((n) => tagOf(n) === name);
const meaningful = (n) => tagOf(n) !== '#text' || String(n['#text']).trim() !== '';
// The exported file is ASCII-only (see xmlAttr); the builder has done the escaping.
const toRefs = (s) => s.replace(/[^\x00-\x7e]/gu, (c) => `&#${c.codePointAt(0)};`);
const frag = (nodes) => (nodes.length ? toRefs(builder.build(nodes)) : null);
const escAttr = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Known children per position inside a step; everything else is preserved.
const STEP_KNOWN = {
  Step: ['Record', 'Limit', 'Protect', 'Sim', 'Pulse'],
  Record: ['Main', 'Aux'],
  'Record/Main': ['Time', 'Volt', 'Curr'],
  'Record/Aux': [],
  Limit: ['Main', 'Aux', 'Other'],
  'Limit/Main': LIMIT_FIELDS,
  'Limit/Aux': [],
  'Limit/Other': ['Start_Step', 'Cycle_Count', 'Param1'],
  Protect: ['Main', 'Aux'],
  'Protect/Main': ['Volt', 'Curr', 'Cap', 'Bgfs', ...PROTECT_EXTRA],
  'Protect/Main/Volt': ['Upper', 'Lower'],
  'Protect/Main/Curr': ['Upper', 'Lower'],
  'Protect/Main/Cap': ['Upper'],
  'Protect/Main/Bgfs': ['Time', 'Volt'],
  'Protect/Aux': [],
  Sim: SIM_FIELDS,
  Pulse: PULSE_FIELDS,
};
const AUX_PATHS = ['Record/Aux', 'Limit/Aux', 'Protect/Aux'];
// Limit fields (and Limit/Other fields) the writer produces from the model, per step type.
const CC_FIELDS = ['Curr', 'Stop_Volt', 'Time', 'Cap'];
const CV_FIELDS = ['Curr', 'Volt', 'Stop_Curr', 'Time', 'Cap'];
const WRITTEN = {
  Rest: ['Time'],
  CC_Chg: CC_FIELDS,
  CC_DChg: CC_FIELDS,
  CV_Chg: CV_FIELDS,
  CV_DChg: CV_FIELDS,
  CCCV_Chg: CV_FIELDS,
  CCCV_DChg: CV_FIELDS,
  Cycle: ['Start_Step', 'Cycle_Count'],
  End: [],
  Unknown: LIMIT_FIELDS,
};
// Fields kept raw that are routine (no warning): Neware's own extras the model doesn't use.
const ROUTINE = ['Pow', 'RI', 'DV', 'Param1'];
// Attributes a known element may carry; others can't be kept (the writer rebuilds the element).
const LEAF_ATTRS = ['@_Is_Select', '@_Value'];

// Step node (ordered) -> { [path]: xml, attrs?, names } or null when nothing is unknown.
function stepExtras(stepNode) {
  if (!stepNode) return null;
  const out = {};
  const names = [];
  const dropped = [];
  const walk = (node, path) => {
    const known = STEP_KNOWN[path];
    const seen = new Set();
    const unknown = [];
    for (const c of kidsOf(node).filter(meaningful)) {
      const t = tagOf(c);
      // A known field given twice: the second is kept as it was, and the reader
      // (which can't tell which one counts) takes neither. The file warnings name the field.
      if (!known.includes(t) || seen.has(t)) { unknown.push(c); continue; }
      seen.add(t);
      const sub = path === 'Step' ? t : `${path}/${t}`;
      // The writer rebuilds known elements: extra attributes on them can't be kept.
      const allowed = STEP_KNOWN[sub] ? [] : LEAF_ATTRS;
      for (const a of Object.keys(c[':@'] ?? {})) if (!allowed.includes(a)) dropped.push(`${sub} attribute ${a.slice(2)}`);
      if (STEP_KNOWN[sub]) walk(c, sub);
    }
    if (unknown.length) {
      // Written back at the end of the same container (BTS reads fields by name).
      out[path] = frag(unknown);
      for (const c of unknown) names.push(tagOf(c) === '#text' ? `${path} text` : `${path}/${tagOf(c)}`);
    }
  };
  walk(stepNode, 'Step');
  const attrs = Object.entries(stepNode[':@'] ?? {}).filter(([k]) => k !== '@_Step_ID' && k !== '@_Step_Type');
  if (attrs.length) {
    out.attrs = toRefs(attrs.map(([k, v]) => ` ${k.slice(2)}="${escAttr(v)}"`).join(''));
    names.push(...attrs.map(([k]) => `Step attribute ${k.slice(2)}`));
  }
  if (dropped.length) out.dropped = dropped;
  if (!names.length && !dropped.length) return null;
  out.names = names;
  return out;
}

const HEAD_KNOWN = ['Operate', 'Scale', 'Start_Step', 'Creator', 'PN', 'Remark', 'SCQ'];
// File-level parts: Head_Info fields this app rewrites, unknown Head_Info children,
// config/root siblings of the step list, and the ordered step nodes by tag.
function fileExtras(ordered) {
  const root = named(ordered, 'root');
  const config = named(kidsOf(root), 'config');
  const hk = kidsOf(named(kidsOf(config), 'Head_Info')).filter(meaningful);
  const attr = (name, a = 'Value') => named(hk, name)?.[':@']?.[`@_${a}`];
  const ck = kidsOf(config).filter(meaningful);
  const si = ck.findIndex((n) => tagOf(n) === 'Step_Info');
  const other = (n) => tagOf(n) !== 'Head_Info' && tagOf(n) !== 'Step_Info';
  const headX = hk.filter((n) => !HEAD_KNOWN.includes(tagOf(n)));
  const rootX = kidsOf(root).filter(meaningful).filter((n) => tagOf(n) !== 'config');
  const extraXml = {
    head: frag(headX),
    configBefore: frag(ck.slice(0, Math.max(si, 0)).filter(other)),
    configAfter: frag(ck.slice(si + 1).filter(other)),
    rootAfter: frag(rootX),
  };
  const steps = new Map();
  const stepInfoX = [];
  for (const n of kidsOf(ck[si]).filter(meaningful)) {
    if (/^Step\d+$/.test(tagOf(n))) steps.set(tagOf(n), n); else stepInfoX.push(n);
  }
  if (stepInfoX.length) extraXml.stepInfo = frag(stepInfoX);
  for (const k of Object.keys(extraXml)) if (!extraXml[k]) delete extraXml[k];
  const fileMeta = {
    version: config?.[':@']?.['@_version'] ?? '15',
    fileType: config?.[':@']?.['@_type'] ?? 'Step File',
    scale: attr('Scale') ?? '1000',
    pn: attr('PN') ?? '',
    scq: { sel: attr('SCQ', 'Is_Select') ?? '0', val: attr('SCQ') ?? '0' },
  };
  if (attr('Operate') != null) fileMeta.operate = attr('Operate');
  if (Object.keys(extraXml).length) fileMeta.extraXml = extraXml;
  return {
    fileMeta,
    names: [...headX.map((n) => `Head_Info/${tagOf(n)}`), ...ck.filter(other).map(tagOf), ...rootX.map(tagOf), ...stepInfoX.map((n) => `Step_Info/${tagOf(n)}`)],
    steps,
  };
}

// Readable summary of a preserved fragment: "Temp/Upper=600, Volt/Lower=25000".
export function summarizeXml(xml) {
  if (!xml) return '';
  let doc;
  try { doc = parser.parse(`<x>${xml}</x>`).x; } catch { return 'raw XML'; }
  const out = [];
  const walk = (o, path) => {
    if (o == null || typeof o !== 'object') return;
    if (Array.isArray(o)) { o.forEach((v) => walk(v, path)); return; }
    if (o['@_Value'] != null) {
      if (String(o['@_Is_Select'] ?? '1') !== '0') out.push(`${path}=${o['@_Value']}`);
      return;
    }
    for (const [k, v] of Object.entries(o)) if (!k.startsWith('@_') && k !== '#text') walk(v, path ? `${path}/${k}` : k);
  };
  walk(doc, '');
  return out.length ? out.join(', ') : 'all off';
}

const AUX_TEXT = { 'Limit/Aux': 'Aux end condition', 'Protect/Aux': 'Aux protection', 'Record/Aux': 'Aux record condition' };
// What a step carries from its file that is not modelled or simulated: [text].
export function describeKeep(step) {
  const k = step?.keep;
  if (!k) return [];
  const out = [];
  const kv = (o) => Object.entries(o).map(([f, v]) => `${f}=${v}`).join(', ');
  if (k.limit) out.push(`${Object.keys(k.limit).join('/')} limit (${kv(k.limit)})`);
  const other = Object.fromEntries(Object.entries(k.other ?? {}).filter(([f]) => f !== 'Param1'));
  if (Object.keys(other).length) out.push(`loop field${Object.keys(other).length > 1 ? 's' : ''} on a non-loop step (${kv(other)})`);
  if (k.endRaw) out.push(`record/protection values on an End step (${kv({ ...k.endRaw.record, ...k.endRaw.protect })})`);
  if (k.protect) out.push(`extra protection (${kv(k.protect)})`);
  if (k.pulse) out.push('pulse definition');
  if (k.sim) out.push(`simulation profile${k.sim.Sim_FilePath ? ` (${k.sim.Sim_FilePath})` : ''}`);
  const x = k.xml;
  if (x) {
    for (const p of AUX_PATHS) if (x[p]) out.push(`${AUX_TEXT[p]} (${summarizeXml(x[p])})`);
    const rest = (x.names ?? []).filter((n) => !AUX_PATHS.some((p) => n.startsWith(`${p}/`)));
    if (rest.length) out.push(`unknown field${rest.length > 1 ? 's' : ''} ${[...new Set(rest)].join(', ')}`);
  }
  return out;
}

// `bare`: a value without Is_Select counts as set (BTS 8 leaves unset fields out instead).
const readSelected = (node, bare) => {
  if (!node || typeof node !== 'object') return null;
  const sel = node['@_Is_Select'];
  if (sel == null ? !bare || String(node['@_Value'] ?? '').trim() === '' : String(sel) !== '1') return null;
  const n = Number(node['@_Value']);
  return Number.isFinite(n) ? n : null;
};

const protectOf = (main, selected) => ({
  vUpper: selected(main?.Volt?.Upper),
  vLower: selected(main?.Volt?.Lower),
  aUpper: selected(main?.Curr?.Upper),
  aLower: selected(main?.Curr?.Lower),
});
// Limits that look set but can't be used, as "path (value)": they read as off.
function unusable(step, bare) {
  const out = [];
  const look = (node, path, signed) => {
    const v = node?.['@_Value'];
    if (v == null || Array.isArray(node)) return;
    const sel = node['@_Is_Select'];
    const n = Number(v);
    const is = String(v).trim();
    if (sel == null ? !bare && is !== '' && n !== 0 : !['0', '1'].includes(String(sel))) out.push(`${path} (${sel == null ? 'no Is_Select' : `Is_Select “${sel}”`}, value ${is})`);
    else if ((sel != null ? String(sel) === '1' : bare && is !== '') && (is === '' || !Number.isFinite(n) || (!signed && n < 0))) out.push(`${path} (value “${is}”)`);
  };
  const lim = step.Limit?.Main ?? {};
  for (const f of ['Curr', 'Volt', 'Time', 'Cap', 'Stop_Curr', 'Stop_Volt']) look(lim[f], `Limit/${f}`, /Volt/.test(f));
  const prot = step.Protect?.Main ?? {};
  look(prot.Volt?.Upper, 'Protect/Volt/Upper', true);
  look(prot.Volt?.Lower, 'Protect/Volt/Lower', true);
  look(prot.Curr?.Upper, 'Protect/Curr/Upper', false);
  for (const f of ['Time', 'Volt', 'Curr']) look(step.Record?.Main?.[f], `Record/${f}`, false);
  return out;
}
// Set fields of Whole_Prt that are not used here, as paths ("Protect/Aux/Temp/Upper").
function unmodelledWhole(whole, selected) {
  const used = ['Protect/Main/Volt/Upper', 'Protect/Main/Volt/Lower', 'Protect/Main/Curr/Upper', 'Record/Main/Time', 'Record/Main/Volt', 'Record/Main/Curr'];
  const out = [];
  const walk = (o, path) => {
    if (Array.isArray(o)) { o.forEach((x) => walk(x, path)); return; }
    if (o == null || typeof o !== 'object') { if (path && o != null && String(o).trim() !== '') out.push(path); return; }
    if ('@_Value' in o || '@_Is_Select' in o) {
      if (String(o['@_Is_Select'] ?? '1') === '0' || used.includes(path)) return;
      if (path === 'Protect/Main/Curr/Lower' && selected(o) < 0) return; // the discharge limit
      out.push(path);
      return;
    }
    for (const [k, v] of Object.entries(o)) if (k !== '#text' && !k.startsWith('@_')) walk(v, path ? `${path}/${k}` : k);
  };
  walk(whole, '');
  return [...new Set(out)];
}
const recordOf = (main, selected) => ({ time: selected(main?.Time), volt: selected(main?.Volt), curr: selected(main?.Curr) });

// XML string -> file description in SI units (A, V, s, Ah), independent of cell capacity.
export function readNeware(xmlText) {
  const warnings = [];
  let doc;
  try {
    doc = parser.parse(xmlText);
  } catch (e) {
    // the parser's own message is about its internals; keep only where it failed
    const at = /position (\d+)/.exec(e.message)?.[1];
    throw new Error(`Not a valid XML file${at ? ` (error at character ${at})` : ''}.`);
  }
  const config = doc?.root?.config;
  if (!config?.Step_Info) throw new Error('Not a Neware step file (no root/config/Step_Info).');

  const head = config.Head_Info ?? {};
  const hv = (k) => head[k]?.['@_Value'];
  const meta = {
    version: config['@_version'],
    fileType: config['@_type'],
    creator: hv('Creator') ?? '',
    remark: hv('Remark') ?? '',
    pn: hv('PN') ?? '',
    scale: Number(hv('Scale')),
    startStep: Number(hv('Start_Step') ?? 1),
    declaredSteps: Number(config.Step_Info['@_Num']),
  };
  const bts8 = isBts8(meta);
  const units = bts8 && meta.scale === 1 ? UNITS_SCALE1 : UNITS;
  const selected = (node) => readSelected(node, bts8);
  const keptText = bts8 ? 'not simulated or checked' : 'not simulated or checked; kept on export';
  if (bts8) warnings.push(`BTS 8 step file (config version ${meta.version}): it can be viewed and simulated here, but not exported.`);
  else if (String(meta.version) !== '15') warnings.push(`File is config version ${meta.version}; this reader was written for version 15.`);
  if (hv('Scale') == null) warnings.push('Head_Info has no Scale; values were read assuming Scale 1000.');
  else if (meta.scale !== 1000 && units === UNITS) warnings.push(`Head_Info Scale is ${hv('Scale')}, not 1000 — unit conversion may be off.`);
  let extras = { fileMeta: {}, names: [], steps: new Map() };
  try { extras = fileExtras(orderedParser.parse(xmlText)); } catch { /* the main parse succeeded: go on without extras */ }
  meta.fileMeta = extras.fileMeta;
  // BTS 8 file-level limits and record conditions: used where a step has none of its own.
  const whole = bts8 ? config.Whole_Prt ?? {} : {};
  const wholeProtect = protectOf(whole.Protect?.Main, selected);
  const wholeRecord = recordOf(whole.Record?.Main, selected);
  const fileNames = extras.names.filter((nm) => !(bts8 && nm === 'Whole_Prt'));
  if (bts8) fileNames.push(...unmodelledWhole(whole, selected).map((p) => `Whole_Prt/${p}`));
  if (fileNames.length) warnings.push(`File-level settings this app doesn't model (${[...new Set(fileNames)].join(', ')}) — ${bts8 ? 'not checked.' : 'not checked; kept on export.'}`);

  const keys = Object.keys(config.Step_Info).filter((k) => /^Step\d+$/.test(k));
  const dup = keys.filter((k) => Array.isArray(config.Step_Info[k]));
  if (dup.length) throw new Error(`The file contains ${dup.join(', ')} more than once, so the step order is ambiguous.`);
  const nodes = keys.map((k) => ({ node: config.Step_Info[k], tag: k }))
    .sort((a, b) => Number(a.node['@_Step_ID']) - Number(b.node['@_Step_ID']));
  if (meta.declaredSteps !== nodes.length) warnings.push(`Step_Info declares ${meta.declaredSteps} steps but the file contains ${nodes.length}.`);

  const differs = []; // steps whose own limits are not the file-level ones
  const steps = nodes.map(({ node: n, tag }, idx) => {
    const id = Number(n['@_Step_ID']);
    if (id !== idx + 1) warnings.push(`Step IDs are not consecutive (found ${id} at position ${idx + 1}).`);
    const code = Number(n['@_Step_Type']);
    const type = CODE_TO_TYPE[code] ?? 'Unknown';
    const lm = n.Limit?.Main ?? {};
    const lo = n.Limit?.Other ?? {};
    const rawLimit = {};
    for (const f of LIMIT_FIELDS) {
      const v = selected(lm[f]);
      if (v != null) rawLimit[f] = v;
    }
    const rawOther = {};
    for (const f of ['Start_Step', 'Cycle_Count', 'Param1']) {
      const v = selected(lo[f]);
      if (v != null) rawOther[f] = v;
    }
    const pm = n.Protect?.Main ?? {};
    const own = protectOf(pm, selected);
    // Switched off on the step itself (Is_Select="0") is off, whatever the file level says.
    const off = protectOf(pm, (x) => (x && typeof x === 'object' && String(x['@_Is_Select']) === '0' ? 1 : null));
    const protect = Object.fromEntries(Object.keys(own).map((k) => [k, own[k] ?? (off[k] ? null : wholeProtect[k])]));
    // Any step whose own limits are set but not the same set as the file-level ones.
    if (Object.keys(own).some((k) => own[k] != null || off[k]) && Object.keys(own).some((k) => wholeProtect[k] != null && own[k] !== wholeProtect[k])) differs.push(idx + 1);
    // BTS 8 current limits are signed: Upper for charge, a negative Lower for discharge.
    // The model has one magnitude per step, so a discharge step gets the discharge one. With
    // only an Upper it is applied to discharge too, as for BTS 7 (not known for BTS 8).
    const signedLower = bts8 && protect.aLower < 0;
    if (signedLower && STEP_TYPES[type].kind === 'dchg') protect.aUpper = -protect.aLower;
    const ownRecord = recordOf(n.Record?.Main, selected);
    const record = Object.values(ownRecord).some((v) => v != null) ? ownRecord : wholeRecord;

    const keep = {};
    const pick = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v != null));
    // Selected fields the writer doesn't produce for this step type (Pow/RI/DV, or e.g. a
    // Volt on a Rest step) are kept raw and written back as they were.
    const written = WRITTEN[type] ?? [];
    const kLimit = type === 'Unknown' ? {} : pick(Object.fromEntries(LIMIT_FIELDS.filter((f) => !written.includes(f)).map((f) => [f, rawLimit[f]])));
    if (Object.keys(kLimit).length) keep.limit = kLimit;
    const kOther = pick(Object.fromEntries(['Start_Step', 'Cycle_Count', 'Param1'].filter((f) => !written.includes(f)).map((f) => [f, rawOther[f]])));
    if (Object.keys(kOther).length) keep.other = kOther;
    // End steps carry no model; whatever Record/Protect they have is written back raw.
    if (type === 'End') {
      const rec = pick({ Time: selected(n.Record?.Main?.Time), Volt: selected(n.Record?.Main?.Volt), Curr: selected(n.Record?.Main?.Curr) });
      const prot = pick({ VoltUpper: selected(n.Protect?.Main?.Volt?.Upper), VoltLower: selected(n.Protect?.Main?.Volt?.Lower), CurrUpper: selected(n.Protect?.Main?.Curr?.Upper) });
      if (Object.keys(rec).length || Object.keys(prot).length) keep.endRaw = { record: rec, protect: prot };
    }
    const kProt = pick({
      CurrLower: signedLower ? null : own.aLower,
      CapUpper: selected(pm.Cap?.Upper),
      BgfsTime: selected(pm.Bgfs?.Time),
      BgfsVolt: selected(pm.Bgfs?.Volt),
      ...Object.fromEntries(PROTECT_EXTRA.map((f) => [f, selected(pm[f])])),
    });
    if (Object.keys(kProt).length) keep.protect = kProt;
    const attrs = (node, fields, isDefault) => {
      const out = {};
      for (const f of fields) {
        const v = node?.[f]?.['@_Value'];
        if (v != null && !isDefault(f, String(v))) out[f] = String(v);
      }
      return Object.keys(out).length ? out : null;
    };
    const sim = attrs(n.Sim, SIM_FIELDS, (f, v) => v === (f === 'Sim_FilePath' ? '' : '0'));
    const pulse = attrs(n.Pulse, PULSE_FIELDS, (f, v) => (f === 'Pulse_StepArg' ? /^0*$/.test(v) : v === '0'));
    if (sim) keep.sim = sim;
    if (pulse) keep.pulse = pulse;
    const xml = stepExtras(extras.steps.get(tag));
    if (xml) keep.xml = xml;

    const si = {
      curr: rawLimit.Curr != null ? rawLimit.Curr / units.curr : null,
      volt: rawLimit.Volt != null ? rawLimit.Volt / units.volt : null,
      stopVolt: rawLimit.Stop_Volt != null ? rawLimit.Stop_Volt / units.volt : null,
      stopCurr: rawLimit.Stop_Curr != null ? rawLimit.Stop_Curr / units.curr : null,
      time: rawLimit.Time != null ? rawLimit.Time / units.time : null,
      capAh: rawLimit.Cap != null ? rawLimit.Cap / units.cap : null,
      startStep: rawOther.Start_Step ?? null,
      count: rawOther.Cycle_Count ?? null,
    };
    const unmodelled = ['Pow', 'RI', 'DV'].filter((f) => rawLimit[f] != null);
    return {
      index: idx,
      code,
      type,
      rawLimit,
      rawOther,
      si,
      unmodelled,
      keep,
      protect: {
        vUpper: protect.vUpper != null ? protect.vUpper / units.volt : null,
        vLower: protect.vLower != null ? protect.vLower / units.volt : null,
        aUpper: protect.aUpper != null ? protect.aUpper / units.curr : null,
        aLower: protect.aLower != null ? protect.aLower / units.curr : null,
      },
      record: {
        time: record.time != null ? record.time / units.time : null,
        volt: record.volt != null ? record.volt / units.volt : null,
        curr: record.curr != null ? record.curr / units.curr : null,
      },
    };
  });

  if (!steps.length) throw new Error('The file has no steps.');
  nodes.forEach(({ node }, k) => {
    const odd = unusable(node, bts8);
    if (odd.length) warnings.push(`Step ${k + 1}: ${odd.join(', ')} can't be used and ${odd.length > 1 ? 'are' : 'is'} read as off. Set ${odd.length > 1 ? 'them' : 'it'} again here, or check the step in BTS.`);
  });
  if (bts8) checkRates(nodes.map(({ node }) => node.Limit?.Main ?? {}), Number(hv('MultCap')) / 3600, warnings);
  if (differs.length) warnings.push(`Step${differs.length > 1 ? 's' : ''} ${differs.join(', ')}: safety limits differ from the file-level ones (Whole_Prt). The step's own are used here, and the file-level ones where the step says nothing; check in BTS which apply.`);
  if (steps[steps.length - 1].type !== 'End') warnings.push('File does not end with an End step.');
  if (meta.startStep !== 1 && !(meta.startStep >= 1 && meta.startStep <= steps.length)) {
    warnings.push(`Head_Info Start_Step is ${hv('Start_Step')}, which is not a step of this file.`);
  }
  // One warning per kind of unmodelled content, naming the steps.
  const kinds = new Map();
  const note = (what, k) => kinds.set(what, [...(kinds.get(what) ?? []), k + 1]);
  steps.forEach((s, k) => {
    let unused = [...Object.keys(s.keep.limit ?? {}), ...Object.keys(s.keep.other ?? {})].filter((f) => !ROUTINE.includes(f));
    if (/^CC_/.test(s.type) && unused.includes('Volt')) {
      note('Volt on a CC step — only Stop_Volt is taken as the cutoff, so the step is checked as having none', k);
      unused = unused.filter((f) => f !== 'Volt');
    }
    if (unused.length) note(`${[...new Set(unused)].join(', ')} set on a step type that doesn't use ${unused.length > 1 ? 'them' : 'it'} here`, k);
    const x = s.keep.xml;
    if (x?.dropped) warnings.push(`Step ${k + 1}: ${x.dropped.join(', ')} — not understood${bts8 ? '' : ' and not kept on export'}.`);
    if (!x?.names.length) return;
    if (AUX_PATHS.some((p) => x[p])) note('auxiliary-channel (Aux) settings, e.g. temperature limits or protections', k);
    const rest = x.names.filter((nm) => !AUX_PATHS.some((p) => nm.startsWith(`${p}/`)) && !(bts8 && RATE_PATHS.includes(nm)));
    if (rest.length) note(`fields this app doesn't know (${[...new Set(rest)].join(', ')})`, k);
  });
  for (const [what, at] of kinds) warnings.push(`Step${at.length > 1 ? 's' : ''} ${at.join(', ')}: ${what} — ${keptText}.`);
  return { meta, steps, warnings };
}

// BTS 8 can store each current twice: in mA, and as a C-rate of the file's nominal capacity.
// The mA value is the one used here. The two are compared, because which one BTS runs when
// they disagree is not known. The capacity is MultCap when given, else the one the largest
// current implies (it is rounded the least).
const RATE_PATHS = ['Limit/Main/Rate', 'Limit/Main/Stop_Rate'];
function checkRates(mains, multCap, warnings) {
  const pairs = [];
  const alone = [];
  mains.forEach((m, k) => {
    for (const [r, c] of [['Rate', 'Curr'], ['Stop_Rate', 'Stop_Curr']]) {
      const rate = readSelected(m[r], true);
      const mA = readSelected(m[c], true);
      if (!(rate > 0)) { if (rate != null && rate !== 0) alone.push(k + 1); continue; }
      if (mA > 0) pairs.push({ k: k + 1, rate, mA }); else alone.push(k + 1);
    }
  });
  const list = (a) => { const u = [...new Set(a)]; return `Step${u.length > 1 ? 's' : ''} ${u.join(', ')}`; };
  if (alone.length) warnings.push(`${list(alone)}: a C-rate is given without a current in mA — not simulated or checked.`);
  if (!pairs.length) return;
  const big = pairs.reduce((a, b) => (b.mA > a.mA ? b : a));
  const cap = multCap > 0 ? multCap : big.mA / big.rate; // mAh
  // BTS rounds the stored current to 0.001 mA; allow that, or 0.1 %.
  const off = pairs.filter((x) => Math.abs(x.mA - x.rate * cap) > Math.max(0.00101, x.mA * 1e-3));
  const mAh = +cap.toPrecision(4);
  warnings.push(off.length
    ? `${list(off.map((x) => x.k))}: the current in mA and the C-rate don't agree (for ${mAh} mAh). The mA value is used here; check in BTS which one applies.`
    : `The currents are also given as C-rates, for a cell of ${mAh} mAh. The mA values are used here.`);
}

// A protocol as readNeware would see its export, for comparing plans. Works for a
// protocol opened from BTS 8 too: nothing is written to disk.
// One entry per exported file (split at pauses): { name, file }.
export const protocolAsFiles = (protocol, cell) => exportFiles({ ...protocol, fileMeta: undefined, exportFormat: undefined }, cell)
  .map((f) => ({ name: f.name, file: readNeware(f.xml) }));

const sameSafety = (a, b) => a.vUpper === b.vUpper && a.vLower === b.vLower && a.aUpper === b.aUpper;
const sameRecord = (a = {}, b = {}) => a.time === b.time && a.volt === b.volt && a.curr === b.curr;
// The most common value among the steps (first wins a tie).
const mostCommon = (list, same) => {
  let best = list[0];
  let bestN = 0;
  for (const x of list) {
    const n = list.filter((y) => same(x, y)).length;
    if (n > bestN) { bestN = n; best = x; }
  }
  return best;
};

// File (SI) + capacity -> protocol in C-rates. Trailing End is dropped (the writer re-adds it).
export function fileToProtocol(file, capacityAh, name = '') {
  const fsteps = file.steps.slice();
  const trailing = fsteps.length && fsteps[fsteps.length - 1].type === 'End' ? fsteps.pop() : null;
  // Round away float noise from the A -> C conversion (0.09999999 -> 0.1).
  const tidy = (x) => +x.toPrecision(9);
  const C = (a) => (a != null ? tidy(a / capacityAh) : undefined);
  const capFrac = (ah) => (ah != null ? tidy(ah / capacityAh) : undefined);
  const ids = fsteps.map(() => null);
  const steps = fsteps.map((f, i) => {
    // A mid-file End (the trailing one is already dropped) is where the test
    // stops and is restarted from the next step, e.g. for degassing.
    if (f.type === 'End') {
      const s = makeStep('Pause', { label: 'Stop (End step)', fromEnd: true });
      if (f.keep && Object.keys(f.keep).length) s.keep = f.keep;
      ids[i] = s.id;
      return s;
    }
    const s = makeStep(f.type);
    ids[i] = s.id;
    const si = f.si;
    switch (f.type) {
      case 'Rest':
        s.time = si.time ?? undefined;
        break;
      case 'CC_Chg': case 'CC_DChg':
        // Only Stop_Volt is a CC cutoff. A Volt on a CC step is kept raw (see keep.limit) but not
        // trusted as a cutoff: if BTS ignores it, the step has none, and the checks should say so.
        Object.assign(s, { rate: C(si.curr), volt: si.stopVolt ?? undefined, time: si.time ?? undefined, cap: capFrac(si.capAh) });
        break;
      case 'CV_Chg': case 'CV_DChg': case 'CCCV_Chg': case 'CCCV_DChg':
        Object.assign(s, { rate: C(si.curr), volt: si.volt ?? undefined, stopRate: C(si.stopCurr), time: si.time ?? undefined, cap: capFrac(si.capAh) });
        break;
      case 'Cycle':
        s.count = si.count ?? undefined;
        s.targetIndex = si.startStep != null ? si.startStep - 1 : null;
        break;
      case 'Unknown':
        s.code = f.code;
        s.rawLimit = f.rawLimit;
        break;
      default:
        break;
    }
    if (f.keep && Object.keys(f.keep).length) s.keep = f.keep;
    for (const k of Object.keys(s)) if (s[k] === undefined) delete s[k];
    return s;
  });
  steps.forEach((s) => {
    if (s.type === 'Cycle') {
      s.target = s.targetIndex != null && s.targetIndex >= 0 && s.targetIndex < steps.length ? ids[s.targetIndex] : null;
      delete s.targetIndex;
    }
  });

  // Safety: one global window if every working step agrees, otherwise per step.
  // Loop steps don't run current, so their (often empty) Protect is ignored.
  // The global window is the first working step's, so steps added later are protected.
  const live = fsteps.filter((f) => f.type !== 'End' && f.type !== 'Cycle');
  // The protocol window is the most common one (first wins a tie); steps that
  // differ (e.g. lower protection off while precharging from 0 V) keep their own.
  let first = live[0]?.protect ?? {};
  let best = 0;
  for (const f of live) {
    const n = live.filter((x) => sameSafety(x.protect, f.protect)).length;
    if (n > best) { best = n; first = f.protect; }
  }
  const toSafety = (p) => ({
    vUpper: p.vUpper ?? null,
    vLower: p.vLower ?? null,
    cUpper: p.aUpper != null ? p.aUpper / capacityAh : null,
  });
  const safety = toSafety(first);
  fsteps.forEach((f, i) => {
    // loop steps too: they run no current, but their Protect should survive a round trip
    if (f.type !== 'End' && !sameSafety(f.protect, first)) steps[i].safety = toSafety(f.protect);
  });

  // Record conditions the same way: e.g. pulse steps that record every 0.1 s keep it.
  const rec = live.length ? mostCommon(live.map((f) => f.record ?? {}), sameRecord) : {};
  const toRecord = (r) => ({ time: r.time ?? null, volt: r.volt ?? null, curr: r.curr != null ? r.curr / capacityAh : null });
  fsteps.forEach((f, i) => {
    if (f.type !== 'End' && !sameRecord(f.record ?? {}, rec)) steps[i].record = toRecord(f.record ?? {});
  });
  const fileMeta = { ...(file.meta.fileMeta ?? {}) };
  if (trailing?.keep && Object.keys(trailing.keep).length) fileMeta.endKeep = trailing.keep;
  const out = {
    name: name || file.meta.remark || 'Imported protocol',
    remark: file.meta.remark ?? '',
    creator: file.meta.creator ?? '',
    steps,
    safety,
    record: toRecord(rec),
    fileMeta,
  };
  // Head_Info Start_Step (1-based). A start outside the steps (or on the trailing End)
  // stays a dangling id: the checks report it and the writer writes 1.
  const ss = file.meta.startStep;
  if (Number.isFinite(ss) && ss !== 1) out.startId = ids[ss - 1] ?? 'missing-start';
  return out;
}
