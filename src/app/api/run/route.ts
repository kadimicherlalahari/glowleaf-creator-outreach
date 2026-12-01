import { runTick } from "@/lib/workflow";

export const maxDuration = 300;

export async function POST() {
  return Response.json(await runTick());
}
