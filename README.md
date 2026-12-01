# Glowleaf Creator Outreach

Upload one Excel workbook → the app validates it, emails every creator, reads their replies from Gmail, negotiates with Gemini's help inside hard business rules, escalates to the manager when needed, and sends one consolidated report within two hours.

Stack: Next.js 16 · Neon Postgres · Gmail API with OAuth (sending and reading replies; Resend optional) · Gemini / Gemma (free tier) · SheetJS · Vercel.

## How it works

| Step | What happens |
|---|---|
| Upload | `Creators` + `Invitations` sheets are validated (sheets, columns, empty fields, emails, unique IDs, creator references, fees, `max_fee ≥ standard_fee`, real future dates). On any error: errors shown on the dashboard, the manager is emailed the list, **no creator is contacted**. Upload the corrected file to continue. |
| Outreach | One email per invitation with campaign, deliverables, deadline and standard fee, sent from the connected Gmail account. Subject: `[INV-001] Glowleaf Skincare collaboration: <campaign>`. Every later email to that creator is sent in the same Gmail conversation, so each creator has one email chain. |
| Replies | Every minute the inbox is checked for mail from creators. A reply is linked to its invitation by (1) the Gmail conversation, (2) the invite ID anywhere in the subject, brackets optional, or (3) the sender being a creator with only one invitation. Mail from anyone other than the invited creator is ignored, as are duplicate fetches and repeated identical replies. |
| Negotiation | Gemini only *reads* the reply (intent + fee) and *words* a reply. `src/lib/negotiation.ts → decide()` makes every decision. Gemini never sees `max_fee`; drafts that mention any other amount or extra terms are discarded and a fixed template is used. |
| Escalation | Exclusivity / usage rights not in the brief → status `ESCALATED`, separate email to the manager, alert on the dashboard with Approve / Reject. The decision is emailed to the creator and negotiation continues. Replies that arrive while the manager decides are held and answered after the decision. Turning a right down ("without exclusivity") is not a request; asking again after a rejection gets a polite "no" instead of a second escalation. |
| Report | At the end of the run (110 minutes, inside the 2-hour window) every `manager_email` in the file gets the report for their own invitations, e.g. `INV-001 \| CONFIRMED \| 12000`. Optional extra recipients typed on the upload page get the full report. |

### Negotiation rules (enforced in code)
- Start at `standard_fee`. Counter in up to two steps (halfway, then `max_fee` as a final offer). **Never above `max_fee`.**
- A fee the creator asks for that is within budget is proposed back; **CONFIRMED only when the creator explicitly accepts a specific fee** that we offered.
- Above budget after the final offer → `DECLINED`.
- Unclear → ask once; still unclear → `DECLINED`.
- No reply → one reminder (30 min); still none → `NO_RESPONSE` (45 min after the reminder).
- "Stop emailing me" / unsubscribe → contact stops immediately, `DECLINED`.
- At report time: replied but not confirmed → `DECLINED`; never replied → `NO_RESPONSE`; waiting on manager → `ESCALATED`.

Reliability: every outgoing email is stored first (outbox) and sent with up to 5 attempts and backoff (in Resend mode the row id is also the idempotency key), with a short pause between sends. Gmail's rate and sending limits (403/429) are retried, not treated as permanent. Failed emails appear as a dashboard alert with a Retry button. Background runs use a lease lock so overlapping cron calls don't collide.

AI fallbacks (`src/lib/ai.ts`), free tier only: each reply is read by `GEMINI_MODEL`, or else the next of `GEMINI_FALLBACK_MODELS` (free lite Gemini models first, then Gemma and gemini-3.5-flash; each has its own free quota), with a 12 s limit per attempt. A model that is over quota, overloaded or retired is skipped for a while (2 hours once its daily quota is used up). If every model fails, the reply waits up to `AI_WAIT_MINUTES` (2) and is then read by a rule-based reader that understands negations ("not ok with 10000", "no deal") and never confirms a fee the creator rejected. To save free quota, replies are worded with fixed templates unless `AI_DRAFTS=on`. A paid backup through Vercel AI Gateway is available but off unless `AI_GATEWAY_MODELS` is set. The model that read each reply is shown in the dashboard activity feed.

## Setup

### 1. Accounts and keys
1. **Neon**: create a project at neon.tech, copy the **pooled** connection string → `DATABASE_URL`.
2. **Google Cloud** (Gmail): create a project → enable **Gmail API** → OAuth consent screen (External, add your own Gmail as a test user) → Credentials → OAuth client ID (Web application) with redirect URI `<APP_URL>/api/auth/google/callback` → `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`. When you click **Connect Gmail**, allow both permissions (read and send). Google shows an "unverified app" warning: choose Advanced → continue. While the app is in Testing mode Google expires the connection after 7 days, so reconnect shortly before an important run.
3. **Resend** (optional): only if you set `EMAIL_MODE=resend`. It needs a verified domain to reach real creators.
4. **Gemini**: API key from Google AI Studio → `GEMINI_API_KEY`.

### 2. Run locally
```bash
cp .env.example .env.local   # fill in the values
npm install
npm run db:migrate
npm run dev
```
Open the app, click **Connect Gmail** (uploads are blocked until Gmail is connected), then upload a workbook. Sample files: `node scripts/make-test-files.mjs` writes `test-data/*.xlsx`.

### 3. Deploy on Vercel
1. Push this folder to GitHub and import it in Vercel (or `npx vercel`).
2. Add every variable from `.env.example` in Vercel → Settings → Environment Variables. Set `APP_URL` to the production URL and a strong `CRON_SECRET`, and keep `ALLOW_TEST_INBOUND=false`. Set `DASHBOARD_PASSWORD` to require a password for the dashboard (without it, anyone with the URL can open it).
3. Add the production callback URL to the Google OAuth client, open the deployed app and click **Connect Gmail**.
4. Run `npm run db:migrate` once against the Neon database.
5. **Background runs**: nothing to set up. While a campaign is active the app wakes itself about once a minute (`/api/cron/wake`, see `src/lib/wake.ts`) to read replies, negotiate, send reminders and the final report; the chain starts on upload and stops after the report. If it ever stops early, opening the dashboard restarts it. `vercel.json` adds a once-a-day backup run, and an external scheduler can optionally call `GET <APP_URL>/api/cron/tick` with `Authorization: Bearer <CRON_SECRET>`.

## Testing without real email
`.env.local` with `EMAIL_MODE=log` (emails recorded, not sent) and `ALLOW_TEST_INBOUND=true` shows a "simulate a creator reply" panel on the dashboard. `npm run db:local` starts an in-process Postgres on port 54329 if you don't have one. Short timers (`REMINDER_AFTER_MINUTES=0.3`, `REPORT_AFTER_MINUTES=4`) let you watch the whole flow in a few minutes.
