# Night Watch — Battle Plan (Mission 01, 10 Dec 2026, 6–10 PM BST)

## What we're building (one paragraph)
A **stateful, real-time fraud rule engine** behind `GET /health` and `POST /decide`. The grader streams
many simulated "nights" (sessions). Per night we must: re-order events by `seq`, de-duplicate them, keep a
ledger (balances, holds, freezes), compile **English rules → exact JSON rules** (keyword table), compute
history **features**, run the decision pipeline, and answer synchronously within 8 s.
Grading is **field-by-field exact match**, so correctness > cleverness. No AI fraud logic of our own —
"adding fraud checks of your own makes your answers wrong".

## Score map (100 marks) → where effort goes
| Dimension | Marks | What it really tests |
|---|---|---|
| Facts & features | 18 | ~40 feature formulas + built-ins, windows, null rules, `facts` echo set |
| Rule engine | 14 | NL→rule compile accuracy, priority/stop, operators, strict types |
| Concurrency | 12 | ~30 simultaneous requests on one account → per-session serial lock |
| Out-of-order | 12 | buffer until seq-1 arrives or 1500 ms gap timeout; STALE_SEQ on late copies |
| Consequences (Taka) | 12 | falls out of exact rule application |
| Ledger | 10 | debit/hold/credit/verdict/INTERNAL credit/freeze |
| Idempotency | 9 | duplicate → exact stored response; diff payload → 409 PAYLOAD_MISMATCH |
| Validation | 7 | 400 codes |
| Isolation | 6 | per-session state |

**~70% of marks are deterministic engineering** (ordering, ledger, idempotency, validation, features).
Only the rule *translation* needs AI. Nail the deterministic parts first, they're guaranteed points.

## Architecture
- **Node.js 20 + Fastify (plain JS or TS)**, single process, all state **in memory** (`Map<session_id, Night>`).
  Why: one process = no cross-instance state; JS `typeof` cleanly separates bool vs number (Python's
  `bool ⊂ int` is a trap for strict typing).
- **Hosting: Railway or Fly.io / Render paid, 1 always-on instance.** NOT Vercel/serverless (stateful,
  requests that wait for missing seqs, 48 h uptime). Avoid free tiers that sleep after inactivity.
- **Rule compiler: Claude API** (structured JSON output, temperature 0) with the full keyword table +
  conventions + Night 0 examples in a cached system prompt. Cache compiled rules by `hash(text)`.
  Post-validate: every `fact` must be a known keyword or it's treated as missing (intended by spec);
  ops/values type-checked. Retry once on invalid output; 6 s hard budget, then 422.

## Module layout
```
src/server.js        routes, JSON parse → MALFORMED_JSON, health
src/validate.js      per-type schema → MISSING_FIELD / INVALID_FIELD / UNKNOWN_TYPE / UNKNOWN_ACCOUNT
src/night.js         Night state, seq sequencer (buffer + gap timer), dedup store, per-night mutex
src/pipeline.js      §10.2 steps 1–7, hold capacity per Dhaka hour, verdicts, freeze
src/features.js      every f.* keyword + built-ins (account.balance, txn.*, counterparty.*)
src/rules/compile.js English → AST via Claude, cache, validator
src/rules/eval.js    condition evaluator (strict types, missing ⇒ false, contains_any NFC+lower)
src/rules/keywords.js keyword table (single source of truth for prompt + validator + facts echo)
test/replay.js       replays night0.json and diffs every response field
test/nights/*.json   our own hand-built nights for each edge case
```

## Core algorithms (get these exactly right)
**Sequencer (per night):** `next = last processed seq + 1`.
- Arrival of `seq == next` → process, then drain any buffered `next+1…`.
- Arrival of `seq > next` → buffer the request (keep HTTP open). Start gap timer (`gap_timeout_ms`) for the
  missing `next`; on fire, mark `next` as **given up** and continue draining.
- Arrival of `seq < next`: already processed → duplicate check (same canonical payload → stored response;
  else 409 PAYLOAD_MISMATCH). Given up → 409 STALE_SEQ.
- 400-invalid events never take a seq turn and are not stored. 422 compile failures *do* take the turn and are stored.
- SESSION_START is always alone; unknown session → 400 UNKNOWN_SESSION.

**Pipeline (money events):** credit-in → frozen → insufficient funds (available < amount) → rules →
hold capacity (per Dhaka clock hour of event ts, only final HOLDs consume) → freeze action → apply & store.
`balance_after` = available balance after event.

**Rule evaluation:** sort enabled rules by (priority, id codepoint); evaluate; collect matches in order;
stop on matching stop-rule; no match → default. `facts` = every fact/feature read by any *enabled* rule
(excluding `event.*`), null if missing.
⚠ **Open question:** how decisions combine when several non-stop rules match. Spec doesn't say. Default
assumption: **most severe wins (DECLINE > HOLD > APPROVE), reason_codes = matched rules' reasons in order**.
Ask organisers / check the Participant Guidelines doc (we don't have it!).

**Features:** history = processed, valid, non-duplicate events in seq order. Window `[t−W, t]` inclusive.
Keys: account / customer / card / device / payee. Note per-feature quirks: "current event also counts"
(agents_90m, card_max_120m, cp_senders_30m, senders_15m, senders_to_cp_60m, out_sum_30m_inc) and
"missing vs 0 if none".

**Verdicts:** FRAUD on open HOLD → release; LEGIT → capture (+credit INTERNAL receiver). FRAUD on any
TRANSFER → payee becomes `confirmed_fraud` forever this night.

## Timeline (4 h)
| Time | Who | Task |
|---|---|---|
| 6:15–6:30 | all | Everyone reads both PDFs. Repo + skeleton + deploy a `/health` stub **now** (proves hosting works) |
| 6:30–7:45 | A | Sequencer + idempotency + validation + per-night mutex |
| 6:30–7:45 | B | Pipeline + ledger + verdicts + hold capacity |
| 6:30–7:45 | C | Keyword table + all features + built-ins + evaluator |
| 6:30–7:45 | D | LLM compiler prompt + validator + cache; generate 30+ paraphrase tests |
| 7:45–8:30 | all | Integrate; Night 0 replay passes exactly |
| 8:30–9:30 | all | Edge-case nights: OOO waves, dup, stale, 30-request rush, verdicts, freeze, 422, strict types; load test |
| 9:30–9:45 | — | Final deploy, health check from outside, README (stack + AI tools credited) |
| 9:45–9:55 | — | Submit: base URL, repo (public/shared), commit hash, video |

Deploy early and redeploy often — a dead URL at 10 PM is a zero.

## Things that cost silent marks (checklist)
- [ ] Non-money events: exactly `{"decision":"ACK","reason_codes":["NONE"],"matched_rules":[],"actions":[]}`
- [ ] Duplicate returns *the original* response even after a RULES_UPDATE
- [ ] Payload comparison uses canonical JSON (key order independent)
- [ ] Timestamps parsed strictly (`YYYY-MM-DDTHH:MM:SS+06:00`), else INVALID_FIELD
- [ ] `amount` must be positive integer; booleans aren't numbers
- [ ] `memo` may be absent/null; every other listed field null ⇒ MISSING_FIELD
- [ ] INTERNAL transfer with unknown counterparty A- account ⇒ UNKNOWN_ACCOUNT
- [ ] Money-in credits even frozen accounts
- [ ] Hold capacity counted per Dhaka hour of event ts, never refunded
- [ ] `txn.hour` uses Dhaka time; `first_seen_days` counted on Dhaka calendar
- [ ] Every request answered < 8 s (waiting + compile)
- [ ] Never share the Claude API key in the repo (env var)
- [ ] README lists stack, libraries and AI tools (rulebook requirement)
