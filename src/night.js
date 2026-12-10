'use strict';
// One simulated night: sequencer, idempotency store, ledger and the decision pipeline
// (Problem Statement §6, §8, §10).

const { parseTs } = require('./util');
const { MONEY_IN, MONEY_OUT } = require('./validate');
const { makeResolver, typedKey } = require('./features');
const { runRuleset } = require('./rules/eval');
const { compileRuleset } = require('./rules/compile');

const ACK = () => ({ decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] });
const ok = (body) => ({ status: 200, body });
const err = (status, code) => ({ status, body: { error: code } });

class Night {
  constructor(sessionId, config) {
    this.id = sessionId;
    this.config = config;
    this.gapMs = Number.isInteger(config.gap_timeout_ms) ? config.gap_timeout_ms : 1500;
    this.capacity = config.hold_capacity_per_hour;
    this.balances = new Map(); // account_id -> available balance
    for (const a of config.accounts) this.balances.set(a.account_id, a.balance);
    this.frozen = new Set();
    this.holds = new Map(); // seq -> {account, amount, open, internalTo}
    this.confirmedFraud = new Set(); // typedKey(payee account)
    this.holdUsed = new Map(); // 'YYYY-MM-DDTHH' -> count
    this.ruleset = { default: config.rules && config.rules.default ? config.rules.default : { decision: 'APPROVE', reason: 'NONE' }, rules: [] };
    this.history = []; // {ev, t} of processed valid events, seq order
    this.events = new Map(); // seq -> processed event
    this.responses = new Map(); // seq -> {hash, status, body}
    this.givenUp = new Set();
    this.buffer = new Map(); // seq -> {hash, ev, waiters: []}
    this.nextSeq = 1;
    this.processing = false;
    this.timer = null;
    this.lastTouched = Date.now();
  }

  hasAccount(id) {
    return this.balances.has(id);
  }

  available(id) {
    return this.balances.get(id);
  }

  // ---------------------------------------------------------------- sequencer

  submit(ev, hash) {
    this.lastTouched = Date.now();
    const seq = ev.seq;
    const done = this.responses.get(seq);
    if (done) return Promise.resolve(done.hash === hash ? { status: done.status, body: done.body } : err(409, 'PAYLOAD_MISMATCH'));
    if (this.givenUp.has(seq) || seq < this.nextSeq) return Promise.resolve(err(409, 'STALE_SEQ'));
    const pending = this.buffer.get(seq);
    if (pending) {
      if (pending.hash !== hash) return Promise.resolve(err(409, 'PAYLOAD_MISMATCH'));
      return new Promise((resolve) => pending.waiters.push(resolve));
    }
    return new Promise((resolve) => {
      this.buffer.set(seq, { hash, ev, waiters: [resolve] });
      this.pump();
    });
  }

  async pump() {
    if (this.processing) return;
    this.processing = true;
    try {
      while (this.buffer.has(this.nextSeq)) {
        const seq = this.nextSeq;
        const item = this.buffer.get(seq);
        let res;
        try {
          res = await this.process(item.ev);
        } catch (e) {
          console.error('process error', this.id, seq, e);
          res = ok(ACK());
        }
        this.responses.set(seq, { hash: item.hash, status: res.status, body: res.body });
        this.buffer.delete(seq);
        this.nextSeq = seq + 1;
        for (const w of item.waiters) w(res);
      }
    } finally {
      this.processing = false;
    }
    this.armGapTimer();
  }

  armGapTimer() {
    if (this.buffer.size === 0) {
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      return;
    }
    if (this.timer) return; // already waiting for the missing seq
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.processing) return this.armGapTimer();
      if (this.buffer.size === 0 || this.buffer.has(this.nextSeq)) return this.pump();
      const lowest = Math.min(...this.buffer.keys());
      for (let s = this.nextSeq; s < lowest; s++) this.givenUp.add(s);
      this.nextSeq = lowest;
      this.pump();
    }, this.gapMs);
  }

  // ----------------------------------------------------------------- pipeline

  async process(ev) {
    const t = parseTs(ev.ts).epoch;
    let res;
    switch (ev.type) {
      case 'SESSION_START':
      case 'RULES_UPDATE': {
        const src = ev.type === 'SESSION_START' ? ev.config.rules : ev.rules;
        try {
          this.ruleset = await compileRuleset(src);
          res = ok(ACK());
        } catch (e) {
          console.error('COMPILATION_FAILED', this.id, ev.seq, e.message);
          if (ev.type === 'SESSION_START') this.ruleset = { default: src.default, rules: [] };
          res = err(422, 'COMPILATION_FAILED');
        }
        break;
      }
      case 'ANALYST_VERDICT':
        this.verdict(ev);
        res = ok(ACK());
        break;
      default:
        if (MONEY_IN.has(ev.type)) res = ok(this.moneyIn(ev));
        else if (MONEY_OUT.has(ev.type)) res = ok(this.moneyOut(ev, t));
        else res = ok(ACK());
    }
    this.history.push({ ev, t });
    this.events.set(ev.seq, ev);
    return res;
  }

  moneyIn(ev) {
    this.balances.set(ev.account_id, this.available(ev.account_id) + ev.amount);
    const balance_after = this.available(ev.account_id);
    return {
      decision: 'APPROVE', reason_codes: ['NONE'], matched_rules: [], actions: [], balance_after,
      explanation: `APPROVE: incoming ${ev.type} of ${ev.amount} credited; balance ${balance_after}.`,
    };
  }

  moneyOut(ev, t) {
    const acct = ev.account_id;
    const avail = this.available(acct);
    if (this.frozen.has(acct)) {
      return {
        decision: 'DECLINE', reason_codes: ['ACCOUNT_FROZEN'], matched_rules: [], actions: [], balance_after: avail,
        explanation: `DECLINE: account ${acct} is frozen.`,
      };
    }
    if (avail < ev.amount) {
      return {
        decision: 'DECLINE', reason_codes: ['INSUFFICIENT_FUNDS'], matched_rules: [], actions: [], balance_after: avail,
        explanation: `DECLINE: available balance ${avail} is lower than amount ${ev.amount}.`,
      };
    }

    const resolve = makeResolver({ ev, t, history: this.history, night: this });
    const r = runRuleset(this.ruleset, resolve);
    let decision = r.decision;
    let reason_codes = r.reason_codes;

    if (decision === 'HOLD') {
      const ts = parseTs(ev.ts);
      const bucket = `${ts.date}T${ts.hour}`;
      const used = this.holdUsed.get(bucket) || 0;
      if (used >= this.capacity) {
        decision = 'APPROVE';
        reason_codes = ['HOLD_CAPACITY_EXCEEDED'];
      } else {
        this.holdUsed.set(bucket, used + 1);
      }
    }

    const actions = [];
    if (decision === 'DECLINE' && r.freeze) {
      actions.push({ type: 'FREEZE', account_id: acct });
      this.frozen.add(acct);
    }

    const internalTo = ev.type === 'TRANSFER' && ev.rail === 'INTERNAL' ? ev.counterparty.account_id : null;
    if (decision === 'APPROVE') {
      this.balances.set(acct, avail - ev.amount);
      if (internalTo && this.balances.has(internalTo)) this.balances.set(internalTo, this.available(internalTo) + ev.amount);
    } else if (decision === 'HOLD') {
      this.balances.set(acct, avail - ev.amount);
      this.holds.set(ev.seq, { account: acct, amount: ev.amount, open: true, internalTo });
    }
    const balance_after = this.available(acct);

    const factStr = Object.entries(r.facts).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ');
    const by = r.matched_rules.length ? `by ${r.matched_rules.join(', ')}` : 'by default';
    return {
      decision, reason_codes, matched_rules: r.matched_rules, actions, balance_after, facts: r.facts,
      explanation: `${decision} ${by} (${reason_codes.join(', ')})${factStr ? '; facts: ' + factStr : ''}.`,
    };
  }

  verdict(ev) {
    const ref = this.events.get(ev.ref_seq);
    if (!ref) return;
    const hold = this.holds.get(ev.ref_seq);
    if (hold && hold.open) {
      hold.open = false;
      if (ev.verdict === 'FRAUD') {
        this.balances.set(hold.account, this.available(hold.account) + hold.amount);
      } else if (hold.internalTo && this.balances.has(hold.internalTo)) {
        this.balances.set(hold.internalTo, this.available(hold.internalTo) + hold.amount);
      }
    }
    if (ev.verdict === 'FRAUD' && ref.type === 'TRANSFER') {
      this.confirmedFraud.add(typedKey(ref.counterparty.account_id));
    }
  }
}

module.exports = { Night };
