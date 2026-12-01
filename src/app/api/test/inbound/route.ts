// Testing only (ALLOW_TEST_INBOUND=true): injects a creator reply as if it arrived in Gmail.
import { randomUUID } from "node:crypto";
import { ingestInbound } from "@/lib/negotiation";

export async function POST(req: Request) {
  if (process.env.ALLOW_TEST_INBOUND !== "true") return Response.json({ error: "disabled" }, { status: 404 });
  const b = await req.json();
  const result = await ingestInbound({
    externalId: b.id ?? `test-${randomUUID()}`, from: String(b.from), subject: String(b.subject ?? ""), body: String(b.body), threadId: b.threadId ?? null,
  });
  return Response.json({ result });
}
