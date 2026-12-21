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

const MAX_BYTES = 1024 * 1024 * 1024; // unpacked, all needed parts together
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

function readTables(data, runInfo, step) {
  const d = ndc(data, 'data.ndc', 1);
  const r = ndc(runInfo, 'data_runInfo.ndc', 18);
  const s = ndc(step, 'data_step.ndc', 7);
  const volt = [];
  const amp = [];
  const [kv, ka] = d.version === 11 ? [1e-4, 1e-3] : [1, 1];
  eachRow(d, 8, 4, (dv, at) => {
    const v = dv.getFloat32(at, true);
    if (v !== 0) { volt.push(v * kv); amp.push(dv.getFloat32(at + 4, true) * ka); }
  });
  const kq = r.version === 11 ? 1 / 3.6e6 : 1; // to Ah
  const info = [];
  eachRow(r, r.version === 11 ? 47 : 55, r.version === 11 ? 63 : 59, (dv, at) => {
    const index = dv.getInt32(at + 41, true);
    if (index <= 0) return;
    info.push({
      index,
      run: dv.getInt32(at + 37, true),
      time: dv.getInt32(at, true) / 1000,
      cap: Math.max(dv.getFloat32(at + 5, true), dv.getFloat32(at + 9, true)) * kq,
      stamp: dv.getInt32(at + 33, true),
    });
  });
  const steps = [];
  eachRow(s, 37, 5, (dv, at) => {
    const stepNo = dv.getInt32(at + 4, true);
    if (stepNo !== 0) steps.push({ step: stepNo, code: dv.getUint8(at + 24) });
  });
  return { volt, amp, info, steps };
}

// One summary per step run, in the order they ran (SI units; current signed, + is charge).
function summarizeRuns({ volt, amp, info, steps }) {
  info.sort((a, b) => a.index - b.index);
  const groups = [];
  for (const x of info) {
    const g = groups[groups.length - 1];
    if (g && g.run === x.run) g.rows.push(x); else groups.push({ run: x.run, rows: [x] });
  }
  return groups.map((g, k) => {
    const first = g.rows[0].index;
    const last = k + 1 < groups.length ? groups[k + 1].rows[0].index - 1 : volt.length;
    const lastRow = g.rows[g.rows.length - 1];
    let vMin = Infinity; let vMax = -Infinity; let iAbsMax = 0;
    const amps = [];
    for (let j = first - 1; j < Math.min(last, volt.length); j += 1) {
      vMin = Math.min(vMin, volt[j]); vMax = Math.max(vMax, volt[j]); iAbsMax = Math.max(iAbsMax, Math.abs(amp[j]));
      amps.push(amp[j]);
    }
    const n = amps.length;
    const iEnd = n ? amps[n - 1] : null;
    amps.sort((a, b) => a - b);
    return {
      step: steps[k]?.step ?? null,
      code: steps[k]?.code ?? null,
      points: n,
      duration: lastRow.time,
      // records after the last timed one: the time and capacity are then a little too low
      timed: lastRow.index >= last,
      capAh: lastRow.cap,
      vStart: n ? volt[first - 1] : null,
      vEnd: n ? volt[Math.min(last, volt.length) - 1] : null,
      vMin: n ? vMin : null,
      vMax: n ? vMax : null,
      iMedian: n ? amps[n >> 1] : null,
      iAbsMax: n ? iAbsMax : null,
      iEnd,
      startedAt: lastRow.stamp > 0 ? lastRow.stamp - lastRow.time : null,
    };
  });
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
  return { stepXml: decodeXml(xml), runs: summarizeRuns(t), records: t.volt.length };
}
