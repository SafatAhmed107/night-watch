'use strict';

const TS_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+06:00$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function validDate(y, mo, d) {
  if (mo < 1 || mo > 12 || d < 1) return false;
  const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return d <= dim;
}

/** Parse a Dhaka timestamp. Returns {epoch (seconds), date 'YYYY-MM-DD', hour} or null. */
function parseTs(s) {
  if (typeof s !== 'string') return null;
  const m = TS_RE.exec(s);
  if (!m) return null;
  const [y, mo, d, h, mi, se] = m.slice(1).map(Number);
  if (!validDate(y, mo, d) || h > 23 || mi > 59 || se > 59) return null;
  const epoch = Date.UTC(y, mo - 1, d, h, mi, se) / 1000 - 6 * 3600;
  return { epoch, date: `${m[1]}-${m[2]}-${m[3]}`, hour: h };
}

function parseDate(s) {
  if (typeof s !== 'string') return null;
  const m = DATE_RE.exec(s);
  if (!m) return null;
  const [y, mo, d] = m.slice(1).map(Number);
  if (!validDate(y, mo, d)) return null;
  return Date.UTC(y, mo - 1, d) / 86400000; // day number
}

function dayNumber(dateStr) {
  return parseDate(dateStr);
}

/** Canonical JSON: sorted keys, so payload comparison is key-order independent. */
function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  const keys = Object.keys(v).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
}

const isInt = (v) => typeof v === 'number' && Number.isInteger(v);
const isStr = (v) => typeof v === 'string';
const isBool = (v) => typeof v === 'boolean';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

module.exports = { parseTs, parseDate, dayNumber, canonical, isInt, isStr, isBool, isObj };
