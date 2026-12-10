'use strict';
// Checks the live translator on the phrasing corpus through the token-locked debug endpoint.
// usage: DEBUG_TOKEN=... node test/llm-check.js https://night-watch-mf7g.onrender.com
const { canonical } = require('../src/util');
const { ALL_KEYWORDS } = require('../src/rules/keywords');
const cases = require('./phrasings');
const base = (process.argv[2] || '').replace(/\/+$/, '');
const norm = (c) => (Array.isArray(c.all) ? { all: c.all.map(norm) } : Array.isArray(c.any) ? { any: c.any.map(norm) } : 'not' in c ? { not: norm(c.not) } : { fact: ALL_KEYWORDS.has(c.fact) ? c.fact : 'undefined', op: c.op, value: c.op === 'is_missing' ? null : c.value });
const key = (w) => canonical(norm(w));
const isUndef = (w) => key(w).includes('"undefined"');
(async () => {
  const r = await fetch(`${base}/debug/compile`, { method: 'POST', headers: { 'x-debug-token': process.env.DEBUG_TOKEN || '' }, body: JSON.stringify({ texts: cases.map((c) => c[0]) }) });
  if (r.status !== 200) { console.log('debug endpoint:', r.status, await r.text()); process.exit(1); }
  const { provider, results } = await r.json();
  console.log('provider:', provider);
  const tally = { final: 0, llm: 0, llmTotal: 0, parser: 0 };
  results.forEach((res, i) => {
    const exp = cases[i][1];
    const good = (w) => w && !w.error && (exp === 'UNDEF' ? isUndef(w) : key(w) === key(exp));
    const f = good(res.compiled.when); if (f) tally.final++;
    if (good(res.parser) || (exp === 'UNDEF' && !res.parser)) tally.parser++;
    res.llm.forEach((l) => { tally.llmTotal++; if (good(l)) tally.llm++; });
    const llmBad = res.llm.filter((l) => !good(l));
    if (!f || llmBad.length) {
      console.log(`${f ? '·' : '✗'} [${res.source}] ${res.text.slice(0, 110)}`);
      llmBad.forEach((l) => console.log(`    llm: ${JSON.stringify(l)}`));
      if (!f) console.log(`    final: ${JSON.stringify(res.compiled.when)}\n    exp:   ${JSON.stringify(exp)}`);
    }
  });
  console.log(`\nfinal correct ${tally.final}/${results.length} | DeepSeek answers correct ${tally.llm}/${tally.llmTotal} | parser ${tally.parser}/${results.length}`);
})();
