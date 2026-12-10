'use strict';
// Fact resolution: event fields, built-in facts and history features (Rule Language §1.5–1.6).

const { FEATURES, EVENT_FIELDS } = require('./rules/keywords');
const { parseTs, dayNumber } = require('./util');
const { MONEY_OUT } = require('./validate');

const EVENT_FIELD_SET = new Set(EVENT_FIELDS);

function getPath(obj, path) {
  let cur = obj;
  for (const p of path.split('.')) {
    if (cur === null || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, p)) return undefined;
    cur = cur[p];
  }
  return cur;
}

const KEY_PATH = {
  account: 'account_id',
  customer: 'customer.id',
  card: 'card_id',
  device: 'device_id',
  payee: 'counterparty.account_id',
};

const present = (v) => v !== undefined && v !== null;
const typedKey = (v) => typeof v + ':' + JSON.stringify(v);

/**
 * Compute one feature for the current event.
 * history: array of {ev, t} of earlier processed events in seq order (t = epoch seconds).
 */
function computeFeature(name, ev, t, history) {
  const def = FEATURES[name];
  if (!def) return null;
  const keyPath = KEY_PATH[def.key];
  const keyVal = getPath(ev, keyPath);
  if (!present(keyVal)) return null;
  const kTyped = typedKey(keyVal);
  const lo = def.window === null ? -Infinity : t - def.window * 60;

  const qualifies = (e, et) => {
    if (!def.types.includes(e.type)) return false;
    if (et < lo || et > t) return false;
    const kv = getPath(e, keyPath);
    if (!present(kv) || typedKey(kv) !== kTyped) return false;
    if (def.filter && !def.filter(e)) return false;
    return true;
  };

  const items = [];
  for (const h of history) if (qualifies(h.ev, h.t)) items.push(h);
  if (def.inc && qualifies(ev, t)) items.push({ ev, t });

  switch (def.agg) {
    case 'count':
      return items.length;
    case 'sum': {
      let s = 0;
      for (const it of items) {
        const v = getPath(it.ev, def.field);
        if (typeof v === 'number') s += v;
      }
      return s;
    }
    case 'max': {
      let m = null;
      for (const it of items) {
        const v = getPath(it.ev, def.field);
        if (typeof v === 'number' && (m === null || v > m)) m = v;
      }
      return m;
    }
    case 'distinct': {
      const set = new Set();
      for (const it of items) {
        const v = getPath(it.ev, def.field);
        if (present(v)) set.add(typedKey(v));
      }
      return set.size;
    }
    case 'last': {
      if (!items.length) return null;
      const v = getPath(items[items.length - 1].ev, def.field);
      return present(v) ? v : null;
    }
    case 'since': {
      if (!items.length) return null;
      return Math.floor((t - items[items.length - 1].t) / 60);
    }
    default:
      return null;
  }
}

/**
 * Build a fact resolver for one event. ctx: {ev, t, history, night}
 * Returns function(keyword) -> value or null (missing).
 */
function makeResolver(ctx) {
  const { ev, t, history, night } = ctx;
  const cache = new Map();
  const isOut = MONEY_OUT.has(ev.type);
  const isTransfer = ev.type === 'TRANSFER';

  const builtin = (k) => {
    switch (k) {
      case 'account.balance':
        return isOut ? night.available(ev.account_id) : null;
      case 'txn.hour':
        return isOut ? parseTs(ev.ts).hour : null;
      case 'txn.geo_is_home':
        if (!isOut || !present(ev.geo)) return null;
        return ev.geo === ev.customer.home_geo;
      case 'txn.amount_pct_of_monthly_avg':
        if (!isOut) return null;
        return Math.floor((ev.amount * 100) / Math.max(1, ev.customer.avg_monthly_out));
      case 'counterparty.is_new':
        return isTransfer ? ev.counterparty.first_seen === null : null;
      case 'counterparty.first_seen_days': {
        if (!isTransfer || ev.counterparty.first_seen === null) return null;
        return dayNumber(parseTs(ev.ts).date) - dayNumber(ev.counterparty.first_seen);
      }
      case 'counterparty.confirmed_fraud':
        return isTransfer ? night.confirmedFraud.has(typedKey(ev.counterparty.account_id)) : null;
      case 'counterparty.mins_since_beneficiary_add': {
        if (!isTransfer) return null;
        const payee = ev.counterparty.account_id;
        for (let i = history.length - 1; i >= 0; i--) {
          const h = history[i].ev;
          if (
            h.type === 'BENEFICIARY_ADD' &&
            h.customer && h.customer.id === ev.customer.id &&
            h.beneficiary && h.beneficiary.account_id === payee
          ) {
            return Math.floor((t - history[i].t) / 60);
          }
        }
        return null;
      }
      default:
        return undefined; // not a builtin
    }
  };

  return function resolve(k) {
    if (cache.has(k)) return cache.get(k);
    let v = null;
    if (k.startsWith('event.')) {
      if (EVENT_FIELD_SET.has(k)) {
        const r = getPath(ev, k.slice(6));
        v = present(r) ? r : null;
      }
    } else if (k.startsWith('f.')) {
      v = computeFeature(k, ev, t, history);
    } else {
      const b = builtin(k);
      v = b === undefined ? null : b;
    }
    cache.set(k, v);
    return v;
  };
}

module.exports = { makeResolver, computeFeature, getPath, typedKey };
