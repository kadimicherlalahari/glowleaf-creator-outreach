// INTEGRATION TESTS: the modules working together with a real Postgres database
// (upload -> database -> outbox -> reply matching -> background run). Run: npm run test:integration
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { bootApp } from "./helpers/app";
import { validWorkbook, workbook, CREATOR_HEADER, futureDate } from "./helpers/workbook.mjs";

let app: Awaited<ReturnType<typeof bootApp>>;
before(async () => { app = await bootApp(); });
after(async () => { await app.stop(); });

const D = futureDate(20);
const creators = [
  { creator_id: "C1", name: "Aisha", email: "creator+aisha@gmail.com", niche: "skin", standard_fee: 12000, max_fee: 15000 },
  { creator_id: "C2", name: "Ben", email: "ben@example.com", niche: "hair", standard_fee: 8000, max_fee: 10000 },
  { creator_id: "C3", name: "Chitra", email: "chitra@example.com", niche: "skin", standard_fee: 20000, max_fee: 26000 },
];
const invites = [
  { invite_id: "IT-1", creator_id: "C1", campaign: "Glow", deliverables: "1 reel", post_deadline: D, manager_email: "m1@example.com" },
  { invite_id: "IT-2", creator_id: "C2", campaign: "Glow", deliverables: "1 reel", post_deadline: D, manager_email: "m1@example.com" },
  { invite_id: "IT-3", creator_id: "C3", campaign: "Hydra", deliverables: "2 posts", post_deadline: D, manager_email: "m2@example.com" },
];

describe("upload -> database -> outbox", () => {
  test("valid file creates a batch, rows and one queued invite per invitation", async () => {
    const r = await app.upload.handleUpload("it.xlsx", validWorkbook(creators, invites), "");
    assert.equal(r.ok, true, JSON.stringify(r));
    const [b] = await app.sql`select * from batches where id = ${(r as { batchId: string }).batchId}`;
    assert.equal(b.status, "ACTIVE");
    const due = (new Date(b.report_due_at).getTime() - new Date(b.created_at).getTime()) / 60000;
    assert.ok(due > 100 && due < 120, `report due after ${due} minutes`);
    assert.equal((await app.outbox({ kind: "INVITE" })).length, 3);
  });

  test("background run sends invites and records the conversation", async () => {
    await app.tick();
    const sent = await app.outbox({ kind: "INVITE" });
    assert.ok(sent.every((e) => e.status === "SENT"));
    const i1 = await app.inv("IT-1");
    assert.equal(i1.status, "INVITED");
    assert.ok(i1.invited_at && i1.gmail_thread_id);
  });

  test("invite IDs that clash with a running batch are rejected", async () => {
    const r = await app.upload.handleUpload("dupe.xlsx", validWorkbook(creators.slice(0, 1), invites.slice(0, 1)), "");
    assert.equal(r.ok, false);
    assert.match(JSON.stringify(r), /already used by an active campaign/);
  });

  test("invalid extra recipient is refused before anything is stored", async () => {
    const before = (await app.sql`select count(*)::int n from batches`)[0].n;
    const r = await app.upload.handleUpload("x.xlsx", validWorkbook(creators, invites), "not-an-email");
    assert.equal(r.ok, false);
    assert.equal((await app.sql`select count(*)::int n from batches`)[0].n, before);
  });

  test("invalid file: stored as INVALID, managers emailed, no creator contacted", async () => {
    const buf = workbook({ Creators: [CREATOR_HEADER, ["C9", "X", "bad-email", "n", "abc", 1]], Invitations: [["invite_id"]] });
    const bad = workbook({
      Creators: [CREATOR_HEADER, ["C9", "X", "bad-email", "n", 100, 50]],
      Invitations: [["invite_id", "creator_id", "campaign", "deliverables", "post_deadline", "manager_email"], ["Z-1", "C9", "c", "d", "2001-01-01", "boss@example.com"]],
    });
    for (const [name, b] of [["missing-col.xlsx", buf], ["bad-rows.xlsx", bad]] as const) {
      const r = await app.upload.handleUpload(name, b, "");
      assert.equal(r.ok, false);
    }
    const [b] = await app.sql`select * from batches where filename = 'bad-rows.xlsx'`;
    assert.equal(b.status, "INVALID");
    assert.ok(b.errors.length >= 3);
    const v = await app.sql`select * from emails where batch_id = ${b.id}`;
    assert.deepEqual(v.map((e) => [e.kind, e.to_email]), [["VALIDATION", "boss@example.com"]]);
    assert.equal((await app.sql`select count(*)::int n from invitations where batch_id = ${b.id}`)[0].n, 0);
  });
});

describe("reply matching", () => {
  test("matches by conversation", async () => assert.equal(await app.reply("IT-2", "Could you do 9000?"), "stored"));
  test("matches by invite ID in the subject without a conversation", async () =>
    assert.equal(await app.reply("IT-3", "What is the deadline?", { thread: false }), "stored"));
  test("matches a Gmail +alias creator replying from the base address", async () =>
    assert.equal(await app.reply("IT-1", "Sounds good, I accept 12000", { from: "creator@gmail.com" }), "stored"));
  test("the same Gmail message twice is stored once", async () => {
    const msg = { externalId: "same-id", from: "ben@example.com", subject: "Re: [IT-2]", body: "ping one", threadId: null };
    assert.equal(await app.negotiation.ingestInbound(msg), "stored");
    assert.equal(await app.negotiation.ingestInbound(msg), "duplicate");
  });
  test("repeating the same words after the app has replied is a new message, not a duplicate", async () => {
    assert.equal(await app.reply("IT-3", "Still thinking about it"), "stored");
    assert.equal(await app.reply("IT-3", "Still thinking about it"), "duplicate", "same text before the app answered");
    await app.email.queueEmail({ batchId: (await app.inv("IT-3")).batch_id, invitationId: (await app.inv("IT-3")).id, kind: "NEGOTIATION", to: "chitra@example.com", subject: "Re: [IT-3]", body: "Any update?" });
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(await app.reply("IT-3", "Still thinking about it"), "stored", "same text after the app answered");
  });
  test("a stranger replying in a creator's conversation is stored as IGNORED, not negotiated", async () => {
    assert.equal(await app.reply("IT-2", "I accept 10000", { from: "stranger@example.com" }), "ignored");
    const [e] = await app.sql`select status from emails where from_email = 'stranger@example.com'`;
    assert.equal(e.status, "IGNORED");
  });
  test("a creator quoting another creator's invite ID can only affect their own invitation", async () => {
    const r = await app.negotiation.ingestInbound({ externalId: "x1", from: "chitra@example.com", subject: "Re: [IT-2] Glow", body: "Is the deadline flexible?", threadId: null });
    assert.equal(r, "stored");
    const [e] = await app.sql`select i.invite_id from emails e join invitations i on i.id = e.invitation_id where e.gmail_message_id = 'x1'`;
    assert.equal(e.invite_id, "IT-3");
  });
  test("unknown senders are not matched", async () => {
    const r = await app.negotiation.ingestInbound({ externalId: "x2", from: "nobody@example.com", subject: "hello", body: "hi" });
    assert.equal(r, "unmatched");
  });
});

describe("background run", () => {
  test("processes stored replies and records AI summaries", async () => {
    await app.tick();
    const left = await app.sql`select count(*)::int n from emails where direction = 'IN' and status in ('RECEIVED','PROCESSING')`;
    assert.equal(left[0].n, 0);
    assert.equal((await app.inv("IT-1")).status, "CONFIRMED");
  });
  test("overlapping runs are prevented by the lease lock", async () => {
    const [a, b] = await Promise.all([app.tick(), app.tick()]);
    assert.ok("skipped" in a || "skipped" in b);
  });
  test("failed sends are retried, then marked FAILED, and Retry recovers them", async () => {
    const id = await app.email.queueEmail({ kind: "TEST", to: "x@example.com", subject: "s", body: "b" });
    app.config.emailMode = "resend"; // no API key -> send fails
    for (let i = 0; i < 5; i++) {
      await app.sql`update emails set next_attempt_at = now() where id = ${id}`;
      await app.email.processOutbox(2000);
    }
    assert.equal((await app.sql`select status from emails where id = ${id}`)[0].status, "FAILED");
    app.config.emailMode = "log";
    await app.email.retryFailed();
    await app.email.processOutbox(2000);
    assert.equal((await app.sql`select status from emails where id = ${id}`)[0].status, "SENT");
  });
});

describe("escalations and finished campaigns", () => {
  const escCreators = [
    { creator_id: "E1", name: "Esha", email: "esha@example.com", niche: "skin", standard_fee: 10000, max_fee: 12000 },
    { creator_id: "E2", name: "Farah", email: "farah@example.com", niche: "skin", standard_fee: 10000, max_fee: 12000 },
  ];
  const escInvites = [
    { invite_id: "ES-1", creator_id: "E1", campaign: "Glow", deliverables: "1 reel", post_deadline: D, manager_email: "m1@example.com" },
    { invite_id: "ES-2", creator_id: "E2", campaign: "Glow", deliverables: "1 reel", post_deadline: D, manager_email: "m1@example.com" },
  ];
  let firstBatch = "";
  const pendingEscalation = async (inviteId: string) =>
    (await app.sql`select e.id from escalations e where e.invitation_id = ${(await app.inv(inviteId)).id} and e.status = 'PENDING'`)[0];

  test("setup: invites sent", async () => {
    const r = await app.upload.handleUpload("esc.xlsx", validWorkbook(escCreators, escInvites), "");
    assert.equal(r.ok, true, JSON.stringify(r));
    firstBatch = (r as { batchId: string }).batchId;
    await app.tick();
    assert.equal((await app.inv("ES-1")).status, "INVITED");
  });

  test("a reply sent while the manager decides is held, then answered after the decision", async () => {
    await app.reply("ES-1", "Happy at 10000 but I need 3 months exclusivity");
    await app.tick();
    assert.equal((await app.inv("ES-1")).status, "ESCALATED");

    await app.reply("ES-1", "Actually, forget the exclusivity. I accept 10000.");
    await app.tick();
    const [held] = await app.sql`select status from emails where direction = 'IN' and body like 'Actually, forget%'`;
    assert.equal(held.status, "WAITING");
    assert.equal((await app.inv("ES-1")).status, "ESCALATED", "nothing decided before the manager");

    assert.equal((await app.workflow.decideEscalation((await pendingEscalation("ES-1")).id, false, null)).ok, true);
    await app.tick();
    const i = await app.inv("ES-1");
    assert.equal(i.status, "CONFIRMED");
    assert.equal(Number(i.agreed_fee), 10000);
  });

  test("asking again for rejected rights gets a polite no, not a second escalation", async () => {
    await app.reply("ES-2", "I can do it for 10000 with exclusivity");
    await app.tick();
    assert.equal((await app.workflow.decideEscalation((await pendingEscalation("ES-2")).id, false, null)).ok, true);
    await app.tick();
    await app.reply("ES-2", "I really need the exclusivity though");
    await app.tick();
    const i = await app.inv("ES-2");
    assert.equal(i.status, "NEGOTIATING");
    assert.equal((await app.sql`select count(*)::int n from escalations where invitation_id = ${i.id}`)[0].n, 1);
    const [last] = await app.sql`select body from emails where invitation_id = ${i.id} and direction = 'OUT' order by created_at desc limit 1`;
    assert.match(last.body, /can't include them/);
  });

  test("a late reply in a reported campaign's thread does not touch a newer upload with the same invite IDs", async () => {
    const oldInv = await app.inv("ES-2");
    await app.sql`update batches set report_due_at = now() where id = ${firstBatch}`;
    await app.tick();
    assert.equal((await app.sql`select status from batches where id = ${firstBatch}`)[0].status, "REPORTED");

    const again = await app.upload.handleUpload("esc-again.xlsx", validWorkbook(escCreators, escInvites), "");
    assert.equal(again.ok, true, JSON.stringify(again));
    await app.tick();

    const r = await app.negotiation.ingestInbound({
      externalId: "late-1", from: "farah@example.com", subject: "Re: [ES-2] Glowleaf Skincare collaboration: Glow",
      body: "Ok fine, I accept 10000", threadId: oldInv.gmail_thread_id,
    });
    assert.equal(r, "ignored");
    const fresh = await app.inv("ES-2");
    assert.notEqual(fresh.id, oldInv.id);
    assert.equal(fresh.replied, false);
    assert.equal(fresh.status, "INVITED");
  });
});
