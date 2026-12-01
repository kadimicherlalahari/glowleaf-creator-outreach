import { after } from "next/server";
import { retryFailed } from "@/lib/email";
import { runTick } from "@/lib/workflow";

export async function POST() {
  const count = await retryFailed();
  after(() => runTick().catch((e) => console.error(e)));
  return Response.json({ ok: true, requeued: count });
}
