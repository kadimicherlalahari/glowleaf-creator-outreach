// STRESS SIMULATION: runs the scenario catalogue against the production build with the REAL Gemini model,
// but with emails logged instead of sent and a throwaway database. A driver plays every creator (one reply
// after each new email from the app, exactly like the Google Apps Script bot) and the manager (approve/reject).
// At the end the evaluator grades every conversation and writes test-results/stress-sim-*.html.
//
//   npm run build && node tests/stress/simulate.mjs --part 1 [--judge]      (part 1, 2, or omit for all)
// Options: --reminder 3 --no-response 3 (minutes), --timeout 150 (minutes), --port 3220
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { startDb } from "../helpers/db.mjs";
import { validWorkbook, futureDate } from "../helpers/workbook.mjs";
import { evaluate, judge, summarize, writeResults, scenariosForPart } from "./evaluate.mjs";

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const part = Number(arg("part", 0));
const PORT = Number(arg("port", 3220)), BASE = `http://localhost:${PORT}`;
const REMINDER = Number(arg("reminder", 3)), NO_RESPONSE = Number(arg("no-response", 3));
const TIMEOUT_MIN = Number(arg("timeout", 150));
const limit = Number(arg("limit", 0));
const pick = arg("ids", "");
let scenarios = scenariosForPart(part);
if (pick) scenarios = scenarios.filter((s) => pick.split(",").includes(s.id));
if (limit) scenarios = scenarios.slice(0, limit);
const env = parseEnv(readFileSync(".env.local", "utf8"));
if (!env.GEMINI_API_KEY) { console.error("GEMINI_API_KEY missing in .env.local"); process.exit(1); }
const log = (...a) => console.log(new Date().toLocaleTimeString("en-IN", { hour12: false }), ...a);

const db = await startDb();
const server = spawn("npx", ["next", "start", "-p", String(PORT)], {
  env: {
    ...process.env, DATABASE_URL: db.url, DB_POOL_MAX: "1", EMAIL_MODE: "log", ALLOW_TEST_INBOUND: "true", APP_URL: BASE,
    CRON_SECRET: "stress-secret", GEMINI_API_KEY: env.GEMINI_API_KEY, GEMINI_MODEL: env.GEMINI_MODEL ?? "",
    REMINDER_AFTER_MINUTES: String(REMINDER), NO_RESPONSE_AFTER_MINUTES: String(NO_RESPONSE), REPORT_AFTER_MINUTES: "110",
  },
  stdio: ["ignore", "pipe", "pipe"],
  detached: true, // own process group, so the whole server (not just npx) is stopped at the end
});
let serverErr = "";
server.stderr.on("data", (d) => (serverErr = (serverErr + d).slice(-4000)));
const stop = async (code = 0) => { try { process.kill(-server.pid, "SIGTERM"); } catch { server.kill("SIGTERM"); } await db.stop().catch(() => {}); process.exit(code); };
process.on("SIGINT", () => stop(130));
process.on("SIGTERM", () => stop(143));
for (const ev of ["uncaughtException", "unhandledRejection"]) process.on(ev, (e) => { console.error(e); stop(1); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (path, body) => {
  const r = await fetch(BASE + path, body === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return r.json();
};

for (let i = 0; i < 60 && !(await fetch(BASE).catch(() => null))?.ok; i++) await sleep(1000);
log(`server up · ${scenarios.length} scenarios (${part ? `part ${part}` : "all"}) · real Gemini (${env.GEMINI_MODEL || "default model"})`);

// Upload: one workbook, two managers (one per campaign).
const D = futureDate(21);
const managerOf = (s) => (s.campaign === "Winter Glow Serum" ? "manager.glow@example.com" : "manager.hydra@example.com");
const buf = validWorkbook(
  scenarios.map((s) => ({ creator_id: `C-${s.id}`, name: s.name, email: `creator+${s.id.toLowerCase()}@example.com`, niche: "beauty", standard_fee: s.std, max_fee: s.max })),
  scenarios.map((s) => ({ invite_id: s.id, creator_id: `C-${s.id}`, campaign: s.campaign, deliverables: "1 Instagram reel + 2 stories", post_deadline: D, manager_email: managerOf(s) })),
);
const fd = new FormData();
fd.set("file", new Blob([buf]), `stress-part${part || "all"}.xlsx`);
const upRes = await fetch(`${BASE}/api/upload`, { method: "POST", body: fd });
const upText = await upRes.text();
const up = (() => { try { return JSON.parse(upText); } catch { return { ok: false, status: upRes.status, text: upText.slice(0, 300), server: serverErr.slice(-1500) }; } })();
if (!up.ok) { log("upload failed", JSON.stringify(up).slice(0, 500)); await stop(1); }
log(`uploaded: ${up.invitations} invitations`);

// The creators and the manager.
const state = Object.fromEntries(scenarios.map((s) => [s.id, { step: 0, lastReplied: null }]));
const decided = new Set();
const started = Date.now();
let lastProgress = Date.now(), lastSig = "";
let n = 0;

async function exportData() {
  for (let i = 0; ; i++) {
    const res = await fetch(`${BASE}/api/test/export?prefix=ST-`);
    const j = await res.json().catch(() => ({}));
    if (j.invitations) return j;
    if (i >= 5) throw new Error(`export failed: ${res.status} ${JSON.stringify(j).slice(0, 300)} ${serverErr.slice(-800)}`);
    await sleep(2000);
  }
}

async function tick() {
  const t = Date.now();
  const r = await api("/api/run", {}).catch((e) => ({ error: e.message }));
  return { ms: Date.now() - t, r };
}

while (true) {
  const { ms, r } = await tick();
  const data = await exportData();
  let sent = 0;
  for (const s of scenarios) {
    const st = state[s.id];
    if (st.step >= s.steps.length) continue;
    const inv = data.invitations.find((i) => i.invite_id === s.id);
    if (!inv) continue;
    const appMsgs = data.emails.filter((e) => e.invitation_id === inv.id && e.direction === "OUT" && ["INVITE", "REMINDER", "NEGOTIATION"].includes(e.kind) && e.status === "SENT");
    const last = appMsgs.at(-1);
    if (!last) continue;
    const step = s.steps[st.step];
    if (!step.immediate && last.id === st.lastReplied) continue;           // wait for the app's next email
    if (step.waitFor && !new RegExp(step.waitFor, "i").test(last.body)) continue;
    const res = await api("/api/test/inbound", {
      id: `sim-${s.id}-${st.step}-${n++}`, from: `creator+${s.id.toLowerCase()}@example.com`,
      subject: `Re: [${s.id}] Glowleaf Skincare collaboration: ${s.campaign}`, body: step.say,
      threadId: step.newThread ? null : `log-thread-${inv.id}`,
    });
    if (res.result !== "stored" && res.result !== "duplicate") log(`${s.id}: reply not stored (${res.result})`);
    st.step++; st.lastReplied = last.id; sent++;
  }
  // Manager decisions
  for (const e of data.escalations.filter((x) => x.status === "PENDING" && !decided.has(x.id))) {
    const inv = data.invitations.find((i) => i.id === e.invitation_id);
    const s = scenarios.find((x) => x.id === inv?.invite_id);
    if (!s) continue;
    await api(`/api/escalations/${e.id}`, { decision: s.decision === "REJECT" ? "REJECT" : "APPROVE", note: "Decided by the stress-test manager" });
    decided.add(e.id); sent++;
  }

  const waitingIn = data.emails.filter((e) => e.direction === "IN" && ["RECEIVED", "PROCESSING"].includes(e.status)).length;
  const queued = data.emails.filter((e) => e.direction === "OUT" && ["QUEUED", "SENDING"].includes(e.status)).length;
  const done = scenarios.filter((s) => state[s.id].step >= s.steps.length).length;
  const sig = `${data.emails.length}:${waitingIn}:${queued}:${done}`;
  if (sig !== lastSig || sent) { lastSig = sig; lastProgress = Date.now(); }
  const elapsedMin = (Date.now() - started) / 60000;
  if (n % 5 === 0 || sent) log(`tick ${ms} ms · scripts done ${done}/${scenarios.length} · replies waiting ${waitingIn} · emails queued ${queued} · total emails ${data.emails.length}${r?.error ? ` · run error ${r.error}` : ""}`);
  n++;

  const timersDone = elapsedMin > REMINDER + NO_RESPONSE + 2;
  const quiet = Date.now() - lastProgress > 3 * 60_000;
  if ((timersDone && waitingIn === 0 && queued === 0 && quiet) || elapsedMin > TIMEOUT_MIN) {
    log(elapsedMin > TIMEOUT_MIN ? "timeout reached, reporting now" : "all conversations settled, reporting now");
    break;
  }
  await sleep(3000);
}

await api("/api/test/report-now", {});
await tick(); await tick();
const data = await exportData();
const ev = evaluate(scenarios, data);
if (process.argv.includes("--judge")) {
  log("AI judge grading the AI-written replies…");
  const k = await judge(ev, { apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL || "gemini-3.5-flash-lite" });
  log(`judged ${k} replies`);
}
const sm = summarize(ev);
const base = writeResults(ev, {
  label: `simulation, part ${part || "all"}`, slug: `sim-part${part || "all"}`,
  description: `${scenarios.length} scripted creators against the production build with real Gemini (${env.GEMINI_MODEL || "default"}); emails logged, not sent; reminder after ${REMINDER} min, no-response after ${NO_RESPONSE} more min; report triggered when all conversations settled.`,
});
log(`RESULT ${sm.passed}/${sm.total} scenarios passed · AI read ${sm.intentOk}/${sm.intentTotal} replies correctly (gemini ${sm.gemini}, rules ${sm.rules}) · AI drafts ${sm.drafts.ai}, unsafe ${sm.drafts.unsafe}, unavailable ${sm.drafts.unavailable}`);
log(`report: ${base}.html`);
if (serverErr.includes("Error")) log("server stderr tail:\n" + serverErr.slice(-1500));
await stop(0);
