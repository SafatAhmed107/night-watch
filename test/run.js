'use strict';
const { start, server } = require('./harness');

(async () => {
  const base = await start();
  let fails = 0;
  fails += await require('./night0.test')(base, { useLlm: process.argv.includes('--llm') });
  fails += await require('./edge.test')(base);
  fails += await require('./fuzz.test')(base);
  fails += require('./parser.test');
  fails += require('./phrasings.test');
  server.close();
  console.log(fails ? `\n${fails} FAILURE(S)` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
})();
