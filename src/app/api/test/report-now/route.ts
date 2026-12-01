// Testing only (ALLOW_TEST_INBOUND=true): makes running batches due for their final report now.
import { sql } from "@/lib/db";

export async function POST() {
  if (process.env.ALLOW_TEST_INBOUND !== "true") return Response.json({ error: "disabled" }, { status: 404 });
  const rows = await sql`update batches set report_due_at = now() where status = 'ACTIVE' returning id`;
  return Response.json({ ok: true, batches: rows.length });
}
