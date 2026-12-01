// One link of the self-wake chain (see src/lib/wake.ts). Called only by the app itself.
import { after } from "next/server";
import { runTick } from "@/lib/workflow";
import { heartbeat, runLink } from "@/lib/wake";

export const maxDuration = 300;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const chainId = new URL(req.url).searchParams.get("chain") ?? "";
  if (!(await heartbeat(chainId))) return Response.json({ ok: true, stopped: "replaced by a newer chain" });
  // Respond at once; the work happens after the response (maxDuration leaves ~60 s spare for the budget below).
  after(() => runLink(chainId, runTick, 230_000).then((r) => r !== "next" && console.log(`wake link ended: ${r}`)));
  return Response.json({ ok: true });
}
