'use strict';
// HTTP entry point: GET /health and POST /decide (Problem Statement §5).

const http = require('http');
const { validateEvent, ValidationError, MONEY_IN, MONEY_OUT } = require('./validate');
const { Night } = require('./night');
const { canonical } = require('./util');

const nights = new Map(); // session_id -> Night

function send(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 5 * 1024 * 1024) {
        reject(new Error('too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function decide(raw) {
  let ev;
  try {
    ev = JSON.parse(raw);
  } catch {
    return { status: 400, body: { error: 'MALFORMED_JSON' } };
  }
  if (ev === null || typeof ev !== 'object' || Array.isArray(ev)) return { status: 400, body: { error: 'MALFORMED_JSON' } };

  try {
    validateEvent(ev);
  } catch (e) {
    if (e instanceof ValidationError) return { status: e.status, body: { error: e.code } };
    throw e;
  }

  let night = nights.get(ev.session_id);
  if (!night) {
    if (ev.type !== 'SESSION_START') return { status: 400, body: { error: 'UNKNOWN_SESSION' } };
    night = new Night(ev.session_id, ev.config);
    nights.set(ev.session_id, night);
  }

  if (MONEY_IN.has(ev.type) || MONEY_OUT.has(ev.type)) {
    if (!night.hasAccount(ev.account_id)) return { status: 400, body: { error: 'UNKNOWN_ACCOUNT' } };
    if (ev.type === 'TRANSFER' && ev.rail === 'INTERNAL' && !night.hasAccount(ev.counterparty.account_id)) {
      return { status: 400, body: { error: 'UNKNOWN_ACCOUNT' } };
    }
  }

  // received_at is network arrival time ("no rule and no pipeline step uses it"); a re-sent
  // copy of the same event may carry a different one, so it is not part of the payload identity.
  const { received_at, ...identity } = ev; // eslint-disable-line no-unused-vars
  return night.submit(ev, canonical(identity));
}

const server = http.createServer(async (req, res) => {
  const url = (req.url || '').split('?')[0];
  try {
    if (url === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
      return send(res, 200, { status: 'ok' });
    }
    if (url === '/decide' && req.method === 'POST') {
      const raw = await readBody(req);
      const out = await decide(raw);
      return send(res, out.status, out.body);
    }
    if (url === '/debug/compile' && req.method === 'POST') {
      // Translation inspector for testing. Disabled unless DEBUG_TOKEN is set on the host.
      const token = process.env.DEBUG_TOKEN;
      if (!token || req.headers['x-debug-token'] !== token) return send(res, 404, { error: 'NOT_FOUND' });
      const { analyze, provider } = require('./rules/compile');
      const body = JSON.parse(await readBody(req));
      const texts = (Array.isArray(body.texts) ? body.texts : []).slice(0, 100).map(String);
      const results = new Array(texts.length);
      let next = 0;
      const worker = async () => {
        while (next < texts.length) {
          const i = next++;
          const a = await analyze(texts[i]);
          results[i] = { text: a.text, source: a.source, compiled: a.result, parser: a.parser, parseError: a.parseError, llm: a.llm };
        }
      };
      await Promise.all(Array.from({ length: 5 }, worker));
      return send(res, 200, { provider: provider(), results });
    }
    if (url === '/' && req.method === 'GET') {
      return send(res, 200, { service: 'night-watch', endpoints: ['GET /health', 'POST /decide'] });
    }
    return send(res, 404, { error: 'NOT_FOUND' });
  } catch (e) {
    console.error('request error', e);
    if (!res.headersSent) send(res, 400, { error: 'MALFORMED_JSON' });
  }
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

// Drop nights idle for 6 hours to bound memory over the 48 h evaluation.
setInterval(() => {
  const cutoff = Date.now() - 6 * 3600 * 1000;
  for (const [id, n] of nights) if (n.lastTouched < cutoff && n.buffer.size === 0) nights.delete(id);
}, 10 * 60 * 1000).unref();

// Never let one bad request take the whole service down during the 48 h evaluation.
process.on('uncaughtException', (e) => console.error('uncaughtException', e));
process.on('unhandledRejection', (e) => console.error('unhandledRejection', e));

if (require.main === module) {
  const port = Number(process.env.PORT) || 8080;
  server.listen(port, '0.0.0.0', () => {
    const { provider } = require('./rules/compile');
    console.log(`night-watch listening on :${port}; rule translator: ${provider() || 'offline parser only'}`);
  });
  // Keep-alive: free hosting sleeps after ~15 idle minutes. Pinging our own public URL every
  // 5 minutes keeps the service (and its in-memory nights) awake for the whole evaluation.
  const selfUrl = process.env.KEEPALIVE_URL || process.env.RENDER_EXTERNAL_URL;
  if (selfUrl) {
    setInterval(() => {
      fetch(selfUrl.replace(/\/+$/, '') + '/health').catch((e) => console.warn('keep-alive ping failed', e.message));
    }, 5 * 60 * 1000).unref();
  }
}

module.exports = { server, decide, nights };
