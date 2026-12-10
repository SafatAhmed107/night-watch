'use strict';
// Condition evaluation and ruleset execution (Rule Language §1.3–1.4).

const { ALL_KEYWORDS } = require('./keywords');

const SEVERITY = { APPROVE: 0, HOLD: 1, DECLINE: 2 };

function jtype(v) {
  if (v === null || v === undefined) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v; // number | string | boolean | object
}

function sameTypeEq(a, b) {
  const ta = jtype(a);
  if (ta !== jtype(b)) return false;
  if (ta === 'number' || ta === 'string' || ta === 'boolean') return a === b;
  return false;
}

const norm = (s) => s.normalize('NFC').toLowerCase();

function leaf(fact, op, value, resolve) {
  const v = ALL_KEYWORDS.has(fact) ? resolve(fact) : null;
  const missing = v === null || v === undefined;
  if (op === 'is_missing') return missing;
  if (missing) return false;
  switch (op) {
    case 'eq':
      return sameTypeEq(v, value);
    case 'neq':
      return jtype(v) === jtype(value) && (jtype(v) === 'number' || jtype(v) === 'string' || jtype(v) === 'boolean') && v !== value;
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (typeof v !== 'number' || typeof value !== 'number') return false;
      if (op === 'gt') return v > value;
      if (op === 'gte') return v >= value;
      if (op === 'lt') return v < value;
      return v <= value;
    }
    case 'in':
      if (!Array.isArray(value)) return false;
      return value.some((x) => sameTypeEq(v, x));
    case 'not_in':
      if (!Array.isArray(value)) return false;
      return !value.some((x) => sameTypeEq(v, x));
    case 'contains_any': {
      if (typeof v !== 'string' || !Array.isArray(value)) return false;
      const hay = norm(v);
      return value.some((x) => typeof x === 'string' && hay.includes(norm(x)));
    }
    default:
      return false;
  }
}

function evalCond(c, resolve) {
  if (!c || typeof c !== 'object') return false;
  if (Array.isArray(c.all)) return c.all.every((x) => evalCond(x, resolve));
  if (Array.isArray(c.any)) return c.any.some((x) => evalCond(x, resolve));
  if ('not' in c) return !evalCond(c.not, resolve);
  if (typeof c.fact === 'string') return leaf(c.fact, c.op, c.value, resolve);
  return false;
}

/** Every keyword-table fact (excluding event.*) a condition reads. */
function collectFacts(c, out) {
  if (!c || typeof c !== 'object') return out;
  if (Array.isArray(c.all)) c.all.forEach((x) => collectFacts(x, out));
  else if (Array.isArray(c.any)) c.any.forEach((x) => collectFacts(x, out));
  else if ('not' in c) collectFacts(c.not, out);
  else if (typeof c.fact === 'string' && !c.fact.startsWith('event.') && ALL_KEYWORDS.has(c.fact)) out.add(c.fact);
  return out;
}

/**
 * compiled ruleset: {default:{decision,reason}, rules:[{id, priority, enabled, when, then:{decision,reason,freeze}, stop}]}
 * Returns {decision, reason_codes, matched_rules, freeze, facts}
 */
function runRuleset(rs, resolve) {
  const rules = rs.rules
    .filter((r) => r.enabled === true)
    .sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // facts: everything an enabled rule reads, computed for this event
  const factNames = new Set();
  for (const r of rules) collectFacts(r.when, factNames);
  const facts = {};
  for (const f of factNames) {
    const v = resolve(f);
    facts[f] = v === undefined ? null : v;
  }

  const matched = [];
  for (const r of rules) {
    if (evalCond(r.when, resolve)) {
      matched.push(r);
      if (r.stop) break;
    }
  }

  if (!matched.length) {
    return {
      decision: rs.default.decision,
      reason_codes: [rs.default.reason || 'NONE'],
      matched_rules: [],
      freeze: false,
      facts,
    };
  }

  // Combination of several matched rules: the most severe decision wins.
  let decision = 'APPROVE';
  for (const r of matched) if (SEVERITY[r.then.decision] > SEVERITY[decision]) decision = r.then.decision;
  const reasons = [];
  for (const r of matched) {
    const rc = r.then.reason || 'NONE';
    if (rc !== 'NONE' && !reasons.includes(rc)) reasons.push(rc);
  }
  const freeze = matched.some((r) => r.then.decision === 'DECLINE' && r.then.freeze === true);
  return {
    decision,
    reason_codes: reasons.length ? reasons : ['NONE'],
    matched_rules: matched.map((r) => r.id),
    freeze,
    facts,
  };
}

module.exports = { evalCond, runRuleset, collectFacts };
