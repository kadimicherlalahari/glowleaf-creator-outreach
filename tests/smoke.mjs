// SMOKE TEST: quick checks right after a deployment that the main features respond.
// Read-only: it uploads nothing valid and sends no email.  Run: npm run test:smoke [-- <base url>]
import assert from "node:assert/strict";

const BASE = (process.argv[2] ?? process.env.BASE_URL ?? "https://glowleaf-creator-outreach-iota.vercel.app").replace(/\/$/, "");
const checks = [
  ["dashboard page loads", async () => {
    const r = await fetch(BASE);
    assert.equal(r.status, 200);
    assert.match(await r.text(), /Glowleaf Creator Outreach/);
  }],
  ["dashboard API returns data with the manager metrics", async () => {
    const r = await fetch(`${BASE}/api/dashboard`);
    assert.equal(r.status, 200);
    const j = await r.json();
    for (const k of ["outreach", "confirmed", "in_progress", "declined"]) assert.ok(k in j.manager.all, k);
    assert.ok(Array.isArray(j.inbox));
  }],
  ["Gmail is connected (emails can be sent)", async () => {
    const j = await (await fetch(`${BASE}/api/dashboard`)).json();
    assert.equal(j.gmail.connected, true);
  }],
  ["upload without a file is refused", async () => {
    const r = await fetch(`${BASE}/api/upload`, { method: "POST", body: new FormData() });
    assert.equal(r.status, 400);
  }],
  ["upload of a non-Excel file is refused", async () => {
    const f = new FormData(); f.set("file", new Blob(["hello"]), "notes.txt");
    assert.equal((await fetch(`${BASE}/api/upload`, { method: "POST", body: f })).status, 400);
  }],
  ["background endpoints refuse callers without the secret", async () => {
    assert.equal((await fetch(`${BASE}/api/cron/tick`)).status, 401);
    assert.equal((await fetch(`${BASE}/api/cron/wake`)).status, 401);
    assert.equal((await fetch(`${BASE}/api/cron/tick`, { headers: { Authorization: "Bearer wrong" } })).status, 401);
  }],
  ["test-reply injection is disabled in production", async () => {
    const r = await fetch(`${BASE}/api/test/inbound`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ from: "x@y.co", body: "I accept" }) });
    assert.equal(r.status, 404);
  }],
  ["deciding an unknown escalation fails cleanly", async () => {
    const r = await fetch(`${BASE}/api/escalations/999999999`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision: "APPROVE" }) });
    assert.ok(r.status < 500, `status ${r.status}`);
    assert.equal((await r.json()).ok, false);
  }],
];

console.log(`Smoke test: ${BASE}`);
let failed = 0;
for (const [name, fn] of checks) {
  const t = Date.now();
  try { await fn(); console.log(`  ✔ ${name} (${Date.now() - t} ms)`); }
  catch (e) { failed++; console.log(`  ✖ ${name}: ${e.message}`); }
}
console.log(`\nSmoke: ${checks.length - failed}/${checks.length} passed`);
process.exitCode = failed ? 1 : 0;
