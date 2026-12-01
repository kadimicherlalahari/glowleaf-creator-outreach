import { after } from "next/server";
import { getDashboard } from "@/lib/dashboard";
import { ensureWakeChain } from "@/lib/wake";

export async function GET(req: Request) {
  const batch = new URL(req.url).searchParams.get("batch");
  // Restart the self-wake chain if a campaign is running and the chain has stopped.
  after(() => ensureWakeChain().catch((e) => console.error("could not start wake chain", e)));
  return Response.json(await getDashboard(batch));
}
