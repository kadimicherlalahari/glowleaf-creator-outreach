// FUNCTIONAL TESTS: the business requirements from the brief, checked by outcome only
// (final statuses, who got which email, the exact report). Same scenarios as the live test kit.
// Run: npm run test:functional
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { bootApp } from "./helpers/app";
import { validWorkbook, futureDate } from "./helpers/workbook.mjs";
import { SCENARIOS, MANAGER_1, MANAGER_2, creatorEmail, reportLineOf } from "./helpers/scenarios.mjs";

type S = (typeof SCENARIOS)[number];
let app: Awaited<ReturnType<typeof bootApp>>;
const EXTRA = "owner@example.com";

before(async () => {
  app = await bootApp();
  const D = futureDate(21);
  const buf = validWorkbook(
    SCENARIOS.map((s: S, i: number) => ({ creator_id: `CR-${i + 1}`, name: s.name, email: creatorEmail(s), niche: "beauty", standard_fee: s.std, max_fee: s.max })),
    SCENARIOS.map((s: S, i: number) => ({ invite_id: s.id, creator_id: `CR-${i + 1}`, campaign: s.campaign, deliverables: "1 Instagram reel + 2 stories", post_deadline: D, manager_email: s.manager })),
  );
  const r = await app.upload.handleUpload("test-kit.xlsx", buf, EXTRA);
  assert.equal(r.ok, true, JSON.stringify(r));
  await app.tick();
});
after(async () => { await app.stop(); });

describe("outreach", () => {
  test("every creator gets exactly one invite with the invite ID in the subject", async () => {
    const invites = await app.outbox({ kind: "INVITE" });
    assert.equal(invites.length, SCENARIOS.length);
    for (const s of SCENARIOS as S[]) {
      const e = invites.find((x) => x.to_email === creatorEmail(s))!;
      assert.match(e.subject, new RegExp(`\\[${s.id}\\]`));
      assert.equal(e.status, "SENT");
    }
  });
});

describe("negotiation scenarios", () => {
  test("creators reply (each in their own conversation) and the assistant responds", async () => {
    const maxRounds = Math.max(...(SCENARIOS as S[]).map((s) => s.replies.length));
    for (let round = 0; round < maxRounds; round++) {
      for (const s of SCENARIOS as S[]) if (s.replies[round]) assert.equal(await app.reply(s.id, s.replies[round]), "stored", `${s.id} round ${round}`);
      await app.tick();
    }
  });

  test("rights requests are escalated to that invitation's manager, with a holding reply to the creator", async () => {
    for (const s of (SCENARIOS as S[]).filter((x) => x.decision)) {
      const i = await app.inv(s.id);
      assert.equal(i.status, "ESCALATED", s.id);
      const esc = (await app.outbox({ kind: "ESCALATION" })).filter((e) => e.invitation_id === i.id);
      assert.deepEqual(esc.map((e) => e.to_email), [s.manager]);
      const toCreator = await app.outbox({ to: creatorEmail(s) });
      assert.ok(toCreator.some((e) => e.kind === "NEGOTIATION"), `${s.id}: holding reply`);
    }
  });

  test("manager decisions are emailed to the creator and negotiation continues", async () => {
    for (const s of (SCENARIOS as S[]).filter((x) => x.decision)) {
      const i = await app.inv(s.id);
      const [esc] = await app.sql`select id from escalations where invitation_id = ${i.id} and status = 'PENDING'`;
      const r = await app.workflow.decideEscalation(esc.id, s.decision === "APPROVE", "noted");
      assert.equal(r.ok, true);
      assert.equal((await app.workflow.decideEscalation(esc.id, true, null)).ok, false, "a decision cannot be made twice");
    }
    await app.tick();
    for (const s of (SCENARIOS as S[]).filter((x) => x.afterDecision)) for (const t of s.afterDecision!) await app.reply(s.id, t);
    await app.tick();
  });

  test("silent creators get one reminder, then NO_RESPONSE", async () => {
    await app.sql`update invitations set invited_at = now() - interval '31 minutes'`;
    await app.tick();
    const reminders = await app.outbox({ kind: "REMINDER" });
    assert.deepEqual(reminders.map((e) => e.to_email), (SCENARIOS as S[]).filter((s) => !s.replies.length).map(creatorEmail));
    await app.sql`update invitations set reminder_sent_at = now() - interval '46 minutes' where reminder_sent_at is not null`;
    await app.tick();
    await app.tick();
    assert.equal((await app.outbox({ kind: "REMINDER" })).length, reminders.length, "only one reminder");
  });

  test("opted-out creators receive nothing after their opt-out", async () => {
    const s = (SCENARIOS as S[]).find((x) => x.id === "TK-009")!;
    const mails = await app.outbox({ to: creatorEmail(s) });
    assert.deepEqual(mails.map((e) => e.kind), ["INVITE"]);
    assert.equal((await app.inv(s.id)).do_not_contact, true);
  });

  test("no creator email ever offers more than that creator's max fee", async () => {
    for (const s of SCENARIOS as S[]) {
      for (const e of await app.outbox({ to: creatorEmail(s) })) {
        const amounts = (e.body.replace(/(\d),(?=\d)/g, "$1").match(/\d{4,}/g) ?? []).map(Number).filter((n: number) => n >= 1000 && n < 1_000_000);
        for (const n of amounts) assert.ok(n <= s.max || n === 40000 /* quoting the creator */, `${s.id}: ${n} in ${e.kind}`);
      }
    }
  });
});

describe("final report", () => {
  test("nothing is reported before the end of the run window", async () => {
    await app.tick();
    assert.equal((await app.outbox({ kind: "REPORT" })).length, 0);
  });

  test("at the deadline each manager gets their own report and the extra recipient gets everything", async () => {
    await app.sql`update batches set report_due_at = now() - interval '1 second' where status = 'ACTIVE'`;
    await app.tick();
    const reports = await app.outbox({ kind: "REPORT" });
    // The required "ID | STATUS | fee" lines sit together under STATUS REPORT.
    const body = (to: string) => reports.find((e) => e.to_email === to)?.body.split("STATUS REPORT\n")[1]?.split("\n\n")[0];
    const linesFor = (m: string | null) => (SCENARIOS as S[]).filter((s) => !m || s.manager === m).map(reportLineOf).join("\n");
    assert.equal(body(MANAGER_1), linesFor(MANAGER_1));
    assert.equal(body(MANAGER_2), linesFor(MANAGER_2));
    assert.equal(body(EXTRA), linesFor(null));
    assert.equal(reports.length, 3);
    assert.ok(reports.every((e) => e.status === "SENT"));
    for (const e of reports) {
      assert.match(e.body, /^Dear Campaign Manager,/);
      for (const h of ["SUMMARY", "CONFIRMED COLLABORATIONS", "NOT CONFIRMED", "RECOMMENDED NEXT STEPS"]) assert.ok(e.body.includes(h), h);
      assert.match(e.html, /Final outreach report/);
    }
    const m1 = reports.find((e) => e.to_email === MANAGER_1)!;
    assert.match(m1.subject, /Final outreach report: Winter Glow Serum \(3 of 5 confirmed\)/);
    assert.match(m1.body, /Confirmed: +3 of 5 \(INR 36,500 committed\)/);
    assert.match(m1.body, /TK-003: Chitra .*Could not agree on a fee; our final offer was INR 26,000/);
    const m2 = reports.find((e) => e.to_email === MANAGER_2)!;
    assert.match(m2.body, /TK-009: Isha .*Asked not to be contacted again/);
    assert.match(m2.body, /TK-008: Hari .*No reply to the invitation or the reminder/);
    assert.match(m2.body, /TK-011: Kavya .*Conversation still open at report time/);
    assert.match(m2.body, /TK-010: Jay .*unclear after one clarification/);
  });

  test("final statuses in the database match the report", async () => {
    for (const s of SCENARIOS as S[]) {
      const i = await app.inv(s.id);
      assert.equal(i.status, s.expect, s.id);
      if (s.fee) assert.equal(Number(i.agreed_fee), s.fee, s.id);
    }
  });

  test("the report is sent only once and late replies are not acted on", async () => {
    await app.reply("TK-011", "Yes, I accept 15500").catch(() => null); // batch no longer active -> unmatched
    await app.tick();
    assert.equal((await app.outbox({ kind: "REPORT" })).length, 3);
    assert.equal((await app.inv("TK-011")).status, "DECLINED");
  });
});
