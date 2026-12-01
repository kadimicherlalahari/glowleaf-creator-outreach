// One link of the self-wake chain (see src/lib/wake.ts). Called only by the app itself.
import { after } from "next/server";
import { runTick } from "@/lib/workflow";
import { WAKE_INTERVAL_MS, callWake, endChain, hasActiveCampaign, heartbeat } from "@/lib/wake";

export const maxDuration = 300;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const chainId = new URL(req.url).searchParams.get("chain") ?? "";
  if (!(await heartbeat(chainId))) return Response.json({ ok: true, stopped: "replaced by a newer chain" });

  after(async () => {
    const started = Date.now();
    try {
      await runTick();
    } catch (e) {
      console.error("wake tick failed", e);
    }
    if (!(await hasActiveCampaign())) {
      await endChain(chainId);
      return;
    }
    const wait = WAKE_INTERVAL_MS - (Date.now() - started);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    if (!(await heartbeat(chainId))) return; // a newer chain took over
    if (!(await callWake(chainId))) {
      // Mark the chain as gone so the very next dashboard visit, upload or decision starts a new one.
      await endChain(chainId);
      console.error("wake chain broken; it restarts on the next dashboard visit, upload or decision");
    }
  });
  return Response.json({ ok: true });
}
