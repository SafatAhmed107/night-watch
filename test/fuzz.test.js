'use strict';
// Randomized consistency test: every random night is played twice, once strictly in order and
// once in shuffled concurrent waves with duplicate deliveries. Ordering, concurrency and
// idempotency are correct only if every seq gets the identical response both times.

const { post, preload, sleep } = require('./harness');

let seed = 12345;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));

const L = (fact, op, value) => ({ fact, op, value });
const RULES = [
  { id: 'F1', when: { all: [L('f.failed_logins_30m', 'gte', 2), L('f.mins_since_sim_swap', 'lte', 60)] }, then: { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true }, stop: true },
  { id: 'F2', when: { any: [L('f.out_count_10m', 'gte', 3), L('f.out_sum_30m', 'gt', 40000)] }, then: { decision: 'HOLD', reason: 'MULE_ACTIVITY', freeze: false }, stop: false },
  { id: 'F3', when: L('counterparty.confirmed_fraud', 'eq', true), then: { decision: 'DECLINE', reason: 'MULE_ACTIVITY', freeze: false }, stop: false },
  { id: 'F4', when: { all: [L('f.card_count_10m', 'gte', 2), L('event.amount', 'gt', 500)] }, then: { decision: 'DECLINE', reason: 'CARD_TESTING', freeze: false }, stop: false },
  { id: 'F5', when: L('f.senders_15m', 'gte', 2), then: { decision: 'HOLD', reason: 'MULE_ACTIVITY', freeze: false }, stop: false },
];

const T = (mins) => {
  const d = new Date(Date.UTC(2026, 11, 10, 22, 0, 0) + mins * 60000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:00+06:00`;
};

function makeNight(n) {
  const custs = ['C-1', 'C-2', 'C-3'];
  const C = (id) => ({ id, segment: 'GENERAL', age_band: '36-45', account_age_days: 900, last_active_days: 3, avg_monthly_out: 25000, home_geo: 'Khulna' });
  const acct = (c) => 'A-' + c.slice(2);
  const texts = {};
  const rules = RULES.map((r, i) => {
    const text = `__fuzz_${n}_${i}`;
    texts[text] = { when: r.when, then: r.then, stop: r.stop };
    return { id: r.id, priority: 10 * (i + 1), enabled: true, text };
  });
  preload(texts);
  const events = [];
  let minute = 0;
  const push = (type, fields) => events.push({ seq: events.length + 1, type, ts: T(minute), received_at: T(minute), ...fields });
  push('SESSION_START', {
    config: {
      night_start: T(0), night_end: T(400), hold_capacity_per_hour: 2, gap_timeout_ms: 400,
      accounts: custs.map((c) => ({ account_id: acct(c), customer_id: c, balance: int(5000, 60000) })),
      rules: { version: 'F', default: { decision: 'APPROVE', reason: 'NONE' }, rules },
    },
  });
  const count = int(25, 45);
  for (let i = 0; i < count; i++) {
    minute += int(1, 6);
    const c = pick(custs);
    const k = rnd();
    if (k < 0.12) push('LOGIN', { customer: C(c), device_id: 'D-' + c, geo: 'Dhaka', success: rnd() < 0.4 });
    else if (k < 0.17) push('SIM_SWAP', { customer: C(c) });
    else if (k < 0.45) {
      const internal = rnd() < 0.3;
      const other = acct(pick(custs.filter((x) => x !== c)));
      push('TRANSFER', { customer: C(c), account_id: acct(c), amount: int(1, 30) * 1000, rail: internal ? 'INTERNAL' : 'NPSB', device_id: 'D-' + c, geo: 'Dhaka', counterparty: { account_id: internal ? other : pick(['X-1', 'X-2']), bank: 'B', name: 'N', first_seen: rnd() < 0.5 ? null : '2026-01-01' } });
    } else if (k < 0.6) push('CARD_TXN', { customer: C(c), account_id: acct(c), amount: int(1, 2000), card_id: 'K-' + c, merchant: { id: 'M', category: 'GROCERY', country: 'BD' }, entry_mode: 'ONLINE' });
    else if (k < 0.7) push('MFS_CASHOUT', { customer: C(c), account_id: acct(c), amount: int(1, 15) * 1000, agent_id: pick(['AG1', 'AG2']), geo: 'Dhaka' });
    else if (k < 0.8) push('SALARY_CREDIT', { customer: C(c), account_id: acct(c), amount: int(5, 40) * 1000, source: 'ACME' });
    else if (k < 0.92 && events.length > 2) push('ANALYST_VERDICT', { ref_seq: int(2, events.length), verdict: pick(['FRAUD', 'LEGIT']) });
    else push('BILL_PAY', { customer: C(c), account_id: acct(c), amount: int(100, 3000), biller_category: 'ELECTRICITY' });
  }
  minute += 1;
  push('SESSION_END', {});
  return events;
}

module.exports = async function run(base) {
  let failures = 0;
  const NIGHTS = 12;
  for (let n = 0; n < NIGHTS; n++) {
    const events = makeNight(n);
    const sidA = `FZA-${Date.now()}-${n}`;
    const sidB = `FZB-${Date.now()}-${n}`;

    // A: strictly sequential
    const A = [];
    for (const e of events) A[e.seq] = await post(base, { ...e, session_id: sidA });

    // B: SESSION_START alone, then shuffled concurrent waves with duplicates
    const B = [];
    B[1] = await post(base, { ...events[0], session_id: sidB });
    let i = 1;
    while (i < events.length) {
      const size = int(1, 5);
      const wave = events.slice(i, i + size);
      i += size;
      const order = [...wave].sort(() => rnd() - 0.5);
      if (rnd() < 0.5) order.push(pick(wave)); // duplicate inside the wave
      const res = await Promise.all(order.map(async (e, j) => {
        await sleep(j * int(0, 25));
        return [e.seq, await post(base, { ...e, session_id: sidB })];
      }));
      for (const [seq, r] of res) {
        if (B[seq] && JSON.stringify(B[seq].body) !== JSON.stringify(r.body)) {
          failures++;
          console.log(`  ✗ fuzz night ${n}: duplicate of seq ${seq} answered differently`);
        }
        B[seq] = r;
      }
    }
    // late duplicates of random earlier events must repeat the first answer
    for (let d = 0; d < 3; d++) {
      const e = pick(events.slice(1));
      const r = await post(base, { ...e, session_id: sidB, received_at: T(999) });
      if (JSON.stringify(r.body) !== JSON.stringify(B[e.seq].body)) {
        failures++;
        console.log(`  ✗ fuzz night ${n}: late duplicate of seq ${e.seq} differs`);
      }
    }
    for (const e of events) {
      const a = JSON.stringify(A[e.seq].body);
      const b = JSON.stringify(B[e.seq].body);
      if (a !== b || A[e.seq].status !== B[e.seq].status) {
        failures++;
        console.log(`  ✗ fuzz night ${n} seq ${e.seq} ${e.type}:\n     in order: ${a}\n     shuffled: ${b}`);
        break;
      }
    }
  }
  console.log(failures ? `fuzz: ${failures} FAILED` : `fuzz: ${NIGHTS} random nights identical in order vs shuffled+duplicated`);
  return failures;
};
