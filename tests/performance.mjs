// PERFORMANCE TEST: speed of file validation on large workbooks and dashboard response times under
// concurrent load.  Run: npm run test:perf [-- <base url>]   (no base url = validation only)
import { performance } from "node:perf_hooks";
import { validWorkbook, futureDate } from "./helpers/workbook.mjs";

const BASE = process.argv[2]?.replace(/\/$/, "");
const pct = (xs, p) => xs.slice().sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))];
let failed = 0;
const check = (ok, msg) => { console.log(`  ${ok ? "✔" : "✖"} ${msg}`); if (!ok) failed++; };

const { validateWorkbook } = await import("../src/lib/validate.ts");

console.log("Validation speed (budget: 2,000 rows in under 3 s)");
for (const n of [100, 500, 2000]) {
  const D = futureDate(30);
  const buf = validWorkbook(
    Array.from({ length: n }, (_, i) => ({ creator_id: `C${i}`, name: `Creator ${i}`, email: `c${i}@example.com`, niche: "skin", standard_fee: 10000, max_fee: 12000 })),
    Array.from({ length: n }, (_, i) => ({ invite_id: `P-${i}`, creator_id: `C${i}`, campaign: "Glow", deliverables: "1 reel", post_deadline: D, manager_email: "m@example.com" })),
  );
  const t = performance.now();
  const r = validateWorkbook(buf);
  const ms = performance.now() - t;
  check(r.ok && ms < (n === 2000 ? 3000 : 1500), `${n} creators + ${n} invitations validated in ${ms.toFixed(0)} ms`);
}

if (BASE) {
  const total = 60, concurrency = 6, times = [];
  let errors = 0;
  console.log(`\nDashboard load: ${total} requests, ${concurrency} at a time, ${BASE}  (budget: p95 under 3 s, no errors)`);
  let next = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < total) {
      next++;
      const t = performance.now();
      const r = await fetch(`${BASE}/api/dashboard`).catch(() => null);
      times.push(performance.now() - t);
      if (!r?.ok) errors++; else await r.arrayBuffer();
    }
  }));
  console.log(`  p50 ${pct(times, 50).toFixed(0)} ms · p95 ${pct(times, 95).toFixed(0)} ms · max ${Math.max(...times).toFixed(0)} ms`);
  check(errors === 0, `${errors} failed requests`);
  check(pct(times, 95) < 3000, `p95 under 3 s`);
}
console.log(`\nPerformance: ${failed ? "FAILED" : "passed"}`);
process.exitCode = failed ? 1 : 0;
