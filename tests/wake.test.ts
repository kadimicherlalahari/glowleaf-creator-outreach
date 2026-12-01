// SELF-WAKE LOOP: the chain must survive a slow or failing next link (on 1 Dec 2026 a slow response made the
// app end a healthy chain, and replies waited until someone opened the dashboard).
// A small local HTTP server plays the "next link". Run: npm run test:integration
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { bootApp } from "./helpers/app";
import { validWorkbook, futureDate } from "./helpers/workbook.mjs";

let app: Awaited<ReturnType<typeof bootApp>>;
let wake: typeof import("../src/lib/wake");
let server: Server;
let mode: "ok" | "beat-then-hang" | "fail" = "ok";
let calls = 0;

before(async () => {
  app = await bootApp();
  wake = await import("../src/lib/wake");
  Object.assign(wake.WAKE, { intervalMs: 50, staleAfterSec: 150, callTimeoutMs: 300, retryWaitsMs: [50, 50] });
  server = createServer(async (req, res) => {
    calls++;
    const chain = new URL(req.url!, "http://x").searchParams.get("chain")!;
    if (mode === "fail") { res.writeHead(500).end(); return; }
    await wake.heartbeat(chain); // the next link started
    if (mode === "beat-then-hang") return; // ...but its response never arrives
    res.writeHead(200).end("{}");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  Object.assign(app.config, { appUrl: `http://127.0.0.1:${port}`, cronSecret: "test-secret" });
  const r = await app.upload.handleUpload("wake.xlsx", validWorkbook(
    [{ creator_id: "W1", name: "Wren", email: "wren@example.com", niche: "n", standard_fee: 1000, max_fee: 1200 }],
    [{ invite_id: "WK-1", creator_id: "W1", campaign: "c", deliverables: "d", post_deadline: futureDate(9), manager_email: "m@example.com" }]), "");
  assert.equal(r.ok, true);
});
after(async () => { server.closeAllConnections(); server.close(); await app.stop(); });

const chainRow = async () => (await app.sql`select value from settings where key = 'wake_chain'`)[0]?.value ?? null;
const startChain = async (id: string) => app.sql`insert into settings (key, value, updated_at) values ('wake_chain', ${id}, now())
  on conflict (key) do update set value = ${id}, updated_at = now()`;

describe("starting the next link", () => {
  test("a normal answer counts as started", async () => {
    mode = "ok"; calls = 0; await startChain("c-ok");
    assert.equal(await wake.callWake("c-ok"), true);
    assert.equal(calls, 1);
  });

  test("a next link that started but never answers still counts, and is not called twice", async () => {
    mode = "beat-then-hang"; calls = 0; await startChain("c-hang");
    assert.equal(await wake.callWake("c-hang"), true);
    assert.equal(calls, 1, "no duplicate link");
    assert.equal(await chainRow(), "c-hang", "the healthy chain is kept");
  });

  test("a next link that cannot start is retried, then reported as not started", async () => {
    mode = "fail"; calls = 0; await startChain("c-fail");
    assert.equal(await wake.callWake("c-fail"), false);
    assert.equal(calls, 3, "first try plus two retries");
  });
});

describe("one link of the chain", () => {
  test("hands over to the next link after its work", async () => {
    mode = "ok"; await startChain("c-run");
    let ticks = 0;
    assert.equal(await wake.runLink("c-run", async () => { ticks++; }), "next");
    assert.equal(ticks, 1);
  });

  test("keeps the campaign moving itself while the next link cannot start, then leaves the chain restartable", async () => {
    mode = "fail"; await startChain("c-stuck");
    let ticks = 0;
    const result = await wake.runLink("c-stuck", async () => { ticks++; }, 5_000);
    assert.equal(result, "stalled");
    assert.ok(ticks >= 2, `ran ${ticks} rounds itself`);
    assert.equal(await chainRow(), "c-stuck", "row kept: it goes stale and the next trigger restarts it");
    await app.sql`update settings set updated_at = now() - interval '10 minutes' where key = 'wake_chain'`;
    mode = "ok";
    assert.equal(await wake.ensureWakeChain(), true, "a dashboard refresh restarts a stale chain");
    assert.notEqual(await chainRow(), "c-stuck");
  });

  test("a healthy chain is not replaced by a dashboard refresh", async () => {
    mode = "ok"; await startChain("c-healthy");
    assert.equal(await wake.ensureWakeChain(), false);
    assert.equal(await chainRow(), "c-healthy");
  });

  test("stops when no campaign is running", async () => {
    await app.sql`update batches set status = 'REPORTED' where status = 'ACTIVE'`;
    await startChain("c-end");
    assert.equal(await wake.runLink("c-end", async () => {}), "finished");
    assert.equal(await chainRow(), null);
  });
});
