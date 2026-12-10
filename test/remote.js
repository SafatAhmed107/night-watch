'use strict';
// Smoke-test a deployed service: node test/remote.js https://your-app.onrender.com
const base = (process.argv[2] || '').replace(/\/+$/, '');
if (!base) {
  console.error('usage: node test/remote.js <base-url>');
  process.exit(2);
}
(async () => {
  const t0 = Date.now();
  const h = await fetch(`${base}/health`);
  console.log(`health: ${h.status} ${await h.text()} (${Date.now() - t0} ms)`);
  const fails = await require('./night0.test')(base, { useLlm: true }); // real English translation, no preload
  process.exit(fails ? 1 : 0);
})();
