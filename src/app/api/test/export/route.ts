// Testing only (ALLOW_TEST_INBOUND=true): full data for the stress-test evaluator.
import { connection } from "next/server";
import { exportRun } from "@/lib/testExport";

export async function GET(req: Request) {
  await connection(); // never prerender: the setting below is read at request time
  if (process.env.ALLOW_TEST_INBOUND !== "true") return Response.json({ error: "disabled" }, { status: 404 });
  return Response.json(await exportRun(new URL(req.url).searchParams.get("prefix") ?? "ST-"));
}
