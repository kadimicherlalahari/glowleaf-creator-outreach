// Called every minute by a scheduler (cron-job.org, or Vercel Cron) with "Authorization: Bearer <CRON_SECRET>".
// Responds immediately and does the work right after, so schedulers with short timeouts (cron-job.org: 30s)
// always see a success. Add ?wait=1 to wait for the result (manual testing).
import { after } from "next/server";
import { runTick } from "@/lib/workflow";
import { ensureWakeChain } from "@/lib/wake";

export const maxDuration = 300;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.get("authorization");
  // Accept "Bearer <secret>", "Bearer<secret>" or just "<secret>" (schedulers' header fields vary).
  const given = (auth ?? "").trim().replace(/^Bearer\s*/i, "").trim();
  if (!secret || given !== secret) {
    // Explain the refusal in the logs without revealing the secret.
    const why = !secret ? "CRON_SECRET not set on server"
      : !auth ? "no Authorization header sent"
      : !given ? "header contains only 'Bearer', the secret is missing"
      : `secret does not match (received ${given.length} characters, expected ${secret.length})`;
    console.warn(`cron tick refused: ${why}`);
    return Response.json({ error: "unauthorized", reason: why.startsWith("secret does not match") ? "secret does not match" : why }, { status: 401 });
  }
  console.log("cron tick accepted");
  if (new URL(req.url).searchParams.get("wait") === "1") return Response.json(await runTick());
  after(async () => {
    await runTick().catch((e) => console.error("cron tick failed", e));
    await ensureWakeChain().catch((e) => console.error("could not start wake chain", e));
  });
  return Response.json({ ok: true, started: new Date().toISOString() });
}
