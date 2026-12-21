// Neware .ndax test data (BTS 8): a zip with the step file as run (Step.xml) and binary .ndc tables.
//
// The binary layout follows the NewareNDA project's reader (github.com/Solid-Energy-Systems/NewareNDA),
// for the three-table form with ndc versions 11 and 14:
//   data.ndc          one voltage/current pair per record
//   data_runInfo.ndc  time, capacity and run number for (most) records
//   data_step.ndc     one row per step run: its step number in the file and its status code
// Rows are packed without padding.
// Each file is a 4096-byte header followed by 4096-byte pages with fixed-size rows from byte 132.
// Files are untrusted: sizes are bounded and every offset is checked against the buffer.

const MAX_BYTES = 512 * 1024 * 1024; // unpacked, all needed parts together
const PAGE = 4096;
const FIRST = 132;

// ---------- zip ----------

function zipEntries(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let k = bytes.length - 22; k >= Math.max(0, bytes.length - 22 - 65535); k -= 1) {
    if (dv.getUint32(k, true) === 0x06054b50) { end = k; break; }
  }
  if (end < 0) throw new Error('Not a readable .ndax file (it is not a zip archive).');
  const entries = new Map();
  let at = dv.getUint32(end + 16, true);
  const count = dv.getUint16(end + 10, true);
  for (let n = 0; n < count; n += 1) {
    if (at + 46 > bytes.length || dv.getUint32(at, true) !== 0x02014b50) throw new Error('The .ndax archive is damaged.');
    const nameLen = dv.getUint16(at + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLen));
    const extraLen = dv.getUint16(at + 30, true);
    const e = {
      name, flags: dv.getUint16(at + 8, true), method: dv.getUint16(at + 10, true),
      packed: dv.getUint32(at + 20, true), size: dv.getUint32(at + 24, true), offset: dv.getUint32(at + 42, true),
    };
    // BTS writes zip64 entries: a field of all ones has its real value in extra block 1, in this order.
    const extraEnd = Math.min(at + 46 + nameLen + extraLen, bytes.length);
    for (let x = at + 46 + nameLen; x + 4 <= extraEnd; x += 4 + dv.getUint16(x + 2, true)) {
      if (dv.getUint16(x, true) !== 1) continue;
      let v = x + 4;
      for (const k of ['size', 'packed', 'offset']) {
        if (e[k] !== 0xffffffff || v + 8 > extraEnd) continue;
        e[k] = Number(dv.getBigUint64(v, true));
        v += 8;
      }
    }
    entries.set(name, e);
    at += 46 + nameLen + extraLen + dv.getUint16(at + 32, true);
  }
  return entries;
}

async function unpack(bytes, e) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (e.flags & 1) throw new Error(`${e.name} in the .ndax file is encrypted.`);
  if (e.offset + 30 > bytes.length || dv.getUint32(e.offset, true) !== 0x04034b50) throw new Error('The .ndax archive is damaged.');
  const from = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
  const data = bytes.subarray(from, from + e.packed);
  if (data.length !== e.packed) throw new Error(`The .ndax file is cut short (${e.name}).`);
  if (e.method === 0) return data;
  if (e.method !== 8) throw new Error(`${e.name} in the .ndax file uses an unsupported compression.`);
  const out = new Uint8Array(e.size);
  let n = 0;
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (n + value.length > e.size) throw new Error('size');
      out.set(value, n);
      n += value.length;
    }
  } catch {
    reader.cancel().catch(() => {});
    throw new Error(`${e.name} in the .ndax file could not be unpacked.`);
  }
  if (n !== e.size) throw new Error(`The .ndax file is cut short (${e.name}).`);
  return out;
}

// ---------- ndc tables ----------

function ndc(bytes, name, filetype) {
  const type = bytes[0];
  const version = bytes[2];
  if (type !== filetype || (version !== 11 && version !== 14)) {
    throw new Error(`The measured data is in a format this app can't read yet (${name}: type ${type}, version ${version}).`);
  }
  return { version, dv: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), length: bytes.length };
}

// Calls row(dv, offset) for every whole row; `tail` bytes at the end of a page are not rows.
function eachRow({ dv, length }, rowSize, tail, row) {
  for (let page = PAGE; page < length; page += PAGE) {
    const stop = Math.min(page + PAGE, length) - tail;
    for (let at = page + FIRST; at + rowSize <= stop; at += rowSize) row(dv, at);
  }
}

const rowCount = ({ length }, rowSize, tail) => Math.max(0, Math.ceil((length - PAGE) / PAGE)) * Math.floor((PAGE - FIRST - tail) / rowSize);

function readTables(data, runInfo, step) {
  const d = ndc(data, 'data.ndc', 1);
  const r = ndc(runInfo, 'data_runInfo.ndc', 18);
  const s = ndc(step, 'data_step.ndc', 7);

  // Timing rows, as columns: a long test has millions.
  const [size, tail] = r.version === 11 ? [47, 63] : [55, 59];
  const kq = r.version === 11 ? 1 / 3.6e6 : 1; // to Ah
  const max = rowCount(r, size, tail);
  const info = { n: 0, index: new Int32Array(max), run: new Int32Array(max), time: new Float64Array(max), cap: new Float32Array(max) };
  let lastIndex = 0;
  eachRow(r, size, tail, (dv, at) => {
    const index = dv.getInt32(at + 41, true);
    if (index <= 0) return;
    const k = info.n;
    info.index[k] = index;
    info.run[k] = dv.getInt32(at + 37, true);
    info.time[k] = dv.getUint32(at, true) / 1000;
    info.cap[k] = Math.max(dv.getFloat32(at + 5, true), dv.getFloat32(at + 9, true)) * kq;
    lastIndex = Math.max(lastIndex, index);
    info.n += 1;
  });

  const slots = rowCount(d, 8, 4);
  const volt = new Float32Array(slots);
  const amp = new Float32Array(slots);
  const [kv, ka] = d.version === 11 ? [1e-4, 1e-3] : [1, 1];
  let n = 0;
  let records = 0;
  eachRow(d, 8, 4, (dv, at) => {
    const v = dv.getFloat32(at, true);
    volt[n] = v * kv;
    amp[n] = dv.getFloat32(at + 4, true) * ka;
    n += 1;
    if (v !== 0) records = n; // empty slots only follow the last record; a 0 V record before it is real
  });
  records = Math.min(n, Math.max(records, lastIndex));

  const steps = [];
  eachRow(s, 37, 5, (dv, at) => {
    const stepNo = dv.getInt32(at + 4, true);
    if (stepNo !== 0) steps.push({ step: stepNo, code: dv.getUint8(at + 24) });
  });
  return { volt, amp, records, info, steps };
}

const median = (list) => (list.length ? Float32Array.from(list).sort()[list.length >> 1] : null);

// One summary per step run, in the order they ran (SI units; current signed, + is charge).
// The run number in the timing table is the row in the step table (checked on real data), so a
// run without any timing rows keeps its place and is only marked as having no data.
function summarizeRuns({ volt, amp, records, info, steps }) {
  const spans = new Map(); // run number -> its first and last timing row
  for (let k = 0; k < info.n; k += 1) {
    const g = spans.get(info.run[k]);
    if (!g) spans.set(info.run[k], { first: k, last: k });
    else {
      if (info.index[k] < info.index[g.first]) g.first = k;
      if (info.index[k] > info.index[g.last]) g.last = k;
    }
  }
  let lastRun = 0;
  for (const run of spans.keys()) lastRun = Math.max(lastRun, run);
  const count = Math.max(steps.length, lastRun);
  if (count > steps.length + 1000) throw new Error('The measured data in this .ndax file is damaged (step numbers out of range).');
  const out = [];
  for (let run = 1; run <= count; run += 1) {
    const head = { step: steps[run - 1]?.step ?? null, code: steps[run - 1]?.code ?? null };
    const g = spans.get(run);
    if (!g) { out.push({ ...head, points: 0, duration: null, timed: false, capAh: null, vEnd: null, vMin: null, vMax: null, iMedian: null, iBefore: null, iAbsMax: null, iEnd: null }); continue; }
    const from = info.index[g.first] - 1;
    // Records after the last timed one belong to this run only if no other run follows.
    const timedTo = info.index[g.last];
    const to = Math.min(records, run === lastRun ? records : timedTo);
    const next = spans.get(run + 1);
    let vMin = Infinity; let vMax = -Infinity; let iAbsMax = 0;
    for (let j = from; j < to; j += 1) {
      vMin = Math.min(vMin, volt[j]); vMax = Math.max(vMax, volt[j]); iAbsMax = Math.max(iAbsMax, Math.abs(amp[j]));
    }
    const n = Math.max(0, to - from);
    const iMedian = n ? median(amp.subarray(from, to)) : null;
    // The current while the voltage was still clearly away from where it ended up: the
    // constant-current part of a CC-CV step.
    const before = [];
    for (let j = from; j < to; j += 1) if (iMedian > 0 ? volt[j] < vMax - 0.02 : volt[j] > vMin + 0.02) before.push(amp[j]);
    out.push({
      ...head,
      points: n,
      duration: info.time[g.last],
      // false: the end of the run has no timing, so its duration, capacity and end are not known
      timed: run === lastRun ? timedTo >= records : !!next && info.index[next.first] === timedTo + 1,
      capAh: info.cap[g.last],
      vEnd: n ? volt[to - 1] : null,
      vMin: n ? vMin : null,
      vMax: n ? vMax : null,
      iMedian,
      iBefore: before.length > 2 ? median(before) : null,
      iAbsMax: n ? iAbsMax : null,
      iEnd: n ? amp[to - 1] : null,
    });
  }
  return out;
}

const decodeXml = (b) => { try { return new TextDecoder('gb18030').decode(b); } catch { return new TextDecoder().decode(b); } };

// ArrayBuffer | Uint8Array -> { stepXml, runs, records }
export async function readNdax(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.length < 22) throw new Error('Not a readable .ndax file (it is not a zip archive).');
  const entries = zipEntries(bytes);
  const need = ['Step.xml', 'data.ndc', 'data_runInfo.ndc', 'data_step.ndc'];
  const missing = need.filter((n) => !entries.has(n));
  if (missing.length) throw new Error(`This .ndax file has no ${missing.join(', ')}, so this app can't read it.`);
  if (need.reduce((a, n) => a + entries.get(n).size, 0) > MAX_BYTES) throw new Error('This .ndax file is too large to open here.');
  const [xml, data, runInfo, step] = await Promise.all(need.map((n) => unpack(bytes, entries.get(n))));
  const t = readTables(data, runInfo, step);
  return { stepXml: decodeXml(xml), runs: summarizeRuns(t), records: t.records };
}
