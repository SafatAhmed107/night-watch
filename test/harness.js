'use strict';
// Shared helpers for the local test suites: start the server, post events, diff responses.

const { server } = require('../src/server');
const { _cache } = require('../src/rules/compile');

function start() {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
  });
}

async function post(base, body) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  const t0 = Date.now();
  const r = await fetch(`${base}/decide`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw });
  const text = await r.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: r.status, body: json, ms: Date.now() - t0 };
}

/** Pre-load compiled rules for given texts so tests run without network. */
function preload(map) {
  for (const [text, compiled] of Object.entries(map)) _cache.set(text, Promise.resolve(compiled));
}

const GRADED = ['decision', 'reason_codes', 'matched_rules', 'actions', 'balance_after', 'facts', 'error'];

function diff(expected, actual) {
  const problems = [];
  if (expected.status !== actual.status) problems.push(`status ${actual.status} != ${expected.status}`);
  const e = expected.body || {};
  const a = actual.body || {};
  for (const k of GRADED) {
    if (!(k in e)) continue;
    if (k === 'facts') {
      for (const [fk, fv] of Object.entries(e.facts || {})) {
        const av = a.facts ? a.facts[fk] : undefined;
        if (JSON.stringify(av ?? null) !== JSON.stringify(fv)) problems.push(`facts.${fk}: ${JSON.stringify(av)} != ${JSON.stringify(fv)}`);
      }
      continue;
    }
    if (JSON.stringify(a[k]) !== JSON.stringify(e[k])) problems.push(`${k}: ${JSON.stringify(a[k])} != ${JSON.stringify(e[k])}`);
  }
  return problems;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { start, post, preload, diff, sleep, server };
