# Night Watch: Byte City Bank's real-time fraud rule engine

**RUET CSE Fest 2K27 · Byte City AI Hackathon · Mission 01 (online preliminary round)**

Live service: **https://night-watch-mf7g.onrender.com** (`GET /health` → `{"status":"ok"}`)

This README is written so that someone who has never seen the competition can understand
**what the challenge is**, **what the rules are**, and **how our solution works**.

---

## Contents
1. [The competition in one minute](#1-the-competition-in-one-minute)
2. [The story](#2-the-story)
3. [What we had to build](#3-what-we-had-to-build)
4. [The four hard parts ("the twist")](#4-the-four-hard-parts-the-twist)
5. [How the grader runs a night](#5-how-the-grader-runs-a-night)
6. [Bank rules we must follow](#6-bank-rules-we-must-follow)
7. [How we are scored](#7-how-we-are-scored)
8. [How our solution works](#8-how-our-solution-works)
9. [One example, start to finish (Night 0)](#9-one-example-start-to-finish-night-0)
10. [How we tested it](#10-how-we-tested-it)
11. [Deployment](#11-deployment)
12. [Code map](#12-code-map)
13. [Run it yourself](#13-run-it-yourself)
14. [Tech stack, AI tools, credits](#14-tech-stack-ai-tools-credits)

---

## 1. The competition in one minute

| | |
|---|---|
| Round | Online preliminary (Mission 01), Thursday 10 December 2026 |
| Build window | 6:00 PM – 10:00 PM (Bangladesh time). Submissions lock at 10:00 PM |
| What we submit | The URL of our deployed service, this GitHub repository, and an explanation video |
| What gets judged | An automated grader sends thousands of banking events to our service and compares every answer with the correct one |
| Evaluation | 48 hours (10 Dec 10 PM – 12 Dec 10 PM). The service must stay online the whole time |
| Results | Top 40 teams announced 14 Dec 10 PM; onsite final at RUET, 1–2 Jan 2027 |
| Score | 100 marks over nine areas, plus "Taka saved"; the video only breaks ties |

There is **no frontend**. The product is an **API**: a program on a server that receives events as
JSON and answers each one with a decision as JSON. No changes or redeploys are allowed after 10 PM.

## 2. The story

It's 10 PM in the fictional Byte City. Salaries have just landed, it's wedding season, and
remittances are pouring in from abroad, so the bank's apps are busier than ever. A fraud crew picks
tonight to attack: account takeovers, money-mule chains, scam calls to elderly customers, stolen cards,
and long-dormant accounts suddenly waking up.

The bank's **risk desk** writes the fraud rules, in plain English, and changes them during the night as
the crew changes tactics. **Our job is to be "Night Watch", the engine that enforces those rules.**
Every event of the night (logins, SIM swaps, transfers, card payments...) passes through our API, and
we must answer **APPROVE**, **HOLD** (send it to a human analyst) or **DECLINE**, correctly and instantly.

All customers and data are synthetic; nothing is real.

## 3. What we had to build

One HTTP service with two endpoints:

| Method | Path | What it does |
|---|---|---|
| `GET` | `/health` | Returns `{"status":"ok"}`. The grader checks this before starting |
| `POST` | `/decide` | Receives **one event** and returns **one decision** |

For every event the service must:
1. **put the event in its correct place** in the night's order;
2. **remember the bank's state** for that night: balances, holds, frozen accounts and the full history;
3. **read the live rules**, which arrive as **English sentences**, turn each into an exact rule, and evaluate them;
4. **return the one correct answer** directly in the HTTP response.

Each night has its own `session_id`. Nothing carries over between nights, and several nights run at the same time.

**Event types** the grader sends:
`SESSION_START` (night begins: accounts, balances, rules), `RULES_UPDATE` (new ruleset mid-night),
`LOGIN`, `SIM_SWAP`, `DEVICE_CHANGE`, `PASSWORD_RESET`, `BENEFICIARY_ADD` (account activity),
`TRANSFER`, `CARD_TXN`, `MFS_CASHOUT`, `BILL_PAY` (money out),
`SALARY_CREDIT`, `REMITTANCE_IN` (money in),
`ANALYST_VERDICT` (a human analyst says a held payment was FRAUD or LEGIT), and `SESSION_END`.

**Possible answers:**
- `ACK` for non-money events (logins, rule updates and so on);
- `APPROVE` / `HOLD` / `DECLINE` for money events, with `reason_codes` (e.g. `ACCOUNT_TAKEOVER`,
  `MULE_ACTIVITY`, `CARD_TESTING`, `INSUFFICIENT_FUNDS`), the rules that matched, any action such as
  `FREEZE`, the balance afterwards, and the **facts** the rules looked at;
- error codes for bad input, such as `400 MISSING_FIELD`, `400 UNKNOWN_SESSION`, `409 PAYLOAD_MISMATCH`
  and `409 STALE_SEQ`.

## 4. The four hard parts ("the twist")

| Challenge | What it means |
|---|---|
| **Rules are written in English and change mid-night** | e.g. *"If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover."* We must turn that into an exact condition, on the spot. The wording is different every time. |
| **Money is real** | Up to ~30 payments from the same account can arrive at the same instant. Approve one too many and the bank loses money. |
| **Delivery is messy** | Events arrive **out of order**, **twice**, **late**, or **never**. We must reorder them ourselves and never wait forever. |
| **Mistakes have consequences** | If we let a fraudster through, they come back later the same night with another attack. Every Taka saved or lost is counted. |

## 5. How the grader runs a night

- Events in a night are numbered `seq = 1 … N`. `seq 1` is always `SESSION_START`, and `N` is `SESSION_END`.
- Events may arrive out of order (in "waves", up to 100 ms apart).
- **Duplicates** (same `seq`, same content) must get **exactly the same answer as the first time**, even if the rules changed since.
- **Gap timeout: 1500 ms.** If an event is missing, we wait at most 1.5 s, then give up on it. If it arrives later anyway, the answer is `409 STALE_SEQ`.
- **Each request must be answered within 8 seconds**, or every check on that event fails.
- **Rush hour:** bursts of up to ~30 simultaneous requests.

## 6. Bank rules we must follow

**Money:** only `SALARY_CREDIT` and `REMITTANCE_IN` bring money in. Every other event with an amount
takes money out. `APPROVE` debits the money, `HOLD` reserves it until an analyst decides, and `DECLINE`
changes nothing.

**The decision pipeline.** Every new money event goes through these steps, in this order:

| # | Step | Result |
|---|---|---|
| 1 | Money coming in? | Credit it, `APPROVE` (even into a frozen account) |
| 2 | Account frozen? | `DECLINE` `ACCOUNT_FROZEN` |
| 3 | Not enough available balance? | `DECLINE` `INSUFFICIENT_FUNDS` |
| 4 | **Rule engine** | Evaluate the live rules in priority order |
| 5 | Hold capacity | Analysts can only take N holds per hour; if full, the HOLD becomes `APPROVE` `HOLD_CAPACITY_EXCEEDED` |
| 6 | Freeze | If the final decision is DECLINE and a matched rule says "freeze", the account is frozen for the rest of the night |
| 7 | Apply and store | Update the ledger and store the answer (for duplicates) |

**Analyst verdicts:** `FRAUD` on an open hold returns the money to the sender; `LEGIT` completes the
payment. `FRAUD` on a transfer also marks that payee as a confirmed fraudster for the rest of the night.

**The rule language:** each rule has a condition built from `all` / `any` / `not` and comparisons such
as `gte`, `lt`, `in` and `contains_any`, applied to facts from a **keyword table**. That table has about
100 entries: event fields (`event.amount`), customer data (`event.customer.segment`), and history
features such as `f.failed_logins_45m` (failed logins in the last 45 min), `f.mins_since_sim_swap` and
`f.out_count_10m` (outgoing payments in the last 10 min).

## 7. How we are scored

Every field of every answer is checked: status/error code, decision, reason codes, matched rules,
actions, balance and every fact.

| Area | Marks | What it tests |
|---|---|---|
| Facts & features | 18 | History features computed correctly |
| Rule engine | 14 | English rules translated and applied correctly |
| Concurrency | 12 | Simultaneous payments never overspend |
| Out-of-order handling | 12 | Reordering, gap timeout, late events |
| Consequences (Taka) | 12 | Money saved from fraud vs honest customers blocked |
| Ledger | 10 | Balances, holds, verdicts |
| Idempotency | 9 | Duplicates get identical answers |
| Validation | 7 | Bad input gets the right error |
| Isolation | 6 | Nights never affect each other |

Ranking: total score first, then total Taka saved, then the explanation video.

**Taka saved** = Taka of fraud stopped − 1.5 × Taka of honest payments stopped. Blocking everything scores 0.
Applying the official rules exactly scores full marks.

---

## 8. How our solution works

```
HTTP request
  │
  ├─ 1. Parse JSON ─────────────── bad JSON        → 400 MALFORMED_JSON
  ├─ 2. Validate fields ────────── missing/wrong   → 400 MISSING_FIELD / INVALID_FIELD / UNKNOWN_TYPE
  ├─ 3. Find the night ─────────── unknown session → 400 UNKNOWN_SESSION / UNKNOWN_ACCOUNT
  │
  ├─ 4. SEQUENCER (per night)
  │      • already answered?        → replay the stored answer exactly (duplicate)
  │      • same seq, different body → 409 PAYLOAD_MISMATCH
  │      • arrived too early?       → park it, keep the HTTP request open
  │      • missing seq > 1.5 s      → give it up; a late copy gets 409 STALE_SEQ
  │
  ├─ 5. PROCESS strictly one event at a time, in seq order
  │      SESSION_START / RULES_UPDATE → translate the English rules (below) → ACK
  │      money event → pipeline: money-in │ frozen │ funds │ RULES │ hold capacity │ freeze │ ledger
  │      ANALYST_VERDICT → release or capture the hold, mark fraudster payee
  │
  └─ 6. Store the answer under its seq, send it back
```

### 8.1 Ordering and concurrency
Each night has a **sequencer**. If event 4 arrives before event 3, event 4's HTTP request is simply kept
open (not answered yet) until 3 arrives. Then 3 and 4 are processed in order, and both requests get their
answers. If 3 never arrives, a 1.5 s timer gives it up so the night continues.

Node.js runs our code on **one thread**, and each night handles **one event at a time**. So when 30
payments hit the same account at once, they are checked one after another against the true balance.
Double-spending is impossible.

### 8.2 Translating English rules into exact rules (the AI part)
A rule like *"If the customer has failed to log in 2 or more times in the 45 minutes before this event,
and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and
keep checking the rest"* becomes:

```json
{ "when": { "all": [
    { "fact": "f.failed_logins_45m",   "op": "gte", "value": 2 },
    { "fact": "f.mins_since_sim_swap", "op": "lte", "value": 60 } ] },
  "then": { "decision": "HOLD", "reason": "ACCOUNT_TAKEOVER", "freeze": false },
  "stop": false }
```

How we do it:
1. **The outcome** (HOLD/DECLINE/APPROVE, reason, freeze, stop) is read by fixed patterns, because the
   desk always uses the same phrases for it.
2. **The condition** is translated **three times in parallel**:
   - **twice by DeepSeek** (an AI model, `deepseek-chat`), given the official rule-language manual and
     keyword table as instructions;
   - **once by our own offline parser**, hand-written code that understands the desk's sentence patterns
     and needs no internet.
3. **Voting:** if any two of the three agree, that answer wins. If none agree, the parser's answer wins.
4. **Safety net:** if the AI is slow (4 s deadline) or down, the parser's answer is used alone. A slow
   AI answer still finishes in the background and is cached for later nights.
5. Results are **cached** by sentence, so the same rule is never translated twice.
6. A rule that cannot be translated at all never matches, but the other rules keep working.

### 8.3 Features and facts
History features such as "failed logins in the last 45 minutes" or "total sent in the last 30 minutes"
are computed from the night's full event history at the moment of each event. Every answer includes the
**facts** the rules read, so a reviewer can see why a decision was made.

### 8.4 One assumption we made
When several non-stopping rules match, the spec doesn't say how to combine them. We take the **most
severe** decision (DECLINE > HOLD > APPROVE) and list every matched rule's reason in order.

## 9. One example, start to finish (Night 0)

Night 0 is the practice night published with the problem (`Night_Watch_Night_0.json`). Account
**A-113** starts with **80,000 Taka**.

| seq | Event | Our answer |
|---|---|---|
| 1 | SESSION_START with rule R-ATO-02 | ACK |
| 2 | LOGIN failed, 22:40 | ACK |
| 4 | SIM_SWAP, 23:05 (**arrives before seq 3**) | held open, waiting for 3... |
| 3 | LOGIN failed, 23:03 (arrives late) | ACK, then 4 is processed → ACK |
| 5 | RULES_UPDATE: new R-ATO-02 and **R-ATO-03** (the English sentence above) | ACK |
| 6 | TRANSFER **15,000 Taka** to "Rakib Traders", a payee never paid before | **HOLD, ACCOUNT_TAKEOVER, R-ATO-03** |
| 7 | SESSION_END | ACK |

Why HOLD? The SIM was swapped **15 minutes** earlier (≤ 60) and there were **2 failed logins** in the
last 45 minutes (≥ 2), so R-ATO-03 matches. R-ATO-02 (DECLINE + freeze) does **not** match: the amount
is under 50,000 and there was no other payment in the previous 10 minutes. Balance afterwards:
**65,000 available** (15,000 reserved). Our service gives exactly the official expected answer for all
7 deliveries.

## 10. How we tested it

| Test | Result |
|---|---|
| Night 0 replay (official expected answers) | 7 / 7 identical, locally and on the live server |
| Edge cases: validation errors, duplicates, out-of-order, gap timeout, stale seq, freeze, hold capacity, verdicts, strict types | all pass |
| Rule-translation corpus: 85 different English wordings covering the keyword table | offline parser 85 / 85; DeepSeek 168 / 170 exact (the 2 others are equivalent) |
| Random "fuzz" nights: 12 generated nights, each played once in order and once shuffled, with duplicates and simultaneous waves | every answer identical |
| Rush: 30 × 3,000 Taka at once on a 50,000 balance (live server) | 16 approved, 14 `INSUFFICIENT_FUNDS`, never overspent, slowest reply ~0.2 s |

Run them with `npm test` (local) or `node test/remote.js <url>` (against a deployed server).

## 11. Deployment
- Hosted on **Render** (free plan), as a Docker container with **exactly one instance**, because all
  state lives in memory.
- Free servers fall asleep after ~15 idle minutes, so the service **pings itself every 5 minutes**, and
  an external UptimeRobot monitor pings `/health` as a backup.
- Auto-deploy is switched off for the evaluation window, so the running code never changes.

## 12. Code map
| File | Role |
|---|---|
| `src/server.js` | HTTP server (Node's built-in `http`, no framework), routing, keep-alive ping |
| `src/validate.js` | Request checks → `MISSING_FIELD`, `INVALID_FIELD`, `UNKNOWN_TYPE`, ... |
| `src/night.js` | One night: sequencer, duplicate store, ledger, holds, verdicts, freeze, pipeline |
| `src/features.js` | Built-in facts and every `f.*` history feature from the keyword table |
| `src/rules/keywords.js` | The keyword table as data |
| `src/rules/eval.js` | Evaluates conditions (strict types; missing value ⇒ false) and runs a ruleset |
| `src/rules/parser.js` | Offline English → rule parser |
| `src/rules/compile.js` | Rule compiler: DeepSeek ×2 + parser, voting, deadline, cache |
| `src/rules/reference.txt` | The official rule-language text given to the AI as instructions |
| `test/` | Night 0 replay, edge cases, parser and phrasing corpus, fuzz test, live checks |

## 13. Run it yourself
```bash
npm install
DEEPSEEK_API_KEY=... npm start              # the key is optional: the offline parser works without it
npm test                                    # Night 0 replay + edge cases + fuzz + parser corpus
node test/remote.js https://night-watch-mf7g.onrender.com   # check the deployed service
```
Settings: see `.env.example` (`DEEPSEEK_API_KEY`, `ANTHROPIC_API_KEY`, `LLM_TIMEOUT_MS`, `PORT`, ...).

## 14. Tech stack, AI tools, credits
- **Node.js 22**, built-in `http` module, all state in memory, no database
- **DeepSeek API** (`deepseek-chat`, JSON mode, temperature 0) for rule translation;
  the Claude API (`claude-opus-5-5`) is supported as an alternative if an Anthropic key is set
- **Docker** + **Render** for hosting

**AI tools used:** Claude Code (Anthropic) as the coding assistant that helped build this repository;
the DeepSeek API at runtime to translate rule texts.

**Credits:** problem statement, rule language, keyword table and Night 0 data by the RUET CSE Fest 2K27
organisers.
