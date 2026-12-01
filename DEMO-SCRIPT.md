# Demo video script (about 6–8 minutes)

**Before recording**
- Open these tabs:
  1. The dashboard: https://glowleaf-creator-outreach-iota.vercel.app
  2. The creator Gmail (chalolahari)
  3. The manager Gmail (useitfortrail18)
  4. The school Gmail (the sender)
  5. The GitHub repo
- Have ready: `test-kit/04-empty-and-bad-values.xlsx` and a small valid file. `test-data/live-test.xlsx` works,
  but **edit its manager_email column to useitfortrail18@gmail.com** so the manager isn't the sender.
- To show the report without waiting 2 hours, use the report that already arrived from today's run
  (school inbox: "Final outreach report: Winter Glow Serum, Hydra Night Cream").

---

### 1. Intro (30 s)
"This is the Glowleaf Creator Outreach app. A brand manager uploads an Excel file of creators and invitations.
The app emails every creator, reads their replies with Gemini AI, negotiates within fixed budget rules, asks
the manager when a creator wants something outside the brief, and sends each manager a formal report within
two hours. It's built with Next.js, deployed on Vercel, uses Neon Postgres, and sends through Gmail."

### 2. The dashboard (45 s)
Show the top of the page.
"The first thing a brand manager sees: outreach done, confirmed, in progress, and rejected, for all runs or
for one run. Below that are *my action points*, things that need a decision, and *mails sent to you*, so the
manager doesn't have to dig through their inbox. The 'Live' badge shows it refreshes every few seconds."

### 3. Validation: a broken file (60 s)
Upload `04-empty-and-bad-values.xlsx`.
"This file has an empty name, a bad email, a text fee, a negative fee, a max fee below the standard fee and
an empty campaign. The app rejects it, lists every problem with its sheet and row, contacts no creator, and
emails the manager." Switch to the manager inbox and show the "Action needed: corrections required" email.

### 4. A valid run (90 s)
Upload the valid file. Leave "Extra report recipients" empty and say it's optional.
"Every manager in the file gets the report for their own campaigns automatically."
Show the run tracker (Validated → Invites sent → Negotiating → Waiting for 2h mark → Report sent).
Switch to the creator Gmail: show the invitation (campaign, deliverables, deadline, fee, invite ID in the subject).

### 5. Negotiation with AI (2 min)
In the creator Gmail, reply inside the conversations:
- Creator 1: `Could you do 14000?` → after about a minute the app answers that it can agree to 14000 and asks
  for confirmation. Reply `Yes, I accept 14000` → confirmed, and confetti on the dashboard.
- Creator 2: `Happy at 8000 but I need 3 months exclusivity` → the app sends a holding reply. On the
  dashboard it appears under *Your action points*, and the manager gets an approval email. Click **Approve**
  (add a note). The creator gets the decision email.
- Creator 3: `Not interested, thanks` → DECLINED.
- Creator 4: no reply → explain the reminder after 30 minutes, then NO_RESPONSE.
Point at the email activity feed: "🤖 shows how Gemini read each reply. The rules decide; the AI never
sees the max fee and can't offer more than it."

### 6. The final report (45 s)
Open today's report in the school inbox.
"At the end of the run each manager gets this formal report: a summary, confirmed collaborations, why each
other creator didn't confirm, next steps, and the exact status lines `INV-001 | CONFIRMED | 12000`."

### 7. Reliability and testing (60 s)
Open GitHub → `TESTING.md`.
"Testing follows Atlassian's types of testing:
- Unit: 119 tests, including 70 broken-file cases.
- Integration with a real database.
- Functional: business rules.
- End-to-end on the production build.
- Smoke and performance on the live site.
- A stress test of 205 creator scenarios, including prompt injection, opt-outs, duplicates and other languages."
Optionally open `test-results/stress-sim-part2-…html`: 102/102 scenarios passed.
"Testing also found and fixed real problems. For example, the dashboard was slow because the server and the
database were in different countries. Moving the server cut the response time from 8 seconds to 0.3."

### 8. Close (15 s)
"Everything runs on its own: the app wakes itself every minute while a campaign is running, so emails,
replies, reminders and the report need no one at the keyboard. Thank you."

---

**Avoid during the demo**
- Uploading the same file twice while it's running: the invite IDs are in use, so it's refused (this is correct, but confusing on camera).
- Running the stress simulation: today's Gemini quota is used up. Replies still work through the fallback reader,
  but the AI summaries will say "(rules)" instead of "(gemini)" until about 1:30 PM IST tomorrow.
