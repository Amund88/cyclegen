export function fmtDuration(seconds, { precise = false, parts: maxParts = 2 } = {}) {
  if (seconds == null || !Number.isFinite(seconds)) return '—';
  const s = Math.max(0, seconds);
  if (s < 1) return precise ? `${s.toFixed(2)}s` : '0s';
  if (s < 60) return precise && s < 10 ? `${s.toFixed(1)}s` : `${Math.round(s)}s`;
  const units = [['d', 86400], ['h', 3600], ['m', 60], ['s', 1]];
  const parts = [];
  let rest = Math.round(s);
  for (const [u, n] of units) {
    if (rest >= n) {
      parts.push(`${Math.floor(rest / n)}${u}`);
      rest %= n;
    }
    if (parts.length === maxParts) break;
  }
  return parts.join(' ');
}

// A time limit exactly as the file holds it (whole ms), in a form parseDuration reads back.
export function exactDuration(seconds) {
  let ms = Math.round(seconds * 1000);
  const parts = [];
  for (const [u, n] of [['d', 86400000], ['h', 3600000], ['m', 60000]]) {
    if (ms >= n) { parts.push(`${Math.floor(ms / n)}${u}`); ms %= n; }
  }
  if (ms > 0) parts.push(`${ms / 1000}s`);
  return parts.join(' ') || `${seconds}s`;
}

// A voltage with at least `min` decimals, and more only when it has them (the file holds 0.1 mV).
export const voltText = (v, min) => { const r = +v.toFixed(4); return r === +r.toFixed(min) ? r.toFixed(min) : String(r); };

// Accepts "1h30m", "90m", "45 s", "2d", "1:30:00" (h:m:s) or plain seconds.
// "1:30" is rejected: it reads as 1 h 30 min to some and 1 min 30 s to others.
export function parseDuration(text) {
  if (text == null) return null;
  if (thousandsComma(text)) return NaN;
  const str = String(text).trim().toLowerCase().replace(/(\d),(\d)/g, '$1.$2');
  if (str === '') return null;
  if (/^\d+(\.\d+)?$/.test(str)) return parseFloat(str);
  if (/^\d+:\d{1,2}(\.\d+)?$/.test(str)) return NaN;
  if (/^\d+(:\d{1,2}){2}(\.\d+)?$/.test(str)) {
    const parts = str.split(':').map(Number);
    return parts.reduce((acc, p) => acc * 60 + p, 0);
  }
  const re = /(\d+(?:\.\d+)?)\s*(d|h|m|s)(?:(?<=d)ays?|(?<=h)(?:ours?|rs?)|(?<=m)in(?:utes?|s)?|(?<=s)ec(?:onds?|s)?)?(?![a-z])/g;
  const scale = { d: 86400, h: 3600, m: 60, s: 1 };
  let total = 0;
  let consumed = '';
  let match;
  while ((match = re.exec(str))) {
    total += parseFloat(match[1]) * scale[match[2]];
    consumed += match[0];
  }
  if (consumed.replace(/\s/g, '') !== str.replace(/\s/g, '')) return NaN;
  return total;
}

export function fmtRate(c) {
  if (c == null || !Number.isFinite(c)) return '—';
  const a = Math.abs(c);
  // C/20 reads better than 0.05C for small rates
  if (a > 0 && a < 1) {
    const inv = 1 / a;
    if (Math.abs(inv - Math.round(inv)) < 1e-6 && Math.round(inv) <= 100) return `C/${Math.round(inv)}`;
  }
  return `${a < 0.01 ? +a.toPrecision(3) : +a.toFixed(3)}C`;
}

export function fmtWatts(w) {
  if (!Number.isFinite(w)) return '—';
  return w >= 1 ? `${+w.toPrecision(4)} W` : `${+(w * 1000).toPrecision(4)} mW`;
}

export function fmtAmps(a) {
  if (a == null || !Number.isFinite(a)) return '—';
  const m = Math.abs(+a.toPrecision(6)); // 0.999999999 A (C/3 of 3 Ah after a round trip) is 1 A
  const mA = a * 1000;
  // small cells: 0.02 mA must not read as 0 mA
  if (m < 1) return `${m < 0.01 ? +mA.toPrecision(3) : +mA.toFixed(1)} mA`;
  return `${+a.toFixed(3)} A`;
}

export function fmtVolt(v) {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${v.toFixed(3)} V`;
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

// Text for a Neware file, which is declared GB2312 but saved by the browser as UTF-8,
// so it must be plain ASCII: Latin letters lose their accents (ø -> o, æ -> ae) and anything
// else is left for the writer to turn into an XML character reference.
const LATIN = {
  ø: 'o', Ø: 'O', æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', ß: 'ss', đ: 'd', Đ: 'D', ł: 'l', Ł: 'L', þ: 'th', Þ: 'Th', ð: 'd', Ð: 'D',
  '–': '-', '—': '-', '‘': "'", '’': "'", '“': '"', '”': '"', '×': 'x', '·': '-', '…': '...', 'µ': 'u', '°': 'deg', '±': '+/-', '\u00a0': ' ',
};
export function toAscii(s) {
  return String(s ?? '')
    .replace(/[\u00c0-\u024f]/g, (c) => LATIN[c] ?? c.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))
    .replace(/[^\x00-\x7e]/g, (c) => LATIN[c] ?? c);
}

// "1,500" with a unit such as mA or s: 1.5 or 1500? A comma is a decimal comma here, but with
// exactly three digits after it (and not 0,xyz) it is as likely a thousands separator: refused.
export const thousandsComma = (text) => /(^|[^\d.,])[1-9]\d{0,2},\d{3}(?!\d)/.test(String(text ?? ''));

// A typed number; a decimal comma (0,5) is read as a point. Empty or junk -> NaN.
export function toNum(text) {
  const t = String(text ?? '').trim().replace(',', '.');
  return t === '' ? NaN : Number(t);
}
