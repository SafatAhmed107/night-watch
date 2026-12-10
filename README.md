# Night Watch — Byte City Bank real-time rule engine

RUET CSE Fest 2K27 · Byte City AI Hackathon · Mission 01 (online preliminary).

A stateful HTTP service that plays the bank's real-time fraud rule engine. The grader streams
simulated banking nights to it. For every event the service puts the night back in order,
keeps the ledger (balances, holds, freezes), translates the risk desk's **English** rules into
exact rules, computes history features, runs the decision pipeline and answers synchronously.

## Endpoints
| Method | Path | |
|---|---|---|
| GET | `/health` | `{"status":"ok"}` |
| POST | `/decide` | one event in, one decision out |

## How it works
```
request ─► JSON parse ─► validate (400s) ─► session / account checks
        ─► Night.submit ─► sequencer (buffer out-of-order, gap timeout, duplicates, stale)
        ─► pipeline: money-in │ frozen │ funds │ rules │ hold capacity │ freeze │ apply
        ─► stored response (duplicates replay it exactly)
```
| File | Role |
|---|---|
| `src/server.js` | HTTP server (Node built-in `http`, no framework) |
| `src/validate.js` | Request schema checks → `MISSING_FIELD`, `INVALID_FIELD`, `UNKNOWN_TYPE`, ... |
| `src/night.js` | Per-night state: sequencer, idempotency store, ledger, holds, verdicts, freeze |
| `src/features.js` | Built-in facts and every `f.*` history feature of the keyword table |
| `src/rules/keywords.js` | The keyword table as data (single source of truth) |
| `src/rules/eval.js` | Condition evaluator (strict types, missing ⇒ false) and ruleset runner |
| `src/rules/parser.js` | Offline deterministic parser for the desk's English (Rule Language §1.7) |
| `src/rules/compile.js` | Rule compiler: offline parser + Claude translation, cross-checked and cached |

### Rule translation
1. **Outcome** (decision, reason, freeze, stop) is extracted deterministically from the fixed
   words the desk always uses.
2. **Condition** is translated by an LLM, **DeepSeek** (`deepseek-chat`, JSON mode, temperature 0)
   or **Claude** (`claude-opus-5-5`) if an Anthropic key is set, with the official language
   reference and keyword table as the system prompt. Two translations run in parallel and a
   third breaks ties; results are validated and cached by text.
3. An **offline parser** translates the same text with no network. It is used when no API key is set,
   when the API is slow (5.5 s deadline) or down, and is logged when it disagrees with the LLM.
   A translation that missed the deadline still finishes in the background and is used for later nights.
4. A rule that cannot be translated at all never matches, but the rest of the ruleset keeps
   working (no ruleset-wide 422).

### Concurrency & ordering
Node is single-threaded and every night processes its events strictly one at a time in `seq`
order, so concurrent requests on the same account can never double-spend. Out-of-order events
wait (HTTP held open) until the missing `seq` arrives or `gap_timeout_ms` passes; the missing
seq is then given up and its late copy gets `409 STALE_SEQ`.

### Assumption
When several non-stop rules match, the spec does not say how decisions combine. We use the
most severe decision (DECLINE > HOLD > APPROVE); `reason_codes` lists the matched rules'
fraud reasons in evaluation order, without duplicates (`["NONE"]` if none).

## Run locally
```bash
npm install
DEEPSEEK_API_KEY=... npm start              # key optional: offline parser works without it
npm test                                    # Night 0 replay + edge cases + parser corpus
node test/remote.js https://your-app.onrender.com   # check a deployed service
```
Environment: see `.env.example` (`DEEPSEEK_API_KEY`, `ANTHROPIC_API_KEY`, `LLM_TIMEOUT_MS`, `PORT`, ...).

## Deploy
Any always-on host with **exactly one instance** (state lives in memory). Not serverless.
`Dockerfile`, `render.yaml` (Render) and `railway.json` (Railway) are included.
Deployed on the Render free plan; the service pings its own public URL every 5 minutes
(`RENDER_EXTERNAL_URL`) so it never idles to sleep.

## Tech stack
- Node.js 22, built-in `http` module, all state in memory
- DeepSeek API (OpenAI-compatible, via `fetch`) for rule translation; `@anthropic-ai/sdk` optional
- Docker for deployment

## AI tools used
- **Claude Code** (Anthropic): AI coding assistant used to build this repository
- **DeepSeek API** (`deepseek-chat`): translates rule texts at runtime (Claude API supported as an alternative)

## Credits
Problem statement, rule language and keyword table: RUET CSE Fest 2K27 organisers.
