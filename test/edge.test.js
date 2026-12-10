'use strict';
// Hand-built scenarios for every mechanic of the statement, with expected answers derived
// from the spec text.

const { post, preload, sleep } = require('./harness');

let failures = 0;
function check(name, cond, detail) {
  if (!cond) {
    failures++;
    console.log(`  ✗ ${name}${detail !== undefined ? ': ' + JSON.stringify(detail) : ''}`);
  }
}

const CUST = (id, extra = {}) => ({
  id, segment: 'SALARIED', age_band: '26-35', account_age_days: 1000, last_active_days: 1,
  avg_monthly_out: 30000, home_geo: 'Rajshahi', ...extra,
});

const T = (mins) => {
  const d = new Date(Date.UTC(2026, 11, 10, 22, 0, 0) + mins * 60000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}+06:00`;
};

let sidN = 0;
function night(rules, { accounts, capacity = 5 } = {}) {
  const sid = `E-${Date.now()}-${sidN++}`;
  const map = {};
  const rs = { version: 'T', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] };
  rules.forEach((r, i) => {
    const text = `__test_rule_${sid}_${i}`;
    map[text] = { when: r.when, then: { freeze: false, ...r.then }, stop: !!r.stop };
    rs.rules.push({ id: r.id, priority: r.priority ?? 10 * (i + 1), enabled: r.enabled ?? true, text });
  });
  preload(map);
  const start = {
    session_id: sid, seq: 1, type: 'SESSION_START', ts: T(0), received_at: T(0),
    config: {
      night_start: T(0), night_end: T(300), hold_capacity_per_hour: capacity, gap_timeout_ms: 300,
      accounts: accounts || [
        { account_id: 'A-1', customer_id: 'C-1', balance: 100000 },
        { account_id: 'A-2', customer_id: 'C-2', balance: 5000 },
      ],
      rules: rs,
    },
  };
  let seq = 1;
  const ev = (type, fields, mins) => ({ session_id: sid, seq: ++seq, type, ts: T(mins ?? seq), received_at: T(mins ?? seq), ...fields });
  return { sid, start, ev };
}

const transfer = (acct, cust, amount, extra = {}) => ({
  customer: CUST(cust), account_id: acct, amount, rail: 'NPSB', device_id: 'D-1', geo: 'Dhaka',
  counterparty: { account_id: 'X-9', bank: 'B', name: 'N', first_seen: null }, ...extra,
});

module.exports = async function run(base) {
  // ---------------------------------------------------------------- validation
  {
    check('malformed json', (await post(base, '{bad')).body.error === 'MALFORMED_JSON');
    check('array body', (await post(base, '[1]')).body.error === 'MALFORMED_JSON');
    const r = await post(base, { session_id: 'nope', seq: 2, type: 'SIM_SWAP', ts: T(1), received_at: T(1), customer: CUST('C-1') });
    check('unknown session', r.status === 400 && r.body.error === 'UNKNOWN_SESSION', r);
    const n = night([]);
    check('start ack', (await post(base, n.start)).body.decision === 'ACK');
    const bad = n.ev('TRANSFER', transfer('A-1', 'C-1', 100));
    n.ev; // seq consumed by builder only
    const cases = [
      ['missing field', { ...bad, rail: undefined }, 'MISSING_FIELD'],
      ['null field', { ...bad, geo: null }, 'MISSING_FIELD'],
      ['bad amount', { ...bad, amount: -5 }, 'INVALID_FIELD'],
      ['float amount', { ...bad, amount: 1.5 }, 'INVALID_FIELD'],
      ['string amount', { ...bad, amount: '100' }, 'INVALID_FIELD'],
      ['unknown rail', { ...bad, rail: 'SWIFT' }, 'INVALID_FIELD'],
      ['bad ts', { ...bad, ts: '2026-12-10 22:00:00' }, 'INVALID_FIELD'],
      ['unknown type', { ...bad, type: 'FOO' }, 'UNKNOWN_TYPE'],
      ['unknown account', { ...bad, account_id: 'A-404' }, 'UNKNOWN_ACCOUNT'],
      ['internal unknown cp', { ...bad, rail: 'INTERNAL', counterparty: { ...bad.counterparty, account_id: 'A-404' } }, 'UNKNOWN_ACCOUNT'],
      ['first_seen key missing', { ...bad, counterparty: { account_id: 'X', bank: 'B', name: 'N' } }, 'MISSING_FIELD'],
    ];
    for (const [name, body, code] of cases) {
      const res = await post(base, JSON.parse(JSON.stringify(body)));
      check(`validation: ${name}`, res.status === 400 && res.body.error === code, res);
    }
    // invalid events don't take the seq: a valid one with the same seq still processes
    const okr = await post(base, bad);
    check('valid after invalid same seq', okr.status === 200 && okr.body.decision === 'APPROVE' && okr.body.balance_after === 99900, okr);
    // memo absent or null is fine
    const m = await post(base, n.ev('TRANSFER', transfer('A-1', 'C-1', 100, { memo: null })));
    check('memo null ok', m.status === 200, m);
  }

  // ------------------------------------------------- duplicates & payload mismatch
  {
    const n = night([{ id: 'R1', when: { fact: 'event.amount', op: 'gte', value: 1000 }, then: { decision: 'HOLD', reason: 'MULE_ACTIVITY' } }]);
    await post(base, n.start);
    const e2 = n.ev('TRANSFER', transfer('A-1', 'C-1', 2000));
    const r1 = await post(base, e2);
    check('hold', r1.body.decision === 'HOLD' && r1.body.balance_after === 98000, r1.body);
    // reorder keys: same payload
    const reordered = Object.fromEntries(Object.entries(e2).reverse());
    const r2 = await post(base, reordered);
    check('duplicate same response', JSON.stringify(r2.body) === JSON.stringify(r1.body), r2.body);
    const r3 = await post(base, { ...e2, amount: 2001 });
    check('payload mismatch', r3.status === 409 && r3.body.error === 'PAYLOAD_MISMATCH', r3);
    const dupStart = await post(base, n.start);
    check('dup session start', dupStart.status === 200 && dupStart.body.decision === 'ACK', dupStart);
  }

  // ------------------------------------------------- out of order, gap timeout, stale
  {
    const n = night([]);
    await post(base, n.start);
    const e2 = n.ev('LOGIN', { customer: CUST('C-1'), device_id: 'D', geo: 'Dhaka', success: false });
    const e3 = n.ev('TRANSFER', transfer('A-1', 'C-1', 100));
    const e4 = n.ev('TRANSFER', transfer('A-1', 'C-1', 200));
    // 3 and 4 arrive before 2; 2 then arrives -> all processed in order
    const p4 = post(base, e4);
    await sleep(30);
    const p3 = post(base, e3);
    await sleep(30);
    const r2 = await post(base, e2);
    const [r3, r4] = await Promise.all([p3, p4]);
    check('ooo order balances', r3.body.balance_after === 99900 && r4.body.balance_after === 99700, [r2.body, r3.body, r4.body]);

    // seq 5 lost: 6 waits gap_timeout (300 ms) then proceeds; late 5 is STALE
    n.ev('TRANSFER', transfer('A-1', 'C-1', 1)); // seq 5 never sent
    const e6 = n.ev('TRANSFER', transfer('A-1', 'C-1', 300));
    const r6 = await post(base, e6);
    check('gap timeout proceeds', r6.status === 200 && r6.body.balance_after === 99400 && r6.ms >= 250, r6);
    const late = await post(base, { ...e6, seq: 5, amount: 1 });
    check('stale seq', late.status === 409 && late.body.error === 'STALE_SEQ', late);
  }

  // ------------------------------------------------- concurrency rush on one account
  {
    const n = night([], { accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 10000 }] });
    await post(base, n.start);
    const evs = [];
    for (let i = 0; i < 30; i++) evs.push(n.ev('MFS_CASHOUT', { customer: CUST('C-1'), account_id: 'A-1', amount: 1000, agent_id: 'AG' + i, geo: 'Dhaka' }));
    const shuffled = [...evs].sort(() => Math.random() - 0.5);
    const rs = await Promise.all(shuffled.map((e) => post(base, e)));
    const approved = rs.filter((r) => r.body.decision === 'APPROVE').length;
    const insufficient = rs.filter((r) => r.body.reason_codes && r.body.reason_codes[0] === 'INSUFFICIENT_FUNDS').length;
    check('rush: exactly 10 approved', approved === 10 && insufficient === 20, { approved, insufficient });
  }

  // ------------------------------------------------- freeze, frozen, money-in, internal
  {
    const n = night([
      { id: 'R-F', when: { fact: 'event.amount', op: 'gte', value: 50000 }, then: { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true }, stop: true },
    ]);
    await post(base, n.start);
    const r = await post(base, n.ev('TRANSFER', transfer('A-1', 'C-1', 60000)));
    check('freeze action', JSON.stringify(r.body.actions) === JSON.stringify([{ type: 'FREEZE', account_id: 'A-1' }]) && r.body.balance_after === 100000, r.body);
    const r2 = await post(base, n.ev('TRANSFER', transfer('A-1', 'C-1', 10)));
    check('frozen decline', r2.body.reason_codes[0] === 'ACCOUNT_FROZEN' && r2.body.matched_rules.length === 0, r2.body);
    const r3 = await post(base, n.ev('SALARY_CREDIT', { customer: CUST('C-1'), account_id: 'A-1', amount: 500, source: 'X' }));
    check('credit into frozen', r3.body.decision === 'APPROVE' && r3.body.balance_after === 100500, r3.body);
    const r4 = await post(base, n.ev('TRANSFER', transfer('A-2', 'C-2', 1000, { rail: 'INTERNAL', counterparty: { account_id: 'A-1', bank: 'BCB', name: 'x', first_seen: '2026-01-01' } })));
    check('internal debit', r4.body.balance_after === 4000, r4.body);
    const r5 = await post(base, n.ev('TRANSFER', transfer('A-1', 'C-1', 1)));
    check('internal credited frozen acct', r5.body.reason_codes[0] === 'ACCOUNT_FROZEN' && r5.body.balance_after === 101500, r5.body);
  }

  // ------------------------------------------------- hold capacity & verdicts & confirmed fraud
  {
    const n = night(
      [
        { id: 'R-CF', when: { fact: 'counterparty.confirmed_fraud', op: 'eq', value: true }, then: { decision: 'DECLINE', reason: 'MULE_ACTIVITY' }, stop: true },
        { id: 'R-H', when: { fact: 'event.amount', op: 'gte', value: 100 }, then: { decision: 'HOLD', reason: 'SOCIAL_ENGINEERING_SCAM' } },
      ],
      { capacity: 1 },
    );
    await post(base, n.start);
    const h1 = await post(base, n.ev('TRANSFER', transfer('A-1', 'C-1', 1000), 5)); // seq 2, hour 22
    check('hold 1', h1.body.decision === 'HOLD' && h1.body.balance_after === 99000, h1.body);
    const h2 = await post(base, n.ev('TRANSFER', transfer('A-1', 'C-1', 1000), 6)); // seq 3
    check('capacity exceeded', h2.body.decision === 'APPROVE' && h2.body.reason_codes[0] === 'HOLD_CAPACITY_EXCEEDED' && h2.body.matched_rules[0] === 'R-H' && h2.body.balance_after === 98000, h2.body);
    const v = await post(base, n.ev('ANALYST_VERDICT', { ref_seq: 2, verdict: 'FRAUD' }, 7));
    check('verdict ack', v.body.decision === 'ACK', v.body);
    const v2 = await post(base, n.ev('ANALYST_VERDICT', { ref_seq: 2, verdict: 'FRAUD' }, 8));
    check('repeat verdict ack', v2.body.decision === 'ACK', v2.body);
    const t = await post(base, n.ev('TRANSFER', transfer('A-1', 'C-1', 50), 9));
    check('released + confirmed fraud', t.body.decision === 'DECLINE' && t.body.balance_after === 99000 && t.body.facts['counterparty.confirmed_fraud'] === true, t.body);
    const nh = await post(base, n.ev('TRANSFER', transfer('A-1', 'C-1', 500, { counterparty: { account_id: 'X-ok', bank: 'B', name: 'N', first_seen: null } }), 61)); // hour 23
    check('new hour capacity', nh.body.decision === 'HOLD', nh.body);
    await post(base, n.ev('ANALYST_VERDICT', { ref_seq: 7, verdict: 'LEGIT' }, 62));
    const after = await post(base, n.ev('TRANSFER', transfer('A-1', 'C-1', 1, { counterparty: { account_id: 'X-ok', bank: 'B', name: 'N', first_seen: null } }), 63));
    check('legit captured', after.body.balance_after === 98500 - 1, after.body);
  }

  // ------------------------------------------------- features & facts & strict types
  {
    const n = night([
      { id: 'R-A', when: { all: [
        { fact: 'f.failed_logins_30m', op: 'gte', value: 2 },
        { fact: 'counterparty.is_new', op: 'eq', value: 1 }, // strict types: never true
      ] }, then: { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER' } },
      { id: 'R-B', when: { not: { fact: 'f.mins_since_device_change', op: 'lte', value: 5 } }, then: { decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER' } },
      { id: 'R-C', when: { fact: 'event.memo', op: 'contains_any', value: ['GIFT'] }, then: { decision: 'HOLD', reason: 'SOCIAL_ENGINEERING_SCAM' } },
      { id: 'R-D', enabled: false, when: { fact: 'f.out_sum_60m', op: 'gte', value: 0 }, then: { decision: 'DECLINE', reason: 'NONE' } },
      { id: 'R-E', when: { fact: 'undefined.risk', op: 'is_missing', value: null }, then: { decision: 'APPROVE', reason: 'NONE' } },
    ]);
    await post(base, n.start);
    await post(base, n.ev('LOGIN', { customer: CUST('C-1'), device_id: 'D-1', geo: 'Dhaka', success: false }, 10));
    await post(base, n.ev('LOGIN', { customer: CUST('C-1'), device_id: 'D-1', geo: 'Dhaka', success: false }, 20));
    await post(base, n.ev('LOGIN', { customer: CUST('C-1'), device_id: 'D-1', geo: 'Dhaka', success: true }, 25));
    const r = await post(base, n.ev('TRANSFER', transfer('A-1', 'C-1', 100, { memo: 'my gift card' }), 40));
    const f = r.body.facts;
    check('facts: failed_logins_30m (window inclusive: 10..40)', f['f.failed_logins_30m'] === 2, f);
    check('facts: device change missing -> null', f['f.mins_since_device_change'] === null, f);
    check('facts: no disabled rule facts', !('f.out_sum_60m' in f), f);
    check('facts: no event.* echo', !('event.memo' in f), f);
    check('facts: undefined name not echoed', !('undefined.risk' in f), f);
    check('matched order + severity', JSON.stringify(r.body.matched_rules) === '["R-B","R-C","R-E"]' && r.body.decision === 'HOLD', r.body);
    check('reason codes', JSON.stringify(r.body.reason_codes) === '["ACCOUNT_TAKEOVER","SOCIAL_ENGINEERING_SCAM"]', r.body);
  }

  // ------------------------------------------------- non-money ACK shape
  {
    const n = night([]);
    await post(base, n.start);
    const r = await post(base, n.ev('SIM_SWAP', { customer: CUST('C-1') }));
    check('ack shape', JSON.stringify(r.body) === '{"decision":"ACK","reason_codes":["NONE"],"matched_rules":[],"actions":[]}', r.body);
  }

  console.log(failures ? `edge: ${failures} FAILED` : 'edge: all scenarios pass');
  return failures;
};
