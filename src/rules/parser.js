'use strict';
// Deterministic (offline) parser for the desk's English (Rule Language §1.7).
// It relies on the published conventions: fixed boundary words, explicit grouping words,
// quoted open-text values, digits for numbers, and the keyword table's meanings.
// parseRuleText returns {when, then} or throws when it is not fully confident.

class ParseError extends Error {}
const bail = (msg) => {
  throw new ParseError(msg);
};

// --------------------------------------------------------------- text prep

function prep(text) {
  const quotes = [];
  let s = text
    .replace(/[“”]/g, '"')
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  s = s.replace(/"([^"]*)"/g, (_, q) => {
    quotes.push(q);
    return ` QQ${quotes.length - 1}QQ `;
  });
  // protect parentheses (e.g. "(transfers, MFS cash-outs, card payments or bill payments)")
  const parens = [];
  s = s.replace(/\(([^()]*)\)/g, (_, p) => {
    parens.push(p);
    return ` PP${parens.length - 1}PP `;
  });
  return { s: s.replace(/\s+/g, ' ').trim(), quotes, parens };
}

// --------------------------------------------------------------- outcome removal

const REASON_RE = '(?:as (?:an? )?(?:account takeover|mule activity|social engineering scam|card testing|dormant reactivation)|with no fraud reason)';
const OUTCOME_RES = [
  new RegExp(`\\b(?:then |and |, )*(?:approve|hold|decline) it(?: for (?:the )?analysts?(?: to review)?)?(?:,? ${REASON_RE})?`, 'gi'),
  new RegExp(`,? ?${REASON_RE}`, 'gi'),
  /,? ?(?:and )?(?:also )?freeze the account/gi,
  /,? ?(?:and )?(?:once (?:that|it|this) matches,? )?(?:then )?(?:don'?t|do not) check any further rules/gi,
  /,? ?(?:and )?(?:then )?keep checking the rest(?: of the rules)?/gi,
];

function conditionPart(s) {
  let c = s;
  for (const re of OUTCOME_RES) c = c.replace(re, ' ');
  c = c
    .replace(/\s+/g, ' ')
    .replace(/(^|[.!]\s*)(?:if|when|whenever)\b/gi, '$1')
    .replace(/\b(?:when|whenever|if)\b\s*(?=(?:two|three|four|five|six|\d+) things|all of|any one of|both|either)/gi, '')
    .replace(/[.!]\s*$/, '')
    .replace(/[.!]\s+/g, ' , ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[,;: ]+|[,;: ]+$/g, '')
    .replace(/^(?:if|when|whenever)\s+/i, '')
    .replace(/\s*,?\s*then$/i, '')
    .trim();
  return c;
}

// --------------------------------------------------------------- structure

const LEAD_JUNK = /^(?:,|;|:|and|also|plus|then|on top of (?:both of |all of |each of )?(?:those|that|these|them|this)|in addition|additionally|as well as that|while|where)\b[\s,:]*/i;

function cleanLead(s) {
  let prev;
  let cur = s.trim();
  do {
    prev = cur;
    cur = cur.replace(LEAD_JUNK, '').trim();
  } while (cur !== prev);
  return cur.replace(/[,;:.\s]+$/, '').trim();
}

const NUMWORDS = '(?:two|three|four|five|six|seven|\\d+)';
const ALL_HEAD = new RegExp(`^(?:all of (?:these|the following)(?: (?:things|conditions))?(?: (?:are true|hold|apply|come together))?|${NUMWORDS} things(?: (?:come together|are (?:all )?true|hold|apply|happen together))?(?: at once)?|(?:${NUMWORDS} conditions(?: (?:are (?:all )?(?:true|met)|hold))?))\\s*[:,]?\\s*`, 'i');
const ANY_HEAD = /^(?:any one of these|any one of the following|any of these|at least one of these|one of these)(?: (?:things|conditions))?(?: (?:is true|holds|applies|happens))?\s*[:,]?\s*/i;

function splitTop(s, sepRe) {
  return s.split(sepRe).map((x) => x.trim()).filter(Boolean);
}

/** Split an enumerated list: "A, B, and C" / "A; B; and C" / "A, B or C". */
function splitList(s) {
  if (s.includes(';')) return splitTop(s, /\s*;\s*(?:and |or )?/i).map(cleanLead);
  const byComma = mergeValueFragments(splitTop(s, /\s*,\s*(?:and |or )?(?!(?:more|less|fewer|longer|older|earlier|null)\b)/i));
  if (byComma.length > 1) return byComma.map(cleanLead);
  return mergeValueFragments(splitTop(s, /\s+(?:and|or)\s+(?=(?:the|this|it|its|their|they|a|an|that|there|no|whether|both|either|it is not)\b)/i)).map(cleanLead);
}

// fragments that are only values belong to the previous leaf (value lists)
function mergeValueFragments(parts) {
  const out = [];
  for (const p of parts) {
    if (out.length && /^(?:(?:and|or) )?(?:QQ\d+QQ|-?\d+|true|false|null|the (?:number|string) \S+)\s*$/i.test(p)) out[out.length - 1] += ', ' + p;
    else out.push(p);
  }
  return out;
}

function parseExpr(s, ctx, depth = 0) {
  if (depth > 12) bail('too deep');
  s = cleanLead(s);
  if (!s) bail('empty expression');

  if (/^all of an empty list of conditions/i.test(s)) return { all: [] };
  if (/^any (?:one )?of an empty list of conditions/i.test(s)) return { any: [] };

  let m = /^it is not the case that\s+/i.exec(s);
  if (m) return { not: parseExpr(s.slice(m[0].length), ctx, depth + 1) };

  m = ALL_HEAD.exec(s);
  if (m) return { all: splitList(s.slice(m[0].length)).map((x) => parseExpr(x, ctx, depth + 1)) };
  m = ANY_HEAD.exec(s);
  if (m) return { any: splitList(s.slice(m[0].length)).map((x) => parseExpr(x, ctx, depth + 1)) };

  m = /^both\s+/i.exec(s);
  if (m) {
    const rest = s.slice(m[0].length);
    const parts = splitBinary(rest, 'and');
    return { all: parts.map((x) => parseExpr(x, ctx, depth + 1)) };
  }
  m = /^either\s+/i.exec(s);
  if (m) {
    const rest = s.slice(m[0].length);
    const parts = splitBinary(rest, 'or');
    return { any: parts.map((x) => parseExpr(x, ctx, depth + 1)) };
  }

  // a top-level conjunction: "A, and B, and <group...>" — groups run to the end
  const parts = splitConjunction(s);
  if (parts.length > 1) return { all: parts.map((x) => parseExpr(x, ctx, depth + 1)) };
  return leaf(s, ctx);
}

/** "A and B" for both / "A or B" for either: split at the separator that leaves two leaves. */
function splitBinary(s, word) {
  const re = new RegExp(`,?\\s+${word}\\s+(?!(?:more|less|fewer|longer|older|earlier|null)\\b)`, 'gi');
  const idx = [];
  let m;
  while ((m = re.exec(s))) idx.push([m.index, m.index + m[0].length]);
  for (const [a, b] of idx) {
    const left = s.slice(0, a);
    const right = s.slice(b);
    if (looksLikeCondition(left) && looksLikeCondition(right)) return [left, right];
  }
  bail(`cannot split binary ${word}`);
}

const GROUP_START = /^(?:both|either|it is not the case that|all of|any one of|any of these|at least one of|(?:two|three|four|five|six|\d+) things)\b/i;

function splitConjunction(s) {
  const out = [];
  let rest = s;
  for (;;) {
    rest = cleanLead(rest);
    if (GROUP_START.test(rest)) {
      out.push(rest);
      break;
    }
    const re = /\s*(?:,\s*(?:and\s+)?|\s+and\s+)(?:also\s+)?(?:on top of (?:both of |all of )?(?:those|that|these)\s*,?\s*)?/gi;
    let m;
    let cut = null;
    while ((m = re.exec(rest))) {
      const left = rest.slice(0, m.index);
      const right = rest.slice(m.index + m[0].length);
      if (looksLikeCondition(left) && (looksLikeCondition(right) || GROUP_START.test(cleanLead(right)))) {
        cut = [left, right];
        break;
      }
    }
    if (!cut) {
      out.push(rest);
      break;
    }
    out.push(cut[0]);
    rest = cut[1];
  }
  return out.filter((x) => cleanLead(x));
}

function looksLikeCondition(s) {
  const t = cleanLead(s);
  if (!t) return false;
  if (GROUP_START.test(t)) return true;
  try {
    leaf(t, { quotes: [], parens: [], probe: true });
    return true;
  } catch {
    return false;
  }
}

// --------------------------------------------------------------- leaves

const ENUMS = {
  'event.customer.segment': [
    [/\bstudents?\b/i, 'STUDENT'], [/\bsalaried\b/i, 'SALARIED'], [/\bbusiness(?:es)?\b/i, 'BUSINESS'],
    [/\belderly\b/i, 'ELDERLY'], [/\bexpat(?:[ _-]famil(?:y|ies))?\b/i, 'EXPAT_FAMILY'], [/\bgeneral\b/i, 'GENERAL'],
  ],
  'event.rail': [[/\bNPSB\b/i, 'NPSB'], [/\bBEFTN\b/i, 'BEFTN'], [/\bRTGS\b/i, 'RTGS'], [/\binternal\b/i, 'INTERNAL']],
  'event.entry_mode': [[/\bonline\b/i, 'ONLINE'], [/\b(?:POS|point of sale|in[- ]store|card present)\b/i, 'POS']],
  'event.verdict': [[/\bfraud\b/i, 'FRAUD'], [/\blegit(?:imate)?\b/i, 'LEGIT']],
  'event.type': [
    [/\bMFS cash-?outs?\b|\bcash-?outs?\b/i, 'MFS_CASHOUT'], [/\btransfers?\b/i, 'TRANSFER'], [/\bcard payments?\b/i, 'CARD_TXN'],
    [/\bbill payments?\b/i, 'BILL_PAY'], [/\bsalary credits?\b/i, 'SALARY_CREDIT'], [/\b(?:incoming )?remittances?\b/i, 'REMITTANCE_IN'],
    [/\blogins?\b/i, 'LOGIN'], [/\bdevice changes?\b/i, 'DEVICE_CHANGE'], [/\bSIM swaps?\b/i, 'SIM_SWAP'],
    [/\bpassword resets?\b/i, 'PASSWORD_RESET'], [/\bbeneficiary adds?\b/i, 'BENEFICIARY_ADD'], [/\banalyst verdicts?\b/i, 'ANALYST_VERDICT'],
  ],
};
const AGE_BANDS = [
  [/\b18(?:\s*(?:-|to)\s*)25\b/, '18-25'], [/\b26(?:\s*(?:-|to)\s*)35\b/, '26-35'], [/\b36(?:\s*(?:-|to)\s*)45\b/, '36-45'],
  [/\b46(?:\s*(?:-|to)\s*)59\b/, '46-59'], [/\b60(?:\+| or (?:more|older|over|above))/, '60+'],
];

/** Parse one value token in context of a fact. */
function parseValue(tok, fact, ctx) {
  let t = tok.trim().replace(/^(?:the value |exactly )/i, '').replace(/[.,;:]+$/, '').trim();
  let m = /^the number (-?\d+)$/i.exec(t);
  if (m) return Number(m[1]);
  m = /^the string QQ(\d+)QQ$/i.exec(t);
  if (m) return ctx.quotes[Number(m[1])];
  m = /^QQ(\d+)QQ$/.exec(t);
  if (m) return ctx.quotes[Number(m[1])];
  if (/^-?\d+(?: (?:taka|tk|minutes?|days?|hours?|percent|%))?$/i.test(t)) return Number(t.match(/-?\d+/)[0]);
  if (/^true$/i.test(t)) return true;
  if (/^false$/i.test(t)) return false;
  if (/^null$/i.test(t)) return null;
  if (fact === 'event.customer.age_band') for (const [re, v] of AGE_BANDS) if (re.test(t)) return v;
  if (ENUMS[fact]) {
    const hits = ENUMS[fact].filter(([re]) => re.test(t));
    if (hits.length === 1) return hits[0][1];
  }
  bail(`value? "${tok}" for ${fact}`);
}

function parseValueList(s, fact, ctx) {
  const t = s.trim().replace(/^(?:these|the following)\s*:?\s*/i, '').replace(/[.;:]+$/, '');
  if (/an empty list/i.test(t)) return [];
  return t
    .split(/\s*,\s*(?:and |or )?|\s+(?:and|or)\s+/i)
    .filter(Boolean)
    .map((x) => parseValue(x, fact, ctx));
}

/**
 * Split a leaf into subject / operator / value text.
 * Returns {subject, op, valueText, num}
 */
function comparator(s) {
  const N = '(-?\\d+)';
  const unit = '(?:\\s*(?:taka|tk|minutes?|days?|times?|percent|%|hours?|(?:outgoing )?payments?|[a-z -]*?))?';
  const pats = [
    ['is_missing', /\s+(?:is|are|was)\s+missing or null\b(.*)$/i],
    ['contains_any', /\s+contains? any of (?:these|the following)(?:,? ignoring case)?\s*:?\s*(.*)$/i],
    ['contains_any', /\s+contains? any of an empty list.*$/i],
    ['not_in', /\s+(?:is|are|was)\s+none of\s+(.*)$/i],
    ['in', /\s+(?:is|are|was)\s+one of\s+(.*)$/i],
    ['neq', /\s+(?:is|are|was)\s+(?:not equal to|something other than)\s+(.*)$/i],
  ];
  for (const [op, re] of pats) {
    const m = re.exec(s);
    if (m) return { subject: s.slice(0, m.index), op, valueText: m[1] === undefined ? '' : m[1], whole: s };
  }
  const numPats = [
    ['gte', new RegExp(`\\b(?:at least|no (?:less|fewer) than)\\s+${N}`, 'i')],
    ['lte', new RegExp(`\\b(?:no more than|at most)\\s+${N}`, 'i')],
    ['gt', new RegExp(`\\bmore than\\s+${N}`, 'i')],
    ['lt', new RegExp(`\\b(?:less|fewer) than\\s+${N}`, 'i')],
    ['gte', new RegExp(`(?<![\\w-])${N}${unit}\\s+or more\\b`, 'i')],
    ['lte', new RegExp(`(?<![\\w-])${N}${unit}\\s+or (?:less|fewer)\\b`, 'i')],
    ['gte', new RegExp(`(?<![\\w-])${N}${unit}\\s+(?:ago\\s+)?or (?:longer|earlier|more)\\b`, 'i')],
    ['lte', new RegExp(`(?<![\\w-])${N}${unit}\\s+ago\\s+or (?:less|fewer)\\b`, 'i')],
  ];
  // a number that belongs to a window ("in the 10 minutes before") is not the compared value
  const scrub0 = s
    .replace(/\b(of|worth|for)\s+(?:at least|no less than)\s+10000(\s*taka)?/gi, '$1 at-least-BIG$2')
    .replace(/\b(of|worth|for)\s+10000(\s*taka)?\s+or more/gi, '$1 BIG$2 or-more')
    .replace(/\b(of|worth|for)\s+(?:at most|no more than)\s+100(\s*taka)?/gi, '$1 at-most-SMALL$2')
    .replace(/\b(of|worth|for)\s+100(\s*taka)?\s+or less/gi, '$1 SMALL$2 or-less');
  const scrub = scrub0.replace(/\b(?:in|within|during|over) the (?:last |past )?\d+ minutes(?: before (?:this|it|the current)(?: one| event| payment)?)?/gi, (x) => x.replace(/\d+/, 'W'));
  for (const [op, re] of numPats) {
    const m = re.exec(scrub);
    if (m) return { subject: scrub.slice(0, m.index) + ' ' + scrub.slice(m.index + m[0].length), op, num: Number(m[1]), whole: s };
  }
  const eqm = /\s+(?:is|are|was|equals|is equal to|is exactly|is set to)\s+(?:equal to\s+)?(.+)$/i.exec(s);
  if (eqm) return { subject: s.slice(0, eqm.index), op: 'eq', valueText: eqm[1], whole: s };
  return null;
}

const has = (s, re) => re.test(s);

/** Identify the keyword a subject phrase means. `w` = window minutes if said. */
function identify(subjRaw, wholeRaw, ctx) {
  const whole = wholeRaw.toLowerCase();
  const parenTxt = (ctx.parens || []).join(' ').toLowerCase();
  const full = whole.replace(/pp(\d+)pp/g, (_, i) => ' ' + ((ctx.parens || [])[Number(i)] || '').toLowerCase() + ' ');
  const wm = /(\d+) minutes before|(?:last|past) (\d+) minutes/.exec(full);
  const w = wm ? Number(wm[1] || wm[2]) : null;
  const four = /transfers?,? (?:mfs )?cash-?outs?,? card payments? (?:or|and) bill payments?|outgoing payments?/.test(full);
  const sameCard = /same card|this card|the card/.test(full);
  const largest = /\b(?:largest|biggest|highest|maximum)\b/.test(full);
  const sum = /\b(?:sum|total|add(?:s|ed)? up|combined|altogether)\b/.test(full);
  const distinct = /\bdifferent\b|distinct/.test(full);
  const including = /including this one|this one included|counting this one|including the current|the current one included|this (?:one|event|payment|transfer) (?:also )?counts/.test(full) && !/not counting this|excluding this|without counting this/.test(full);
  const sinceish = /minutes? ago|minutes (?:since|have passed|passed)|since (?:the|their|this)|how long ago|ago or/.test(full);
  void parenTxt;

  const hit = [];
  const add = (k) => hit.push(k);

  // ---------- history features
  if (/\bsim\b/.test(full) && /swap/.test(full)) add('f.mins_since_sim_swap');
  else if (/password/.test(full) && /reset/.test(full)) add(/method|how .* reset|by what|way/.test(full) ? 'f.last_reset_method' : 'f.mins_since_reset');
  else if (/device change|changed (?:their|the|his|her) device|moved (?:the|their) account|switched (?:to a new )?device|new device/.test(full) && !/same device|this device/.test(full)) {
    add(/new device(?:'s)? (?:id|identifier)|the new device\b|device (?:they|the customer) (?:moved|switched) to/.test(full) && !sinceish ? 'f.new_device' : 'f.mins_since_device_change');
  } else if (/beneficiar|saved (?:this|the) payee|added (?:this|the) payee/.test(full)) add('counterparty.mins_since_beneficiary_add');
  else if (/log ?in|logged in|log-in/.test(full)) {
    const failed = /fail|unsuccessful|wrong/.test(full);
    const success = /success(?:ful(?:ly)?)?\b/.test(full) && !failed;
    if (distinct && /customers|people|persons|users/.test(full)) add(w === 60 ? 'f.dev_people_60m' : 'undefined.dev_people_window');
    else if (/same device|this device|the device/.test(full) && failed && w === 30) add('f.dev_fail_30m');
    else if (distinct && /devices?/.test(full) && w === 60) add('f.devices_60m');
    else if (failed && w !== null) {
      if ([20, 30, 45, 60].includes(w)) add(`f.failed_logins_${w}m`);
      else if (w === 25) add('f.failed_25m');
      else add('undefined.failed_logins_window');
    } else if (failed && sinceish) add('f.mins_since_fail');
    else if (success && sinceish) add('f.mins_since_login');
    else if (/whether the login (?:worked|succeeded)|login (?:worked|succeeded|was successful)/.test(full)) add('event.success');
  }
  if (hit.length) return hit[0];

  if (distinct) {
    if (/agents?/.test(full)) return w === 90 ? 'f.agents_90m' : 'undefined.agents_window';
    if (/(?:customers|people|persons|users)/.test(full)) return w === 60 ? 'f.dev_people_60m' : 'undefined.dev_people_window';
    if (/accounts?|senders|payers/.test(full)) {
      if (w === 15) return 'f.senders_15m';
      if (w === 30) return 'f.cp_senders_30m';
      if (w === 60) return including ? 'f.senders_to_cp_60m' : 'f.payers_60m';
      return 'undefined.senders_window';
    }
    if (/devices?/.test(full)) return w === 60 ? 'f.devices_60m' : 'undefined.devices_window';
  }
  if (/card payments?/.test(full) && sameCard && !four) {
    if (largest) return w === 30 ? 'f.card_max_30m' : w === 120 ? 'f.card_max_120m' : 'undefined.card_max';
    if (/100 taka or less|at most 100|no more than 100|100 or less/.test(full) || /small/.test(full)) return w === 10 ? 'f.small_card_10m' : 'undefined.small_card';
    return { 5: 'f.card_cnt_5m', 10: 'f.card_count_10m', 15: 'f.card_txn_15m', 30: 'f.card_30m' }[w] || 'undefined.card_count';
  }
  if (/cash-?outs?/.test(full) && !four && !/transfers? or (?:mfs )?cash-?outs?/.test(full) && w !== null) {
    if (largest) return w === 45 ? 'f.cash_max_45m' : 'undefined.cash_max';
    if (/same customer|this customer|the customer/.test(full) && w === 60) return 'f.cash_count_60m';
    return w === 10 ? 'f.cashouts_10m' : w === 60 ? 'f.cash_count_60m' : 'undefined.cash_count';
  }
  if (/bill payments?/.test(full) && !four && w !== null) return w === 20 ? 'f.bills_20m' : 'undefined.bills';
  if (/memo/.test(full) && /(?:last|latest|previous|most recent)/.test(full)) {
    return /cash-?out/.test(full) ? 'f.last_out_memo' : 'f.last_memo';
  }
  if (four) {
    if (sinceish && !sum && w === null) return 'f.mins_since_out';
    if (sum) {
      if (w === 30 && including) return 'f.out_sum_30m_inc';
      return [15, 30, 60, 90].includes(w) ? `f.out_sum_${w}m` : 'undefined.out_sum';
    }
    if (w === 60) return 'f.out_cnt_60m';
    return [10, 15, 20, 25, 30].includes(w) ? `f.out_count_${w}m` : 'undefined.out_count';
  }
  if (/transfers?/.test(full) && w !== null) {
    if (/logins?/.test(full) && sum) return w === 60 ? 'f.cust_amt_60m' : 'undefined.cust_amt';
    if (/(?:mfs )?cash-?outs?/.test(full) && /10000|10,000/.test(full)) return w === 60 ? 'f.dev_big_60m' : 'undefined.dev_big';
    if (sum && /never paid|new payees?|first time|not paid before/.test(full)) return w === 90 ? 'f.out_new_sum_90m' : 'undefined.out_new_sum';
    if (largest) return w === 60 ? 'f.tr_max_60m' : 'undefined.tr_max';
  }

  // ---------- built-ins
  if (/could still spend|available balance|account balance|the balance/.test(full)) return 'account.balance';
  if (/\bhour\b/.test(full) && /clock|dhaka|o'?clock|hour (?:of|when)/.test(full)) return 'txn.hour';
  if (/home/.test(full) && /(?:geo|city|district|place|where|made|location)/.test(full) && /usual|home (?:city|district|geo|location|area)|at home|from home/.test(full) && !/home (?:city|district|geo|location) is/.test(full)) return 'txn.geo_is_home';
  if (/percent|%|per cent/.test(full) && /(?:monthly|month)/.test(full)) return 'txn.amount_pct_of_monthly_avg';
  if (/never paid before|has not paid before|hasn't paid before|new payee|first time paying/.test(full)) return 'counterparty.is_new';
  if (/first paid/.test(full) && /days?/.test(full)) return 'counterparty.first_seen_days';
  if (/confirmed/.test(full) && /fraud/.test(full)) return 'counterparty.confirmed_fraud';

  // ---------- event fields (subject phrase only)
  const subj = subjRaw.toLowerCase();
  const table = [
    [/average monthly/, 'event.customer.avg_monthly_out'],
    [/home (?:city|district|geo|location|area)|usual city/, 'event.customer.home_geo'],
    [/segment/, 'event.customer.segment'],
    [/age band|age group|aged/, 'event.customer.age_band'],
    [/account (?:was )?opened|account age|age of the account|days since the (?:customer'?s )?account was opened/, 'event.customer.account_age_days'],
    [/last active|inactive|since .* last activ|dormant for/, 'event.customer.last_active_days'],
    [/customer(?:'s)? (?:id|identifier)|the customer is QQ|customer id/, 'event.customer.id'],
    [/merchant(?:'s)? categor|what the merchant sells|merchant sells/, 'event.merchant.category'],
    [/merchant(?:'s)? country|merchant is (?:based|located)/, 'event.merchant.country'],
    [/merchant(?:'s)? (?:id|identifier)|the merchant\b/, 'event.merchant.id'],
    [/entry mode|how the card was used/, 'event.entry_mode'],
    [/biller|kind of bill|bill(?:'s)? (?:type|category)/, 'event.biller_category'],
    [/salary .*(?:source|paid by|payer)|who paid the salary|source of the salary/, 'event.source'],
    [/remittance .*(?:country|came from)|source country|country (?:it|the remittance) came from/, 'event.source_country'],
    [/payee(?:'s)? bank|counterparty(?:'s)? bank|receiving bank/, 'event.counterparty.bank'],
    [/payee(?:'s)? name|counterparty(?:'s)? name/, 'event.counterparty.name'],
    [/payee(?:'s)? account|counterparty(?:'s)? account/, 'event.counterparty.account_id'],
    [/first.?seen date|date .* first paid/, 'event.counterparty.first_seen'],
    [/beneficiary(?:'s)? (?:account)/, 'event.beneficiary.account_id'],
    [/beneficiary(?:'s)? bank/, 'event.beneficiary.bank'],
    [/beneficiary(?:'s)? name/, 'event.beneficiary.name'],
    [/old device|previous device|device before/, 'event.old_device_id'],
    [/new device|device after/, 'event.new_device_id'],
    [/reset method|method (?:of|used for) the reset|how the password was reset/, 'event.method'],
    [/\bagent\b/, 'event.agent_id'],
    [/\bcard(?:'s)? (?:id|identifier)|the card used|card used\b/, 'event.card_id'],
    [/\bdevice\b/, 'event.device_id'],
    [/\brail\b/, 'event.rail'],
    [/\bmemo\b/, 'event.memo'],
    [/\bverdict\b/, 'event.verdict'],
    [/referenced seq|ref(?:erence)? seq/, 'event.ref_seq'],
    [/event type|kind of event|type of (?:the )?event/, 'event.type'],
    [/\bamount\b/, 'event.amount'],
    [/\b(?:geo|city|district|place|location)\b|where (?:it|the event|this) was made/, 'event.geo'],
    [/customer(?:'s)? account\b|own account|account (?:id|number)/, 'event.account_id'],
  ];
  for (const [re, k] of table) if (re.test(subj)) return k;
  bail(`unknown subject "${subjRaw}"`);
}

function leaf(text, ctx) {
  const s = cleanLead(text);
  // phrasing shortcuts that carry their own comparison
  const low = s.toLowerCase();
  let m;
  // "whether <boolean fact> equals <value>" — the desk's way of naming a boolean fact
  m = /^whether (.+?) (?:equals|is equal to|is) (true|false|null|the number -?\d+|the string QQ\d+QQ)$/i.exec(s);
  if (m) {
    const ph = m[1].toLowerCase();
    const BOOL = [
      [/geo .*home|home geo|made .*home|at home/, 'txn.geo_is_home'],
      [/payee .*(?:new|never paid)|new payee|never paid/, 'counterparty.is_new'],
      [/confirmed|fraudster/, 'counterparty.confirmed_fraud'],
      [/login (?:worked|succeeded|was successful)|log ?in worked/, 'event.success'],
    ];
    const hit = BOOL.find(([re]) => re.test(ph));
    if (hit) return { fact: hit[1], op: 'eq', value: parseValue(m[2], hit[1], ctx) };
  }
  if (/\b(?:card was used|used the card|card (?:payment )?was made|it was made|paid|it'?s made) online\b/.test(low) && !/not|one of|none of/.test(low)) {
    return { fact: 'event.entry_mode', op: 'eq', value: 'ONLINE' };
  }
  if (/\b(?:card was used|used the card|paid|made) (?:at a point of sale|in person|in a shop|at a pos terminal)\b/.test(low) && !/not|one of|none of/.test(low)) {
    return { fact: 'event.entry_mode', op: 'eq', value: 'POS' };
  }
  if (/^(?:it'?s|it is|this is|the event is) (?:an? )?(transfer|mfs cash-?out|cash-?out|card payment|bill payment|login|salary credit|incoming remittance)\b/.test(low) && !/never paid|new payee|payee (?:they|this customer)/.test(low)) {
    m = /^(?:it'?s|it is|this is|the event is) (?:an? )?([a-z -]+)/.exec(low);
    return { fact: 'event.type', op: 'eq', value: parseValue(m[1], 'event.type', ctx) };
  }
  if (/(?:a |to a )?payee (?:they|this customer|the customer) (?:have|has) never paid(?: before)?|never paid (?:this payee|them) before|to a new payee/.test(low)) {
    return { fact: 'counterparty.is_new', op: 'eq', value: true };
  }
  if (/payee (?:they|this customer|the customer) (?:have|has) (?:already )?paid before|a payee they know|not a new payee/.test(low)) {
    return { fact: 'counterparty.is_new', op: 'eq', value: false };
  }
  if (/(?:payee|counterparty) (?:has been|was|is) confirmed (?:by the (?:bank'?s )?analysts )?as a fraudster|confirmed fraudster/.test(low)) {
    const neg = /not been|isn'?t|is not|wasn'?t|\bis false$/.test(low);
    return { fact: 'counterparty.confirmed_fraud', op: 'eq', value: !neg };
  }
  m = /\b(?:aged?|age band is|in the age band)\s+(18(?:\s*(?:-|to)\s*)25|26(?:\s*(?:-|to)\s*)35|36(?:\s*(?:-|to)\s*)45|46(?:\s*(?:-|to)\s*)59|60\+|60 or (?:more|older|over|above))/i.exec(s);
  if (m && !/\b(?:one|none) of\b|not equal|other than/i.test(s)) {
    return { fact: 'event.customer.age_band', op: 'eq', value: parseValue(m[1], 'event.customer.age_band', ctx) };
  }
  if (/(?:sent|made|paid|it'?s sent|goes|went|going) (?:by|over|via|through|on) (?:the )?(npsb|beftn|rtgs|internal)\b/.test(low) && !/\bis (?:one|none) of\b/.test(low)) {
    const r = /(npsb|beftn|rtgs|internal)/.exec(low)[1].toUpperCase();
    return { fact: 'event.rail', op: 'eq', value: r };
  }
  if (/^(?:the )?(?:customer|account holder) is (?:an? )?(student|salaried|business|elderly|expat family|general)\b/.test(low) || /^(?:it'?s|this is) (?:an? )?(student|salaried|business|elderly|expat family) customer/.test(low)) {
    const v = parseValue(/(student|salaried|business|elderly|expat family|general)/.exec(low)[1], 'event.customer.segment', ctx);
    return { fact: 'event.customer.segment', op: 'eq', value: v };
  }
  if (/(?:geo|place|city|location|where .* made)\b.*\b(?:is|was) (?:exactly )?(?:the|their) (?:customer'?s )?(?:usual|home)|made (?:from|in|at) (?:their|the customer'?s) (?:usual |home )(?:city|district|place|geo)?|is at home\b/.test(low) && !/not|other than/.test(low)) {
    return { fact: 'txn.geo_is_home', op: 'eq', value: true };
  }
  if (/(?:made|is|was) (?:from |in )?(?:somewhere )?(?:outside|away from|other than|not (?:from |in )?)\s*(?:their|the customer'?s) (?:usual|home)/.test(low)) {
    return { fact: 'txn.geo_is_home', op: 'eq', value: false };
  }

  const c = comparator(s);
  if (!c) bail(`no comparator in "${s}"`);
  let fact;
  try {
    fact = identify(c.subject, s, ctx);
  } catch (e) {
    if (!ctx.lenient) throw e;
    fact = 'undefined.unrecognised';
  }
  if (c.op === 'is_missing') return { fact, op: 'is_missing', value: null };
  if (c.num !== undefined) return { fact, op: c.op, value: c.num };
  if (c.op === 'in' || c.op === 'not_in' || c.op === 'contains_any') {
    if (ctx.probe) return { fact, op: c.op, value: [] };
    const vt = c.valueText || '';
    const vals = /an empty list/i.test(vt) || /empty list/i.test(c.whole) ? [] : parseValueList(vt, fact, ctx);
    return { fact, op: c.op, value: vals };
  }
  if (ctx.probe) return { fact, op: c.op, value: null };
  const vt = c.valueText.replace(/\s*,?\s*(?:then|and then)$/i, '').trim();
  if (/^(?:true|false)\b/i.test(vt) && typeof true) return { fact, op: c.op, value: /^true/i.test(vt) };
  return { fact, op: c.op, value: parseValue(vt, fact, ctx) };
}

// --------------------------------------------------------------- entry

function parseRuleText(text, opts = {}) {
  const ctx = prep(text);
  ctx.lenient = !!opts.lenient;
  const cond = conditionPart(ctx.s);
  if (!cond) bail('no condition');
  const when = parseExpr(cond, ctx);
  return { when };
}

module.exports = { parseRuleText, ParseError, _internals: { prep, conditionPart, comparator, identify, leaf } };
