// END-TO-END TEST: the production build running in a complete environment, driven only through HTTP
// like a user would: upload, replies arriving, manager decision, reminder, NO_RESPONSE and the final
// report, with the background work done by the app's own self-wake loop.
// Emails are logged (not sent) and the database is a throwaway one.  Run: npm run test:e2e
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { startDb } from "./helpers/db.mjs";
import { validWorkbook, workbook, CREATOR_HEADER, futureDate } from "./helpers/workbook.mjs";

const PORT = 3210, BASE = `http://localhost:${PORT}`;
const db = await startDb();
const server = spawn("npx", ["next", "start", "-p", String(PORT)], {
  env: {
    ...process.env, DATABASE_URL: db.url, EMAIL_MODE: "log", ALLOW_TEST_INBOUND: "true", APP_URL: BASE,
    CRON_SECRET: "e2e-secret", GEMINI_API_KEY: "", AI_GATEWAY_MODELS: "off", DB_POOL_MAX: "1" /* PGlite is single-session */, REMINDER_AFTER_MINUTES: "0.3", NO_RESPONSE_AFTER_MINUTES: "0.3", REPORT_AFTER_MINUTES: "2.5",
  },
  stdio: ["ignore", "pipe", "pipe"],
  detached: true, // own process group, so the whole server (not just npx) is stopped at the end
});
let serverLog = "";
server.stdout.on("data", (d) => (serverLog += d));
server.stderr.on("data", (d) => (serverLog += d));

const results = [];
const step = async (name, fn) => {
  const t = Date.now();
  try { await fn(); results.push(["PASS", name, Date.now() - t]); console.log(`  ✔ ${name}`); }
  catch (e) { results.push(["FAIL", name, Date.now() - t]); console.log(`  ✖ ${name}\n    ${e.message}`); throw e; }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = async (path) => { const r = await fetch(BASE + path); return { status: r.status, json: r.headers.get("content-type")?.includes("json") ? await r.json() : await r.text() }; };
const post = async (path, body) => {
  const r = await fetch(BASE + path, body instanceof FormData ? { method: "POST", body } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const upload = (name, buf, extra = "") => { const f = new FormData(); f.set("file", new Blob([buf]), name); f.set("extra_emails", extra); return post("/api/upload", f); };
const until = async (what, fn, ms = 240_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(2000); }
  throw new Error(`timed out waiting for: ${what}`);
};
const dash = async () => (await get("/api/dashboard")).json;

const D = futureDate(14);
const creators = [
  { creator_id: "E1", name: "Asha", email: "asha@example.com", niche: "skin", standard_fee: 12000, max_fee: 15000 },
  { creator_id: "E2", name: "Bilal", email: "bilal@example.com", niche: "hair", standard_fee: 8000, max_fee: 10000 },
  { creator_id: "E3", name: "Chen", email: "chen@example.com", niche: "skin", standard_fee: 5000, max_fee: 6000 },
];
const invites = [
  { invite_id: "E2E-1", creator_id: "E1", campaign: "Glow", deliverables: "1 reel", post_deadline: D, manager_email: "mgr.one@example.com" },
  { invite_id: "E2E-2", creator_id: "E2", campaign: "Glow", deliverables: "1 reel", post_deadline: D, manager_email: "mgr.one@example.com" },
  { invite_id: "E2E-3", creator_id: "E3", campaign: "Hydra", deliverables: "1 post", post_deadline: D, manager_email: "mgr.two@example.com" },
];
const subject = (i) => `Re: [${i.invite_id}] Glowleaf Skincare collaboration: ${i.campaign}`;

try {
  console.log("End-to-end test against the production build");
  await step("server starts and the dashboard page loads", async () => {
    await until("server", async () => (await fetch(BASE).catch(() => null))?.ok, 60_000);
    const r = await get("/");
    assert.equal(r.status, 200);
    assert.match(r.json, /Glowleaf Creator Outreach/);
  });
  await step("a non-Excel file is refused", async () => assert.equal((await upload("notes.txt", Buffer.from("hello"))).status, 400));
  await step("an invalid workbook is rejected, errors listed, manager emailed, no creator contacted", async () => {
    const bad = workbook({ Creators: [CREATOR_HEADER, ["X1", "", "nope", "n", -5, 1]], Invitations: [["invite_id", "creator_id", "campaign", "deliverables", "post_deadline", "manager_email"], ["B-1", "X9", "c", "d", "1999-01-01", "fixer@example.com"]] });
    const r = await upload("broken.xlsx", bad);
    assert.equal(r.status, 422);
    assert.ok(r.json.errors.length >= 4);
    const d = await until("validation email", async () => { const d = await dash(); return d.inbox.some((e) => e.kind === "VALIDATION" && e.status === "SENT") && d; });
    assert.equal(d.invalid.filename, "broken.xlsx");
    assert.equal(d.emails.filter((e) => e.kind === "INVITE").length, 0);
  });
  await step("a valid workbook starts the run with no owner email", async () => {
    const r = await upload("e2e.xlsx", validWorkbook(creators, invites), "");
    assert.equal(r.status, 200, JSON.stringify(r.json));
  });
  await step("invites go out automatically", async () => {
    await until("3 invites sent", async () => (await dash()).invitations.filter((i) => i.status === "INVITED").length === 3);
  });
  await step("creator replies are read and answered (accept, rights request)", async () => {
    assert.equal((await post("/api/test/inbound", { from: "asha@example.com", subject: subject(invites[0]), body: "Sounds good, I accept 12000" })).json.result, "stored");
    assert.equal((await post("/api/test/inbound", { from: "bilal@example.com", subject: subject(invites[1]), body: "Happy at 8000 but I need 3 months exclusivity" })).json.result, "stored");
    await post("/api/run");
    const d = await dash();
    assert.equal(d.invitations.find((i) => i.invite_id === "E2E-1").status, "CONFIRMED");
    assert.equal(d.invitations.find((i) => i.invite_id === "E2E-2").status, "ESCALATED");
  });
  await step("the escalation appears as an action point and in the manager's mails", async () => {
    const d = await dash();
    assert.equal(d.escalations.length, 1);
    assert.ok(d.inbox.some((e) => e.kind === "ESCALATION" && e.needs_action));
  });
  await step("the manager approves on the dashboard and the creator confirms", async () => {
    const d = await dash();
    const r = await post(`/api/escalations/${d.escalations[0].id}`, { decision: "APPROVE", note: "3 months is fine" });
    assert.equal(r.json.ok, true);
    await post("/api/test/inbound", { from: "bilal@example.com", subject: subject(invites[1]), body: "Great, I accept 8000" });
    await post("/api/run");
    assert.equal((await dash()).invitations.find((i) => i.invite_id === "E2E-2").status, "CONFIRMED");
  });
  await step("a reply from a stranger is not acted on", async () => {
    const r = await post("/api/test/inbound", { from: "random@example.com", subject: subject(invites[2]), body: "I accept 6000" });
    assert.equal(r.json.result, "unmatched");
  });
  await step("without any clicks: reminder, NO_RESPONSE and per-manager reports arrive via the self-wake loop", async () => {
    const d = await until("reports sent", async () => { const d = await dash(); return d.emails.filter((e) => e.kind === "REPORT" && e.status === "SENT").length === 2 && d; }, 300_000);
    const rep = (to) => d.emails.find((e) => e.kind === "REPORT" && e.to_email === to).body.split("STATUS REPORT\n")[1].split("\n\n")[0];
    assert.equal(rep("mgr.one@example.com"), "E2E-1 | CONFIRMED | 12000\nE2E-2 | CONFIRMED | 8000");
    assert.equal(rep("mgr.two@example.com"), "E2E-3 | NO_RESPONSE | -");
    assert.ok(d.emails.some((e) => e.kind === "REMINDER" && e.invite_id === "E2E-3"));
  });
  await step("dashboard manager metrics match", async () => {
    const m = (await dash()).manager.all;
    assert.equal(m.outreach, 3);
    assert.equal(m.confirmed, 2);
    assert.equal(m.confirmed_value, 20000);
    assert.equal(m.no_response, 1);
    assert.equal(m.in_progress, 0);
  });
  await step("protected endpoints refuse callers without the secret", async () => {
    assert.equal((await get("/api/cron/tick")).status, 401);
    assert.equal((await get("/api/cron/wake")).status, 401);
  });
} catch {
  process.exitCode = 1;
  console.log("\n--- server log (tail) ---\n" + serverLog.split("\n").slice(-40).join("\n"));
} finally {
  const pass = results.filter((r) => r[0] === "PASS").length;
  console.log(`\nE2E: ${pass}/${results.length} steps passed`);
  try { process.kill(-server.pid, "SIGTERM"); } catch { server.kill("SIGTERM"); }
  await db.stop();
  setTimeout(() => process.exit(process.exitCode ?? 0), 500);
}
