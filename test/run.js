'use strict';
const { start, server } = require('./harness');

(async () => {
  const base = await start();
  let fails = 0;
  fails += await require('./night0.test')(base, { useLlm: process.argv.includes('--llm') });
  try { fails += await require('./edge.test')(base); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }
  server.close();
  console.log(fails ? `\n${fails} FAILURE(S)` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
})();
