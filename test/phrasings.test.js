'use strict';
const { parseRuleText } = require('../src/rules/parser');
const { canonical } = require('../src/util');
const { ALL_KEYWORDS } = require('../src/rules/keywords');
const cases = require('./phrasings');
const undef = (w) => JSON.stringify(w).match(/"fact":"([^"]+)"/g).some((f) => !ALL_KEYWORDS.has(f.slice(8, -1)));
let ok = 0, wrong = 0, refused = 0;
for (const [text, exp] of cases) {
  let got = null, err = null;
  try { got = parseRuleText(text).when; } catch (e) { err = e.message; }
  if (exp === 'UNDEF') { if (err || undef(got)) ok++; else { wrong++; console.log(`✗ WRONG ${text}\n    got ${JSON.stringify(got)}`); } continue; }
  if (err) { refused++; if (process.env.V) console.log(`- refused ${text}\n    ${err}`); continue; }
  if (canonical(got) === canonical(exp)) ok++;
  else { wrong++; console.log(`✗ WRONG ${text}\n    got ${JSON.stringify(got)}\n    exp ${JSON.stringify(exp)}`); }
}
console.log(`phrasings (parser): ${ok} correct, ${refused} refused, ${wrong} WRONG of ${cases.length}`);
module.exports = wrong;
