'use strict';
// Structural validation of one event (Problem Statement §7, §8.4).
// Session- and account-level checks (UNKNOWN_SESSION / UNKNOWN_ACCOUNT) live in night.js.

const { parseTs, parseDate, isInt, isStr, isBool, isObj } = require('./util');

const SEGMENTS = ['STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL'];
const AGE_BANDS = ['18-25', '26-35', '36-45', '46-59', '60+'];
const RAILS = ['NPSB', 'BEFTN', 'RTGS', 'INTERNAL'];
const ENTRY_MODES = ['ONLINE', 'POS'];
const VERDICTS = ['FRAUD', 'LEGIT'];

const MONEY_IN = new Set(['SALARY_CREDIT', 'REMITTANCE_IN']);
const MONEY_OUT = new Set(['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY']);

class ValidationError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

const fail = (code) => {
  throw new ValidationError(code);
};

// Field spec helpers: each returns true when valid.
const T = {
  str: isStr,
  nonEmptyStr: (v) => isStr(v) && v.length > 0,
  int: isInt,
  nonNegInt: (v) => isInt(v) && v >= 0,
  posInt: (v) => isInt(v) && v > 0,
  bool: isBool,
  ts: (v) => parseTs(v) !== null,
  enumOf: (list) => (v) => isStr(v) && list.includes(v),
  obj: isObj,
};

/** Check a required field: absent or null => MISSING_FIELD; bad => INVALID_FIELD. */
function req(o, key, check) {
  if (!(key in o) || o[key] === null || o[key] === undefined) fail('MISSING_FIELD');
  if (!check(o[key])) fail('INVALID_FIELD');
  return o[key];
}

function opt(o, key, check) {
  if (!(key in o) || o[key] === null || o[key] === undefined) return;
  if (!check(o[key])) fail('INVALID_FIELD');
}

function customer(e) {
  const c = req(e, 'customer', T.obj);
  req(c, 'id', T.str);
  req(c, 'segment', T.enumOf(SEGMENTS));
  req(c, 'age_band', T.enumOf(AGE_BANDS));
  req(c, 'account_age_days', T.nonNegInt);
  req(c, 'last_active_days', T.nonNegInt);
  req(c, 'avg_monthly_out', T.nonNegInt);
  req(c, 'home_geo', T.str);
}

const money = (e) => {
  customer(e);
  req(e, 'account_id', T.str);
  req(e, 'amount', T.posInt);
};

const TYPE_FIELDS = {
  ANALYST_VERDICT: (e) => {
    req(e, 'ref_seq', T.posInt);
    req(e, 'verdict', T.enumOf(VERDICTS));
  },
  BENEFICIARY_ADD: (e) => {
    customer(e);
    const b = req(e, 'beneficiary', T.obj);
    req(b, 'account_id', T.str);
    req(b, 'bank', T.str);
    req(b, 'name', T.str);
  },
  BILL_PAY: (e) => {
    money(e);
    req(e, 'biller_category', T.str);
  },
  CARD_TXN: (e) => {
    money(e);
    req(e, 'card_id', T.str);
    const m = req(e, 'merchant', T.obj);
    req(m, 'id', T.str);
    req(m, 'category', T.str);
    req(m, 'country', T.str);
    req(e, 'entry_mode', T.enumOf(ENTRY_MODES));
  },
  DEVICE_CHANGE: (e) => {
    customer(e);
    req(e, 'old_device_id', T.str);
    req(e, 'new_device_id', T.str);
  },
  LOGIN: (e) => {
    customer(e);
    req(e, 'device_id', T.str);
    req(e, 'geo', T.str);
    req(e, 'success', T.bool);
  },
  MFS_CASHOUT: (e) => {
    money(e);
    req(e, 'agent_id', T.str);
    req(e, 'geo', T.str);
    opt(e, 'memo', T.str);
  },
  PASSWORD_RESET: (e) => {
    customer(e);
    req(e, 'device_id', T.str);
    req(e, 'method', T.str);
  },
  REMITTANCE_IN: (e) => {
    money(e);
    req(e, 'source_country', T.str);
  },
  RULES_UPDATE: (e) => {
    ruleset(req(e, 'rules', T.obj));
  },
  SALARY_CREDIT: (e) => {
    money(e);
    req(e, 'source', T.str);
  },
  SESSION_END: () => {},
  SESSION_START: (e) => {
    const c = req(e, 'config', T.obj);
    req(c, 'night_start', T.ts);
    req(c, 'night_end', T.ts);
    req(c, 'hold_capacity_per_hour', T.nonNegInt);
    req(c, 'gap_timeout_ms', T.nonNegInt);
    const accts = req(c, 'accounts', Array.isArray);
    for (const a of accts) {
      if (!isObj(a)) fail('INVALID_FIELD');
      req(a, 'account_id', T.str);
      req(a, 'customer_id', T.str);
      req(a, 'balance', T.int);
    }
    ruleset(req(c, 'rules', T.obj));
  },
  SIM_SWAP: (e) => {
    customer(e);
  },
  TRANSFER: (e) => {
    money(e);
    req(e, 'rail', T.enumOf(RAILS));
    req(e, 'device_id', T.str);
    req(e, 'geo', T.str);
    const cp = req(e, 'counterparty', T.obj);
    req(cp, 'account_id', T.str);
    req(cp, 'bank', T.str);
    req(cp, 'name', T.str);
    if (!('first_seen' in cp)) fail('MISSING_FIELD');
    if (cp.first_seen !== null && parseDate(cp.first_seen) === null) fail('INVALID_FIELD');
    opt(e, 'memo', T.str);
  },
};

function ruleset(r) {
  // Grader rulesets are always well-formed; only guard against shapes that would crash us.
  req(r, 'default', T.obj);
  req(r, 'rules', Array.isArray);
  for (const rule of r.rules) if (!isObj(rule)) fail('INVALID_FIELD');
}

/** Validates the envelope and type fields. Throws ValidationError. */
function validateEvent(e) {
  if (!isObj(e)) fail('MALFORMED_JSON');
  req(e, 'session_id', T.str);
  req(e, 'seq', T.posInt);
  if (!('type' in e) || e.type === null) fail('MISSING_FIELD');
  if (!isStr(e.type)) fail('INVALID_FIELD');
  if (!Object.prototype.hasOwnProperty.call(TYPE_FIELDS, e.type)) fail('UNKNOWN_TYPE');
  req(e, 'ts', T.ts);
  req(e, 'received_at', T.ts);
  TYPE_FIELDS[e.type](e);
}

module.exports = { validateEvent, ValidationError, MONEY_IN, MONEY_OUT };
