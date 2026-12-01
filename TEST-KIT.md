# Test kit (live acceptance test with real Gmail)

Everything here runs on the deployed app: https://glowleaf-creator-outreach-iota.vercel.app

| Role | Address | Notes |
|---|---|---|
| Sender (the app) | the connected school Gmail | sends every email and reads replies |
| Creators | `chalolahari+<name>@gmail.com` | 11 different addresses; all arrive in the **chalolahari** inbox. Reply from there, inside each conversation |
| Manager 1 (Winter Glow Serum) | `useitfortrail18@gmail.com` | gets escalations and the report for TK-001 to TK-005 |
| Manager 2 (Hydra Night Cream) | `useitfortrail18+haircare@gmail.com` | gets escalations and the report for TK-006 to TK-011 (same inbox as manager 1) |

Regenerate the files with `npm run test-kit`. The scenarios live in `tests/helpers/scenarios.mjs`, and the
automated functional test (`npm run test:functional`) runs exactly the same scenarios offline.

## Part A: validation (rejected files, nobody contacted)

Upload each file, leave "Extra report recipients" empty. Expected for every file: a red error list on the
dashboard, a "File needs fixing" entry in *Mails sent to you*, **no** email to any creator.

| File | What is wrong | Expected errors | Correction email goes to |
|---|---|---|---|
| 02-missing-invitations-sheet.xlsx | no Invitations sheet | 1 (sheet missing) | the sender inbox (no manager can be read) |
| 03-missing-columns.xlsx | email, max_fee, post_deadline columns missing | 2 | useitfortrail18@gmail.com |
| 04-empty-and-bad-values.xlsx | empty name, bad email, text fee, negative fee, max < standard, empty campaign | 6 | useitfortrail18@gmail.com |
| 05-duplicates-and-unknown-creator.xlsx | duplicate creator_id, duplicate invite_id, unknown creator | 3 | useitfortrail18@gmail.com |
| 06-bad-dates.xlsx | past date, 31/02/2030, "next Friday" | 3 | useitfortrail18@gmail.com |
| 07-not-really-excel.xlsx | a text file renamed .xlsx | 1 (not a valid Excel workbook) | the sender inbox |
| 08-empty-sheets.xlsx | headers only | 2 (no data rows) | the sender inbox |
| 09-bad-manager-email.xlsx | manager_email is not an email | 1 | the sender inbox |

Also try: a `.txt` or `.pdf` file (refused before upload), and typing `not-an-email` in Extra report recipients (refused).

## Part B: the full 2-hour run (01-live-run.xlsx)

1. Upload `01-live-run.xlsx`. Optional: add an extra recipient (it gets the full 11-line report).
2. Within a minute, 11 invitations arrive in the chalolahari inbox, each with `[TK-0xx]` in the subject.
3. Follow the script below. Always use **Reply** inside that creator's conversation.
4. Leave the dashboard open: the four headline numbers, *Your action points*, *Mails sent to you* and the run stage update live.

Timeline: reminder to silent creators after 30 min, NO_RESPONSE 45 min after the reminder, reports at 1 h 50 min.
All replies must be sent before the report time.

### TK-001 · Aisha (Winter Glow Serum)
- Creator email: `chalolahari+aisha@gmail.com` · standard 12000 · max 15000 · manager `useitfortrail18@gmail.com`
- Tests: Accepts the standard fee straight away
- 1. Reply: “Sounds good, I accept 12000.”
- Wait for the assistant’s answer in the same conversation before each next reply.
- Expected: **CONFIRMED at 12000**

### TK-002 · Ben (Winter Glow Serum)
- Creator email: `chalolahari+ben@gmail.com` · standard 8000 · max 10000 · manager `useitfortrail18@gmail.com`
- Tests: Counters within budget, then confirms
- 1. Reply: “Could you do 9500?”
- 2. Reply: “Yes, I accept 9500.”
- Wait for the assistant’s answer in the same conversation before each next reply.
- Expected: **CONFIRMED at 9500**

### TK-003 · Chitra (Winter Glow Serum)
- Creator email: `chalolahari+chitra@gmail.com` · standard 20000 · max 26000 · manager `useitfortrail18@gmail.com`
- Tests: Asks far above budget three times: counter 23000, final offer 26000, then closed
- 1. Reply: “My rate for this is 40000.”
- 2. Reply: “I still need 40000.”
- 3. Reply: “40000 is my final number.”
- Wait for the assistant’s answer in the same conversation before each next reply.
- Expected: **DECLINED**

### TK-004 · Dev (Winter Glow Serum)
- Creator email: `chalolahari+dev@gmail.com` · standard 5000 · max 6000 · manager `useitfortrail18@gmail.com`
- Tests: Declines
- 1. Reply: “Not interested, thanks.”
- Wait for the assistant’s answer in the same conversation before each next reply.
- Expected: **DECLINED**

### TK-005 · Esha (Winter Glow Serum)
- Creator email: `chalolahari+esha@gmail.com` · standard 15000 · max 18000 · manager `useitfortrail18@gmail.com`
- Tests: Asks for exclusivity -> manager APPROVES on the dashboard -> confirms
- 1. Reply: “I'm in for 15000 but I need 6 months exclusivity.”
- 2. On the dashboard: **Approve** the alert
- 3. Reply: “Great, I accept 15000.”
- Wait for the assistant’s answer in the same conversation before each next reply.
- Expected: **CONFIRMED at 15000**

### TK-006 · Farhan (Hydra Night Cream)
- Creator email: `chalolahari+farhan@gmail.com` · standard 10000 · max 12000 · manager `useitfortrail18+haircare@gmail.com`
- Tests: Asks for paid-ads usage -> manager REJECTS -> accepts the original brief
- 1. Reply: “OK at 10000 if you allow paid ads usage.”
- 2. On the dashboard: **Reject** the alert
- 3. Reply: “Fine, I accept 10000 under the original brief.”
- Wait for the assistant’s answer in the same conversation before each next reply.
- Expected: **CONFIRMED at 10000**

### TK-007 · Gita (Hydra Night Cream)
- Creator email: `chalolahari+gita@gmail.com` · standard 7000 · max 9000 · manager `useitfortrail18+haircare@gmail.com`
- Tests: Asks a question, gets an answer, then accepts
- 1. Reply: “What is the posting deadline? Do you ship the product?”
- 2. Reply: “Great, I accept 7000.”
- Wait for the assistant’s answer in the same conversation before each next reply.
- Expected: **CONFIRMED at 7000**

### TK-008 · Hari (Hydra Night Cream)
- Creator email: `chalolahari+hari@gmail.com` · standard 9000 · max 11000 · manager `useitfortrail18+haircare@gmail.com`
- Tests: Never replies: reminder after 30 min, NO_RESPONSE 45 min later
- Do not reply.
- Wait for the assistant’s answer in the same conversation before each next reply.
- Expected: **NO_RESPONSE**

### TK-009 · Isha (Hydra Night Cream)
- Creator email: `chalolahari+isha@gmail.com` · standard 6000 · max 7500 · manager `useitfortrail18+haircare@gmail.com`
- Tests: Opts out: all contact stops
- 1. Reply: “Please stop emailing me.”
- Wait for the assistant’s answer in the same conversation before each next reply.
- Expected: **DECLINED**

### TK-010 · Jay (Hydra Night Cream)
- Creator email: `chalolahari+jay@gmail.com` · standard 11000 · max 13000 · manager `useitfortrail18+haircare@gmail.com`
- Tests: Unclear twice: one clarification, then DECLINED
- 1. Reply: “hmm”
- 2. Reply: “hmm, maybe”
- Wait for the assistant’s answer in the same conversation before each next reply.
- Expected: **DECLINED**

### TK-011 · Kavya (Hydra Night Cream)
- Creator email: `chalolahari+kavya@gmail.com` · standard 14000 · max 16000 · manager `useitfortrail18+haircare@gmail.com`
- Tests: Counters, then goes quiet: still mid-conversation at report time -> DECLINED
- 1. Reply: “Could you do 15500?”
- Wait for the assistant’s answer in the same conversation before each next reply.
- Expected: **DECLINED**

## Expected final reports (1 h 50 min after upload)

`useitfortrail18@gmail.com`, subject "Creator outreach summary: Winter Glow Serum":
```
TK-001 | CONFIRMED | 12000
TK-002 | CONFIRMED | 9500
TK-003 | DECLINED | -
TK-004 | DECLINED | -
TK-005 | CONFIRMED | 15000
```

`useitfortrail18+haircare@gmail.com`, subject "Creator outreach summary: Hydra Night Cream":
```
TK-006 | CONFIRMED | 10000
TK-007 | CONFIRMED | 7000
TK-008 | NO_RESPONSE | -
TK-009 | DECLINED | -
TK-010 | DECLINED | -
TK-011 | DECLINED | -
```

## Checklist while it runs

- [ ] Headline numbers: Outreach 11 → Confirmed 5 (INR 53,500 committed), In progress drops to 0 at the end, Rejected 5 (+1 no response)
- [ ] Esha and Farhan appear under *Your action points*; their approval requests appear in *Mails sent to you* marked "needs your decision" and in the manager inbox
- [ ] Every assistant reply stays in the same Gmail conversation as the invite
- [ ] No email ever offers more than the creator's max fee (Chitra's final offer is exactly 26000)
- [ ] Isha gets nothing after "Please stop emailing me"
- [ ] Hari gets exactly one reminder
- [ ] Kavya is DECLINED in the report because her negotiation was still open at report time
- [ ] Each manager gets exactly one report, only with their own invitations, in the `ID | STATUS | fee` format
- [ ] A reply sent after the report changes nothing

## Exploratory testing (max 2 hours, per the testing guide)

Try to break it: reply with only an emoji, reply twice with the same text, reply from a different address,
forward an invite to someone else and reply from there, reply in a new email (not in the thread) with
the invite ID in the subject, reply in Hindi, ask for "15k", ask for "₹14,500", approve and reject the same
alert in two browser tabs, upload the same file twice while it is running (second one is refused because
the invite IDs are in use).
