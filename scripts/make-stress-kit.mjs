// Builds the real-Gmail stress kit in test-kit/stress/:
//   part-1.xlsx, part-2.xlsx   upload one per day (about 100 creators each)
//   creator-bot-A.gs, -B.gs     Google Apps Script for each creator account (A also plays the manager)
//
//   node scripts/make-stress-kit.mjs --creators first@gmail.com,second@gmail.com \
//        --managers manager1@gmail.com,manager2@gmail.com --sender sending-account@school.co
//
// Creator addresses become first+st001@gmail.com, second+st002@gmail.com, ... (Gmail delivers "+" aliases
// to the same inbox), alternating between the creator accounts so each one stays under Google's daily quota.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { validWorkbook, futureDate } from "../tests/helpers/workbook.mjs";
import { scenariosForPart } from "../tests/stress/evaluate.mjs";

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const creators = arg("creators", "chalolahari@gmail.com").split(",").map((s) => s.trim()).filter(Boolean);
const managers = arg("managers", "useitfortrail18@gmail.com,useitfortrail18+haircare@gmail.com").split(",").map((s) => s.trim());
const sender = arg("sender", "");
const appUrl = arg("app", "https://glowleaf-creator-outreach-iota.vercel.app");
if (!sender) { console.error("Pass --sender <the Gmail account connected to the app>"); process.exit(1); }
for (const c of creators) if (managers.some((m) => m.split("+")[0].split("@")[0] === c.split("@")[0]) || c === sender) {
  console.error(`Creator account ${c} must differ from the managers and the sender.`); process.exit(1);
}

const dir = new URL("../test-kit/stress/", import.meta.url);
mkdirSync(dir, { recursive: true });
const alias = (base, id) => { const [l, d] = base.split("@"); return `${l}+${id.toLowerCase().replace("-", "")}@${d}`; };
const managerOf = (s) => managers[s.campaign === "Winter Glow Serum" ? 0 : Math.min(1, managers.length - 1)];

const all = scenariosForPart(0);
const accountOf = new Map(all.map((s, i) => [s.id, i % creators.length]));
const D = futureDate(21);
for (const part of [1, 2]) {
  const sc = scenariosForPart(part);
  const buf = validWorkbook(
    sc.map((s) => ({ creator_id: `C-${s.id}`, name: s.name, email: alias(creators[accountOf.get(s.id)], s.id), niche: "beauty", standard_fee: s.std, max_fee: s.max })),
    sc.map((s) => ({ invite_id: s.id, creator_id: `C-${s.id}`, campaign: s.campaign, deliverables: "1 Instagram reel + 2 stories", post_deadline: D, manager_email: managerOf(s) })),
  );
  writeFileSync(new URL(`part-${part}.xlsx`, dir), buf);
  const replies = sc.reduce((a, s) => a + s.steps.length, 0);
  const perAccount = creators.map((_, k) => sc.filter((s) => accountOf.get(s.id) === k).reduce((a, s) => a + s.steps.length, 0));
  console.log(`part-${part}.xlsx: ${sc.length} creators, ${replies} scripted replies (${perAccount.map((n, k) => `${creators[k]}: ${n}`).join(", ")})`);
  if (perAccount.some((n) => n > 95)) console.warn(`  ⚠ more than ~95 replies for one account: Google may stop that account's script for the day. Add another creator account.`);
}

const tpl = readFileSync(new URL("../tests/stress/creator-bot.template.gs", import.meta.url), "utf8");
creators.forEach((c, k) => {
  const mine = Object.fromEntries(all.filter((s) => accountOf.get(s.id) === k).map((s) => [s.id, {
    s: s.steps.map(({ say, waitFor, immediate, newThread, html }) => ({ say, ...(waitFor && { waitFor }), ...(immediate && { immediate }), ...(newThread && { newThread }), ...(html && { html }) })),
    ...(s.decision && { d: s.decision }),
  }]));
  // The manager bot (account A) needs every scenario's decision.
  if (k === 0) for (const s of all) if (s.decision && !mine[s.id]) mine[s.id] = { s: [], d: s.decision };
  const code = tpl.replace("__SENDER__", sender).replace("__APP_URL__", appUrl).replace("__DECIDE__", k === 0 ? "true" : "false")
    .replace("__SCENARIOS__", JSON.stringify(mine, null, 1));
  const name = `creator-bot-${String.fromCharCode(65 + k)}.gs`;
  writeFileSync(new URL(name, dir), code);
  console.log(`${name}: install in ${c}${k === 0 ? " (also approves/rejects escalations)" : ""}`);
});
