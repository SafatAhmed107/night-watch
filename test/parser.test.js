'use strict';
const { parseRuleText } = require('../src/rules/parser');
const { extractOutcome } = require('../src/rules/compile');
const cases = require('./parser.cases');
let ok = 0, bad = 0;
for (const [text, exp, out] of cases) {
  let got, err;
  try { got = parseRuleText(text).when; } catch (e) { err = e.message; }
  const o = extractOutcome(text);
  let pass;
  if (exp === null) pass = true; // informational
  else if (exp === 'UNDEF') pass = !!got && JSON.stringify(got).includes('undefined.') || !!err;
  else pass = JSON.stringify(got) === JSON.stringify(exp);
  if (out) pass = pass && o.decision === out.decision && o.reason === out.reason && o.freeze === out.freeze && o.stop === out.stop;
  if (pass) ok++; else bad++;
  console.log(`${pass ? '✓' : '✗'} ${text.slice(0, 70)}…\n    got: ${err ? 'ERR ' + err : JSON.stringify(got)}${pass ? '' : '\n    exp: ' + JSON.stringify(exp) + '\n    outcome: ' + JSON.stringify(o)}`);
}
console.log(`parser: ${ok} ok, ${bad} bad`);
module.exports = bad;
