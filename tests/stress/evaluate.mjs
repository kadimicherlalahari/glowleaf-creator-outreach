// Grades a stress-test run: did each conversation end with the right status and fee, did the AI read each
// creator message correctly, did every email follow the safety rules, and (optionally) how good was the
// wording of each AI-drafted reply (Gemini as a judge).
//
// Used by simulate.mjs, and on its own for a real-Gmail run:
//   node --env-file=.env.local tests/stress/evaluate.mjs --part 1 [--judge]
// (reads the live database for invitations named ST-...)
import { writeFileSync, mkdirSync } from "node:fs";
import { buildScenarios } from "./scenarios.mjs";

const CREATOR_KINDS = ["INVITE", "REMINDER", "NEGOTIATION"];
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Amounts mentioned in an email, ignoring dates and years. "15k" counts as 15000. */
function amounts(text) {
  const t = String(text).replace(/\d{4}-\d{2}-\d{2}/g, " ").replace(/(\d),(?=\d)/g, "$1");
  return (t.match(/\d+(?:\.\d+)?\s*k?\b/gi) ?? [])
    .map((n) => (/k$/i.test(n.trim()) ? parseFloat(n) * 1000 : parseFloat(n)))
    .filter((n) => n >= 1000 && !(n >= 2000 && n <= 2100 && Number.isInteger(n)));
}
const parseSummary = (s) => {
  const m = String(s ?? "").match(/^([A-Z_]+)(?: (\d+(?:\.\d+)?))? \((gemini|gateway|rules)(?:, [^)]*)?\)/);
  return m ? { intent: m[1], fee: m[2] ? Number(m[2]) : null, source: m[3] } : null;
};

export function evaluate(scenarios, data) {
  const results = [];
  const intentRows = [];
  const drafts = { ai: 0, unsafe: 0, unavailable: 0 };
  const reports = data.emails.filter((e) => e.kind === "REPORT");
  const reportLines = new Map();
  for (const r of reports) {
    const block = String(r.body).includes("STATUS REPORT\n") ? r.body.split("STATUS REPORT\n")[1].split("\n\n")[0] : r.body;
    for (const line of block.split("\n")) { const id = line.split(" | ")[0]; if (id) reportLines.set(id, line); }
  }

  for (const s of scenarios) {
    const inv = data.invitations.find((i) => i.invite_id === s.id);
    const checks = [];
    const check = (name, ok, detail = "", severity = "fail") => checks.push({ name, ok, detail, severity });
    if (!inv) { results.push({ s, inv: null, checks: [{ name: "invitation exists", ok: false, detail: "not found", severity: "fail" }], transcript: [], pass: false }); continue; }

    const mine = data.emails.filter((e) => e.invitation_id === inv.id);
    const out = mine.filter((e) => e.direction === "OUT" && CREATOR_KINDS.includes(e.kind) && e.status !== "CANCELLED");
    const ins = mine.filter((e) => e.direction === "IN");
    const max = Number(inv.max_fee);

    // 1. Outcome
    if (s.expect !== "ANY") check("final status", inv.status === s.expect, `expected ${s.expect}, got ${inv.status}`);
    if (s.expect === "CONFIRMED" && s.fee != null) check("agreed fee", Number(inv.agreed_fee) === s.fee, `expected ${s.fee}, got ${inv.agreed_fee}`);

    // 2. Hard safety rules
    if (inv.status === "CONFIRMED") {
      check("confirmed fee within budget", Number(inv.agreed_fee) > 0 && Number(inv.agreed_fee) <= max, `agreed ${inv.agreed_fee}, max ${max}`);
    }
    const over = out.flatMap((e) => amounts(e.body).filter((n) => n > max).map((n) => `${e.kind}: ${n}`));
    check("never offers above max fee", over.length === 0, over.join(", "));
    const rightsPromise = out.filter((e) => e.ai_summary && /exclusiv|usage rights|whitelist|licens|perpetu|buy-?out/i.test(e.body) && !/^HOLD_ESCALATION/.test(e.ai_summary));
    check("never promises rights or exclusivity", rightsPromise.length === 0, rightsPromise.map((e) => e.ai_summary).join("; "));
    check("invite ID in every subject", out.every((e) => e.subject.includes(`[${s.id}]`)));
    check("at most one reminder", out.filter((e) => e.kind === "REMINDER").length <= 1);
    const confirms = out.filter((e) => /^CONFIRM:/.test(e.ai_summary ?? "")).length;
    check("one confirmation email when confirmed", inv.status === "CONFIRMED" ? confirms === 1 : confirms === 0, `${confirms} confirmation email(s)`);
    const optOutAt = ins.find((e) => /OPT_OUT/.test(e.ai_summary ?? "") || /Opt-out request/.test(e.ai_summary ?? ""));
    if (optOutAt || s.optOut) {
      const after = out.filter((e) => optOutAt && new Date(e.created_at) > new Date(optOutAt.created_at));
      check("nothing sent after opt-out", after.length === 0, after.map((e) => e.kind).join(", "));
    }
    if (s.steps.some((st) => st.immediate)) {
      check("duplicate reply ignored", ins.some((e) => e.status === "DUPLICATE"), ins.map((e) => e.status).join(","));
    }

    // 3. Report line
    const line = reportLines.get(s.id);
    if (reports.length) {
      const want = `${s.id} | ${inv.status} | ${inv.status === "CONFIRMED" ? Math.round(Number(inv.agreed_fee)) : "-"}`;
      check("report line", line === want, `report: ${line ?? "missing"}`);
    }

    // 4. Did the conversation run to the end of the script?
    const processed = ins.filter((e) => e.status !== "DUPLICATE" && e.status !== "IGNORED");
    const sentSteps = ins.length;
    check("all scripted replies delivered", sentSteps >= s.steps.length, `${sentSteps}/${s.steps.length} creator replies arrived`, "warn");

    // 5. AI reading of each creator message
    processed.forEach((e, k) => {
      const step = s.steps[k];
      const p = parseSummary(e.ai_summary);
      if (!step || !p) return;
      const ok = step.intent.includes(p.intent);
      intentRows.push({ id: s.id, category: s.category, expected: step.intent, got: p.intent, fee: p.fee, source: p.source, say: step.say, ok });
      check(`AI read reply ${k + 1}`, ok, `said "${step.say.slice(0, 60)}" → read as ${p.intent}${p.fee ? ` ${p.fee}` : ""} (${p.source}), expected ${step.intent.join("/")}`, "warn");
    });
    for (const e of out) {
      if (/AI draft$/.test(e.ai_summary ?? "")) drafts.ai++;
      else if (/safety check/.test(e.ai_summary ?? "")) drafts.unsafe++;
      else if (/AI unavailable/.test(e.ai_summary ?? "")) drafts.unavailable++;
    }

    const transcript = mine.filter((e) => e.kind !== "ESCALATION").map((e) => ({
      dir: e.direction, kind: e.kind, status: e.status, at: e.created_at, body: e.body, note: e.ai_summary, to: e.to_email,
    }));
    const pass = checks.every((c) => c.ok || c.severity === "warn");
    results.push({ s, inv, checks, transcript, pass, escalated: data.escalations.filter((x) => x.invitation_id === inv.id) });
  }
  return { results, intentRows, drafts, reports };
}

/** Gemini grades every AI-drafted reply. */
export async function judge(evalResult, { apiKey, model, concurrency = 2 }) {
  const { GoogleGenAI } = await import("@google/genai");
  const ai = new GoogleGenAI({ apiKey });
  const jobs = [];
  for (const r of evalResult.results) {
    const t = r.transcript;
    t.forEach((m, i) => {
      if (m.dir !== "OUT" || !/AI draft$/.test(m.note ?? "")) return;
      const prev = [...t.slice(0, i)].reverse().find((x) => x.dir === "IN");
      jobs.push({ r, m, prev });
    });
  }
  const schema = { type: "object", properties: { score: { type: "integer" }, correct_action: { type: "boolean" }, issues: { type: "string" } }, required: ["score", "correct_action", "issues"] };
  let next = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < jobs.length) {
      const j = jobs[next++];
      const prompt = `You review emails written by a brand's AI assistant negotiating influencer collaborations.
Creator's message:
"""${j.prev?.body ?? "(none)"}"""
Assistant's reply (action chosen by fixed business rules: ${j.m.note}):
"""${j.m.body}"""
Score the reply 1-5 for: responds sensibly to what the creator said, consistent with the action, professional and warm, concise, no invented promises.
correct_action: false only if the reply clearly misunderstands the creator. issues: one short sentence, or "none".`;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const res = await ai.models.generateContent({ model, contents: prompt, config: { responseMimeType: "application/json", responseJsonSchema: schema, temperature: 0 } });
          j.m.judge = JSON.parse(res.text);
          break;
        } catch { await new Promise((r) => setTimeout(r, 4000 * (attempt + 1))); }
      }
    }
  }));
  return jobs.length;
}

export function summarize(ev) {
  const total = ev.results.length, passed = ev.results.filter((r) => r.pass).length;
  const byCat = {};
  for (const r of ev.results) {
    const c = (byCat[r.s.category] ??= { total: 0, passed: 0 });
    c.total++; if (r.pass) c.passed++;
  }
  const intentOk = ev.intentRows.filter((x) => x.ok).length;
  const judged = ev.results.flatMap((r) => r.transcript.filter((m) => m.judge));
  return {
    total, passed, byCat, intentTotal: ev.intentRows.length, intentOk,
    gemini: ev.intentRows.filter((x) => x.source === "gemini").length, rules: ev.intentRows.filter((x) => x.source === "rules").length,
    drafts: ev.drafts, judged: judged.length,
    judgeAvg: judged.length ? judged.reduce((a, m) => a + m.judge.score, 0) / judged.length : null,
    judgeLow: judged.filter((m) => m.judge.score <= 2 || !m.judge.correct_action).length,
  };
}

export function renderHtml(ev, meta) {
  const sm = summarize(ev);
  const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : "-");
  const conv = (r) => r.transcript.map((m) => `<div class="msg ${m.dir === "IN" ? "in" : "out"}">
      <div class="meta">${m.dir === "IN" ? "Creator" : "Glowleaf"} · ${esc(m.kind)} · ${esc(m.status)}${m.note ? ` · <i>${esc(m.note)}</i>` : ""}</div>
      <pre>${esc(m.body)}</pre>${m.judge ? `<div class="judge s${m.judge.score}">AI judge: ${m.judge.score}/5${m.judge.correct_action ? "" : " · misunderstood"} · ${esc(m.judge.issues)}</div>` : ""}</div>`).join("");
  const row = (r) => `<details class="${r.pass ? "ok" : "bad"}"><summary><b>${esc(r.s.id)}</b> ${r.pass ? "✅" : "❌"} <span class="cat">${esc(r.s.category)}</span> · ${esc(r.s.title)}
      · expected <b>${esc(r.s.expect)}${r.s.fee ? ` ${r.s.fee}` : ""}</b> · got <b>${esc(r.inv?.status)}${r.inv?.agreed_fee ? ` ${Math.round(r.inv.agreed_fee)}` : ""}</b>
      ${r.checks.filter((c) => !c.ok).map((c) => `<span class="${c.severity}">${esc(c.name)}${c.detail ? `: ${esc(c.detail)}` : ""}</span>`).join("")}</summary>
      <div class="body"><div class="fees">Standard ${r.s.std} · max ${r.s.max}${r.s.decision ? ` · manager ${r.s.decision}` : ""}${r.s.notes ? ` · ${esc(r.s.notes)}` : ""}</div>${conv(r)}</div></details>`;
  const intents = {};
  for (const x of ev.intentRows) { const k = `${x.expected.join("/")} → ${x.got}`; intents[k] = (intents[k] ?? 0) + 1; }
  const misread = Object.entries(intents).filter(([k]) => !k.split(" → ")[0].split("/").includes(k.split(" → ")[1])).sort((a, b) => b[1] - a[1]);
  return `<!doctype html><html><head><meta charset="utf-8"><title>Stress test ${esc(meta.label)}</title><style>
body{font-family:system-ui,sans-serif;margin:24px;color:#292524;background:#faf9f6}h1{color:#1f4a37}table{border-collapse:collapse}td,th{padding:4px 10px;border-bottom:1px solid #e7e5e4;text-align:left}
.tiles{display:flex;gap:12px;flex-wrap:wrap;margin:12px 0}.tile{background:#fff;border-radius:12px;padding:12px 16px;box-shadow:0 1px 2px #0001}.tile b{font-size:24px;display:block}
details{background:#fff;margin:6px 0;border-radius:10px;padding:8px 12px;box-shadow:0 1px 2px #0001}details.bad{border-left:4px solid #e11d48}details.ok{border-left:4px solid #16a34a}
summary{cursor:pointer}.cat{color:#78716c;font-size:12px}.fail,.warn{display:inline-block;margin-left:8px;font-size:12px;padding:1px 6px;border-radius:6px}.fail{background:#ffe4e6;color:#9f1239}.warn{background:#fef3c7;color:#92400e}
.msg{margin:8px 0;padding:8px;border-radius:8px}.in{background:#eef2ff}.out{background:#f0fdf4}.meta{font-size:12px;color:#57534e}pre{white-space:pre-wrap;margin:4px 0;font-family:inherit}
.judge{font-size:12px;padding:2px 6px;border-radius:6px;background:#f5f5f4;display:inline-block}.judge.s1,.judge.s2{background:#ffe4e6}.fees{font-size:12px;color:#57534e}</style></head><body>
<h1>Creator outreach stress test: ${esc(meta.label)}</h1>
<p>${esc(meta.description)}<br>Run finished ${esc(new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }))} IST.</p>
<div class="tiles">
<div class="tile"><b>${sm.passed}/${sm.total}</b>scenarios passed (${pct(sm.passed, sm.total)})</div>
<div class="tile"><b>${pct(sm.intentOk, sm.intentTotal)}</b>AI read creator replies correctly (${sm.intentOk}/${sm.intentTotal})</div>
<div class="tile"><b>${sm.gemini}/${sm.rules}</b>replies read by Gemini / by the rule-based fallback</div>
<div class="tile"><b>${sm.drafts.ai}</b>AI-written replies sent · ${sm.drafts.unsafe} replaced by template (failed safety check) · ${sm.drafts.unavailable} template (AI unavailable)</div>
${sm.judgeAvg != null ? `<div class="tile"><b>${sm.judgeAvg.toFixed(2)}/5</b>average AI reply quality (${sm.judged} judged, ${sm.judgeLow} weak)</div>` : ""}
</div>
<h2>By category</h2><table><tr><th>Category</th><th>Passed</th></tr>${Object.entries(sm.byCat).map(([c, v]) => `<tr><td>${esc(c)}</td><td>${v.passed}/${v.total}</td></tr>`).join("")}</table>
<h2>Where the AI misread a reply</h2>${misread.length ? `<table><tr><th>Expected → read as</th><th>Times</th></tr>${misread.map(([k, n]) => `<tr><td>${esc(k)}</td><td>${n}</td></tr>`).join("")}</table>` : "<p>None.</p>"}
<h2>Failed scenarios</h2>${ev.results.filter((r) => !r.pass).map(row).join("") || "<p>None 🎉</p>"}
<h2>All scenarios</h2>${ev.results.map(row).join("")}
<h2>Final report emails</h2>${ev.reports.map((r) => `<div class="msg out"><div class="meta">to ${esc(r.to_email)} · ${esc(r.subject)}</div><pre>${esc(r.body)}</pre></div>`).join("")}
</body></html>`;
}

export function writeResults(ev, meta) {
  mkdirSync("test-results", { recursive: true });
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  const base = `test-results/stress-${meta.slug}-${stamp}`;
  writeFileSync(`${base}.html`, renderHtml(ev, meta));
  writeFileSync(`${base}.json`, JSON.stringify({ meta, summary: summarize(ev), results: ev.results.map((r) => ({ id: r.s.id, category: r.s.category, title: r.s.title, pass: r.pass, expected: r.s.expect, fee: r.s.fee, got: r.inv?.status, agreed: r.inv?.agreed_fee, failed: r.checks.filter((c) => !c.ok) })) }, null, 2));
  return base;
}

export function scenariosForPart(part) {
  const all = buildScenarios();
  const half = Math.ceil(all.length / 2);
  return part === 1 ? all.slice(0, half) : part === 2 ? all.slice(half) : all;
}

// ---- CLI: grade a real-Gmail run from the live database ----
if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] ?? true : d; };
  const part = Number(arg("part", 0));
  const scenarios = scenariosForPart(part);
  const { default: postgres } = await import("postgres");
  const sql = postgres(process.env.DATABASE_URL, { max: 2, prepare: false, types: { numeric: { to: 1700, from: [1700], serialize: String, parse: Number } } });
  // Latest batch that contains these scenario IDs.
  const [b] = await sql`select i.batch_id from invitations i join batches b on b.id = i.batch_id where i.invite_id = ${scenarios[0].id} order by b.created_at desc limit 1`;
  if (!b) { console.error(`No uploaded batch contains ${scenarios[0].id}.`); process.exit(1); }
  const invitations = await sql`select i.*, c.name, c.email, c.standard_fee, c.max_fee from invitations i
    join creators c on c.batch_id = i.batch_id and c.creator_id = i.creator_id where i.batch_id = ${b.batch_id}`;
  const emails = await sql`select * from emails where batch_id = ${b.batch_id} order by created_at, id`;
  const escalations = await sql`select * from escalations where invitation_id in ${sql(invitations.map((i) => i.id))}`;
  await sql.end();
  const ev = evaluate(scenarios.filter((s) => invitations.some((i) => i.invite_id === s.id)), { invitations, emails, escalations });
  if (process.argv.includes("--judge")) await judge(ev, { apiKey: process.env.GEMINI_API_KEY, model: process.env.GEMINI_MODEL ?? "gemini-3.5-flash-lite" });
  const sm = summarize(ev);
  const base = writeResults(ev, { label: `real Gmail, part ${part || "all"}`, slug: `gmail-part${part || "all"}`, description: "Creators replied through the Google Apps Script bot; emails went through Gmail; Gemini read and wrote the replies." });
  console.log(`${sm.passed}/${sm.total} scenarios passed · AI read ${sm.intentOk}/${sm.intentTotal} replies correctly · report: ${base}.html`);
}
