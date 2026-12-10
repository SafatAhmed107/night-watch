'use strict';
// Replays the official practice night (Night_Watch_Night_0.json) exactly as the grader would.

const fs = require('fs');
const path = require('path');
const { post, preload, diff, sleep } = require('./harness');

const night = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/night0.json'), 'utf8'));

// Official compiled form of P-03's rules (Rule Language §1.7).
const ATO02 = {
  when: { all: [
    { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
    { fact: 'counterparty.is_new', op: 'eq', value: true },
    { any: [{ fact: 'event.amount', op: 'gte', value: 50000 }, { fact: 'f.out_count_10m', op: 'gte', value: 1 }] },
  ] },
  then: { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true },
  stop: true,
};
const ATO03 = {
  when: { all: [
    { fact: 'f.failed_logins_45m', op: 'gte', value: 2 },
    { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
  ] },
  then: { decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER', freeze: false },
  stop: false,
};

module.exports = async function run(base, { useLlm = false } = {}) {
  if (!useLlm) {
    const texts = [];
    for (const d of night.deliveries) {
      const rs = d.event.type === 'SESSION_START' ? d.event.config.rules : d.event.rules;
      if (rs) for (const r of rs.rules) texts.push([r.id, r.text]);
    }
    const map = {};
    for (const [id, text] of texts) map[text] = id === 'R-ATO-02' ? ATO02 : ATO03;
    preload(map);
  }

  const sid = 'T0-' + Date.now();
  let failures = 0;
  // group consecutive deliveries of the same out-of-order block into one concurrent wave
  const groups = [];
  for (const d of night.deliveries) {
    const last = groups[groups.length - 1];
    if (d.wave === 'ooo' && last && last.ooo && last.block === d.block) last.items.push(d);
    else groups.push({ ooo: d.wave === 'ooo', block: d.block, items: [d] });
  }
  for (const g of groups) {
    const results = await Promise.all(
      g.items.map(async (d, i) => {
        await sleep(i * 50);
        return post(base, { ...d.event, session_id: sid });
      }),
    );
    g.items.forEach((d, i) => {
      const p = diff({ status: d.status, body: d.body }, results[i]);
      if (p.length) {
        failures++;
        console.log(`  ✗ night0 seq ${d.event.seq} ${d.event.type}: ${p.join('; ')}`);
      }
    });
  }
  console.log(failures ? `night0: ${failures} FAILED` : `night0: all ${night.deliveries.length} deliveries match`);
  return failures;
};
