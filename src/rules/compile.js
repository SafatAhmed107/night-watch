'use strict';
// English rule text -> exact compiled rule (Rule Language §1).
//
// Strategy:
//   * outcome (decision / reason / freeze / stop) is extracted deterministically: the desk
//     always uses the fixed words of Rule Language §1.7;
//   * the condition is translated by Claude, using the official language reference and
//     keyword table as context; two translations run in parallel and a third breaks ties;
//   * every result is validated and cached by rule text, so repeated texts compile instantly.

const fs = require('fs');
const path = require('path');
const { ALL_KEYWORDS } = require('./keywords');
const { canonical } = require('../util');
const { parseRuleText } = require('./parser');

const REFERENCE = fs.readFileSync(path.join(__dirname, 'reference.txt'), 'utf8');
const MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';
const LLM_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS) || 4000;

// Translator provider: Claude if an Anthropic key is set, else DeepSeek if its key is set,
// else none (offline parser only).
const DEEPSEEK_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '') + '/chat/completions';
const DEEPSEEK_MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-chat';

function provider() {
  if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) return 'claude';
  if (process.env.DEEPSEEK_API_KEY) return 'deepseek';
  return null;
}

let client = null;
function getClient() {
  if (client) return client;
  const Anthropic = require('@anthropic-ai/sdk');
  const Ctor = Anthropic.default || Anthropic;
  client = new Ctor({ maxRetries: 1, timeout: LLM_TIMEOUT_MS });
  return client;
}

const OPS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'contains_any', 'is_missing']);
const DECISIONS = new Set(['APPROVE', 'HOLD', 'DECLINE']);
const REASONS = new Set(['ACCOUNT_TAKEOVER', 'MULE_ACTIVITY', 'SOCIAL_ENGINEERING_SCAM', 'CARD_TESTING', 'DORMANT_REACTIVATION', 'NONE']);

// ------------------------------------------------------------------ outcome

const REASON_PATTERNS = [
  [/as (an )?account takeover/i, 'ACCOUNT_TAKEOVER'],
  [/as mule activity/i, 'MULE_ACTIVITY'],
  [/as (a )?social engineering scam/i, 'SOCIAL_ENGINEERING_SCAM'],
  [/as card testing/i, 'CARD_TESTING'],
  [/as (a )?dormant reactivation/i, 'DORMANT_REACTIVATION'],
  [/with no fraud reason/i, 'NONE'],
];

function stripQuoted(text) {
  return text.replace(/"[^"]*"/g, '""').replace(/“[^”]*”/g, '""');
}

/** Deterministic outcome extraction. Fields are undefined when not found. */
function extractOutcome(text) {
  const t = stripQuoted(text).replace(/[’‘]/g, "'");
  const out = {};
  const strong = [...t.matchAll(/\b(approve|hold|decline)\s+it\b/gi)].map((m) => m[1].toUpperCase());
  const weak = [...t.matchAll(/\b(approve|hold|decline)\b/gi)].map((m) => m[1].toUpperCase());
  const ds = new Set(strong.length ? strong : weak);
  if (ds.size === 1) out.decision = [...ds][0];
  const rs = new Set(REASON_PATTERNS.filter(([re]) => re.test(t)).map(([, r]) => r));
  if (rs.size === 1) out.reason = [...rs][0];
  out.freeze = /freeze the account/i.test(t);
  const stop = /don'?t check any further rules|do not check any further rules/i.test(t);
  const cont = /keep checking the rest/i.test(t);
  if (stop !== cont) out.stop = stop;
  return out;
}

// ------------------------------------------------------------------ validation

function validCondition(c, depth = 0) {
  if (depth > 8 || !c || typeof c !== 'object' || Array.isArray(c)) return false;
  const keys = Object.keys(c);
  if (keys.length === 1 && Array.isArray(c.all)) return c.all.every((x) => validCondition(x, depth + 1));
  if (keys.length === 1 && Array.isArray(c.any)) return c.any.every((x) => validCondition(x, depth + 1));
  if (keys.length === 1 && 'not' in c) return validCondition(c.not, depth + 1);
  if (typeof c.fact !== 'string' || !OPS.has(c.op)) return false;
  if (['gt', 'gte', 'lt', 'lte'].includes(c.op) && typeof c.value !== 'number') return true; // never matches, still valid
  if (['in', 'not_in', 'contains_any'].includes(c.op) && !Array.isArray(c.value)) return false;
  return true;
}

/** Facts not in the keyword table are kept as-is: the evaluator treats them as missing. */
function normalizeCondition(c) {
  if (Array.isArray(c.all)) return { all: c.all.map(normalizeCondition) };
  if (Array.isArray(c.any)) return { any: c.any.map(normalizeCondition) };
  if ('not' in c) return { not: normalizeCondition(c.not) };
  const leaf = { fact: c.fact.trim(), op: c.op, value: c.op === 'is_missing' ? null : c.value };
  return leaf;
}

// ------------------------------------------------------------------ LLM

const SYSTEM = `You are the rule compiler of "Night Watch", a bank fraud rule engine.
You translate ONE rule text, spoken in English by the bank's risk desk, into the exact rule
language defined in the reference below. Precision is everything: the compiled rule is run
exactly and graded field by field.

<reference>
${REFERENCE}
</reference>

How to translate:
- Map every phrase of the condition to exactly one keyword of the keyword table (event.*,
  built-in facts, f.* features). Pay close attention to: which events count (the listed kinds),
  the key (same account / customer / card / device / payee), the window in minutes (pick the
  feature whose window is exactly the one said), and failed vs successful logins.
- If the text mentions something the keyword table does not define (a risk score, a window
  that has no feature, an unknown field), still emit a leaf for it, with fact
  "undefined.<short_name>", so it evaluates as missing. Never substitute a near match.
- Boundaries: "X or more"/"at least X" -> gte; "X or less"/"no more than X" -> lte;
  "more than X" -> gt; "less than X" -> lt; "is not equal to"/"is something other than" -> neq;
  "is one of" -> in; "is none of" -> not_in; "contains any of these, ignoring case" ->
  contains_any; "is missing or null" -> is_missing (value null);
  "it is not the case that ..." -> {"not": ...} over exactly the group it covers.
- Values: numbers as JSON integers; quoted text exactly as quoted (keep case, spaces, Bangla);
  published enum values in their exact code form (e.g. "elderly customers" -> "ELDERLY",
  "aged 60 or more" -> "60+", "sent by RTGS" -> "RTGS", "online" entry -> "ONLINE");
  true/false as JSON booleans; when a type is named ("the number 1", "the string \\"7000\\"")
  use exactly that JSON type even if it differs from the fact's type.
- "a transfer to a payee they have never paid before" -> counterparty.is_new eq true.
  Event kinds ("it's a transfer", "it's a card payment") -> event.type eq "TRANSFER" etc.,
  unless the phrase is the definition of a built-in fact.
- Grouping: "both A and B" / "all of these" -> all; "either A or B" / "any one of these" -> any.
  Keep the nesting exactly as spoken; preserve the order of conditions as spoken.
- An empty list of values or an empty group is spoken explicitly; emit [] for it.
- Outcome: decision APPROVE|HOLD|DECLINE, reason one of ACCOUNT_TAKEOVER, MULE_ACTIVITY,
  SOCIAL_ENGINEERING_SCAM, CARD_TESTING, DORMANT_REACTIVATION, NONE; freeze true only if
  "freeze the account" is said; stop true for "don't check any further rules", false for
  "keep checking the rest".

Output ONLY one JSON object, no prose, no code fences:
{"when": <condition>, "then": {"decision": ..., "reason": ..., "freeze": ...}, "stop": ...}
where condition is {"fact":k,"op":o,"value":v} | {"all":[...]} | {"any":[...]} | {"not":c}.`;

function extractJson(s) {
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('no JSON in model output');
  return JSON.parse(s.slice(a, b + 1));
}

async function deepseekTranslate(text) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LLM_TIMEOUT_MS * 3);
  try {
    const r = await fetch(DEEPSEEK_URL, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}` },
      body: JSON.stringify({
        model: DEEPSEEK_MODEL,
        temperature: 0,
        max_tokens: 2000,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: `Rule text:\n${text}` },
        ],
      }),
    });
    if (!r.ok) throw new Error(`DeepSeek HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const data = await r.json();
    const out = data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message.content || '' : '';
    const j = extractJson(out);
    if (!validCondition(j.when)) throw new Error('invalid condition from model');
    return j;
  } finally {
    clearTimeout(timer);
  }
}

async function llmTranslate(text) {
  const p = provider();
  if (p === 'deepseek') return deepseekTranslate(text);
  if (p !== 'claude') throw new Error('no LLM key configured');
  const c = getClient();
  const resp = await c.messages.create({
    model: MODEL,
    max_tokens: 8000,
    output_config: { effort: process.env.CLAUDE_EFFORT || 'low' },
    system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral', ttl: '1h' } }],
    messages: [{ role: 'user', content: `Rule text:\n${text}` }],
  });
  if (resp.stop_reason === 'refusal') throw new Error('model refused');
  const out = resp.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const j = extractJson(out);
  if (!validCondition(j.when)) throw new Error('invalid condition from model');
  return j;
}

// ------------------------------------------------------------------ voting

/** Comparable form: facts outside the keyword table all mean "missing". */
function voteKey(when) {
  const norm = (c) => {
    if (Array.isArray(c.all)) return { all: c.all.map(norm) };
    if (Array.isArray(c.any)) return { any: c.any.map(norm) };
    if ('not' in c) return { not: norm(c.not) };
    return { fact: ALL_KEYWORDS.has(c.fact) ? c.fact : 'undefined', op: c.op, value: c.op === 'is_missing' ? null : c.value };
  };
  return canonical(norm(when));
}

/**
 * Pick the condition from up to two LLM translations and the strict parser.
 *  - two candidates that agree win (LLM+LLM, or parser+LLM);
 *  - otherwise the parser wins if it parsed (it is deterministic and only accepts full parses);
 *  - otherwise the first LLM translation.
 */
function choose(parsed, llms) {
  const cands = [];
  if (parsed) cands.push({ when: parsed.when, src: 'parser' });
  llms.forEach((l, i) => cands.push({ when: l.when, src: `llm${i + 1}` }));
  for (let i = 0; i < cands.length; i++) {
    for (let j = i + 1; j < cands.length; j++) {
      if (voteKey(cands[i].when) === voteKey(cands[j].when)) return { when: cands[i].when, source: `${cands[i].src}+${cands[j].src}` };
    }
  }
  if (parsed) return { when: parsed.when, source: llms.length ? 'parser (no agreement)' : 'parser' };
  if (llms.length) return { when: llms[0].when, source: 'llm1 (no agreement)' };
  return null;
}

// ------------------------------------------------------------------ compile

const cache = new Map(); // text -> Promise<{when, then, stop}>

function buildResult(text, outcome, when) {
  const { decision, reason, stop } = outcome;
  if (!DECISIONS.has(decision) || !REASONS.has(reason) || typeof stop !== 'boolean') {
    console.error('[compile] outcome not determined; rule will never match:', text);
    return { when: { any: [] }, then: { decision: 'APPROVE', reason: 'NONE', freeze: false }, stop: false };
  }
  return {
    when: normalizeCondition(when),
    then: { decision, reason, freeze: decision === 'DECLINE' && outcome.freeze === true },
    stop,
  };
}

/** Full analysis of one rule text (also used by the debug endpoint). */
async function analyze(text) {
  const outcome = extractOutcome(text);

  let parsed = null;
  let parseError = null;
  try {
    parsed = parseRuleText(text);
  } catch (e) {
    parseError = e.message;
  }

  // two LLM translations in parallel, bounded by a hard deadline (8 s request limit)
  const llmRuns = [];
  if (provider()) {
    const runs = [llmTranslate(text), llmTranslate(text)].map((p) => {
      const slot = { done: false };
      slot.promise = p.then(
        (v) => Object.assign(slot, { done: true, value: v }),
        (e) => Object.assign(slot, { done: true, error: e.message }),
      );
      return slot;
    });
    const all = Promise.all(runs.map((r) => r.promise));
    await Promise.race([all, new Promise((r) => setTimeout(r, LLM_TIMEOUT_MS).unref())]);
    llmRuns.push(...runs);
  }
  const llms = llmRuns.filter((r) => r.done && r.value).map((r) => r.value);

  // outcome: deterministic words first, then the LLM's reading
  const lt = (llms[0] && llms[0].then) || {};
  const fullOutcome = {
    decision: outcome.decision || lt.decision,
    reason: outcome.reason || lt.reason,
    freeze: outcome.freeze,
    stop: outcome.stop !== undefined ? outcome.stop : llms[0] ? llms[0].stop === true : undefined,
  };

  let pick = choose(parsed, llms);
  if (!pick) {
    // Last resort: lenient parse (unrecognised subjects read as missing facts). If even that
    // fails, the rule never matches. Either way the rest of the ruleset keeps working.
    try {
      pick = { when: parseRuleText(text, { lenient: true }).when, source: 'lenient parser' };
    } catch (e) {
      pick = { when: { any: [] }, source: 'untranslatable (never matches)' };
    }
  }
  if (!/agree|\+/.test(pick.source) && llmRuns.length) console.warn(`[compile] ${pick.source}:`, text);

  const pending = llmRuns.filter((r) => !r.done);
  return {
    text,
    outcome: fullOutcome,
    parser: parsed ? parsed.when : null,
    parseError,
    llm: llmRuns.map((r) => (r.done ? (r.value ? r.value.when : { error: r.error }) : { error: 'deadline' })),
    source: pick.source,
    result: buildResult(text, fullOutcome, pick.when),
    pending,
    parsed,
    llms,
  };
}

async function compileText(text) {
  const a = await analyze(text);
  if (a.pending.length) {
    // The model was too slow this time: once it answers, later nights get the full vote.
    Promise.all(a.pending.map((r) => r.promise)).then(() => {
      const llms = [...a.llms, ...a.pending.filter((r) => r.value).map((r) => r.value)];
      const pick = choose(a.parsed, llms);
      if (pick) cache.set(text, Promise.resolve(buildResult(text, a.outcome, pick.when)));
    });
  }
  return a.result;
}

function compileTextCached(text) {
  if (!cache.has(text)) {
    const p = compileText(text);
    cache.set(text, p);
    p.catch(() => cache.delete(text));
  }
  return cache.get(text);
}

/** Compile a whole ruleset. Disabled rules are skipped completely and need no compiling. */
async function compileRuleset(rs) {
  const rules = Array.isArray(rs.rules) ? rs.rules : [];
  const compiled = await Promise.all(
    rules.map(async (r) => {
      if (r.enabled !== true) return { id: r.id, priority: r.priority, enabled: false, when: { any: [] }, then: { decision: 'APPROVE', reason: 'NONE', freeze: false }, stop: false };
      const c = await compileTextCached(String(r.text || ''));
      return { id: r.id, priority: r.priority, enabled: true, ...c };
    }),
  );
  return { version: rs.version, default: rs.default, rules: compiled };
}

module.exports = { provider, analyze, compileRuleset, compileText, extractOutcome, llmTranslate, _cache: cache };
