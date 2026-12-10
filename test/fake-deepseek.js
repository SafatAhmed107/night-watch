'use strict';
// Fake DeepSeek endpoint for offline tests. MODE=ok|slow|nobalance
const http = require('http');
const mode = process.env.MODE || 'ok';
const L = (fact, op, value) => ({ fact, op, value });
http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => (b += c));
  req.on('end', () => {
    const body = JSON.parse(b);
    const okShape = req.headers.authorization === 'Bearer test-key' && body.response_format.type === 'json_object' && body.messages[0].role === 'system';
    if (!okShape) { res.writeHead(400); return res.end('bad request shape'); }
    if (mode === 'nobalance') { res.writeHead(402); return res.end('{"error":{"message":"Insufficient Balance"}}'); }
    const text = body.messages[1].content;
    const when = text.includes('50000')
      ? { all: [L('f.mins_since_sim_swap', 'lte', 60), L('counterparty.is_new', 'eq', true), { any: [L('event.amount', 'gte', 50000), L('f.out_count_10m', 'gte', 1)] }] }
      : { all: [L('f.failed_logins_45m', 'gte', 2), L('f.mins_since_sim_swap', 'lte', 60)] };
    const content = JSON.stringify({ when, then: { decision: 'HOLD', reason: 'NONE', freeze: false }, stop: false });
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    }, mode === 'slow' ? 9000 : 200);
  });
}).listen(Number(process.env.FAKE_PORT || 18300));
