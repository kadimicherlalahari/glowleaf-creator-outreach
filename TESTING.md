# Testing

The test plan follows the types of testing in Atlassian's guide
"The different types of software testing": many fast automated low-level tests, a few expensive
end-to-end ones, plus smoke, performance, acceptance and exploratory testing.

| Type (Atlassian) | What it checks here | File | Command | Needs |
|---|---|---|---|---|
| 1. Unit | 110 tests: the 70-case validation matrix (`tests/validation-matrix.test.ts`: every way a workbook can be wrong, plus unusual-but-valid files) and single functions: validation rules, date and fee parsing, Gmail address matching, the negotiation rules (`decide`), the AI-draft safety check, the rule-based reply reader, email templates, report format | `tests/unit.test.ts` | `npm run test:unit` | nothing |
| 2. Integration | Modules working with a real Postgres: upload → database → outbox → invites sent; reply matching (thread, subject, +alias, duplicates, strangers); the lease lock; send failures, retries and Retry | `tests/integration.test.ts` | `npm run test:integration` | nothing (in-memory Postgres) |
| 3. Functional | The brief's business requirements, by outcome only, using the 11 test-kit scenarios: right statuses, right fees, never above max, escalations to the right manager, one reminder, opt-out stops contact, nothing before the deadline, per-manager reports in the exact format, late replies ignored | `tests/functional.test.ts` | `npm run test:functional` | nothing |
| 4. End-to-end | The production build in a complete environment, used only over HTTP like a person would: bad files, valid upload with no owner email, replies, the dashboard alert, Approve, a stranger's reply, then (no clicks) reminder, NO_RESPONSE and both reports via the self-wake loop, dashboard numbers | `tests/e2e.mjs` | `npm run test:e2e` | ~4 min |
| 5. Acceptance | The whole system against the brief, with real Gmail, real Gemini and real inboxes | `TEST-KIT.md` + `test-kit/*.xlsx` | manual | ~2 h |
| 6. Performance | Validation speed for 100 / 500 / 2,000-row workbooks, dashboard API latency under 60 concurrent-ish requests | `tests/performance.mjs` | `npm run test:perf -- <url>` | a running app for the load part |
| 7. Smoke | Right after a deploy: page and API load, Gmail connected, bad uploads refused, secret-protected endpoints refuse strangers, test endpoint disabled in production | `tests/smoke.mjs` | `npm run test:smoke` | the deployed app |
| Stress (205 scenarios) | Every negotiation path, edge case and attack, graded per scenario, with AI-reading accuracy and an AI-judge score for every AI-written reply; offline with real Gemini, or live through Gmail with a Google Apps Script creator bot | `tests/stress/`, `STRESS-TEST.md` | `node tests/stress/simulate.mjs --part 1` | real Gemini key |
| Exploratory | "Try to break it" session | `TEST-KIT.md` (last section) | manual | ≤ 2 h |

`npm test` runs unit + integration + functional (about 10 seconds, fully offline: emails are logged, Gemini is
replaced by the rule-based reader, the database is in memory).

The automated tests never send real emails and never touch the live database.
Smoke and performance only read from the live app (performance sends 60 dashboard requests).

## Bugs the tests found (all fixed)

- A text file renamed to `.xlsx` was reported as "missing columns"; it is now "not a valid Excel workbook".
- When a file was too broken to read any `manager_email` (missing sheet or column, invalid manager address),
  nobody received the correction email. Manager emails are now read even from broken sheets, and if there
  are none the brand's own (sender) inbox is told.

## Latest results

Run on 1 Dec 2026, after the brand-manager dashboard update, against the production build and the live deployment.

| Type | Result |
|---|---|
| Unit (incl. 70-case validation matrix) | 110 / 110 passed |
| Integration | 15 / 15 passed |
| Functional (11 test-kit scenarios, 2 managers + extra recipient) | 11 / 11 passed |
| End-to-end (production build, self-wake loop, no clicks after approval) | 12 / 12 steps passed |
| Smoke (live) | 8 / 8 passed |
| Performance: validation | 2,000 creators + 2,000 invitations in ~55 ms |
| Performance: live dashboard API, 60 requests, 6 concurrent | p50 136 ms, p95 303 ms, 0 errors (before the fix: p50 5.7 s, p95 7.9 s) |
| Acceptance (live Gmail, `TEST-KIT.md`) | to be run manually |

The performance test caught a slow dashboard: the app ran in Washington (iad1) while the database is in
Singapore, and the dashboard made ~20 queries one after another. Fixed by pinning the functions to
Singapore (`vercel.json` → `regions: ["sin1"]`) and running the dashboard queries in parallel.
