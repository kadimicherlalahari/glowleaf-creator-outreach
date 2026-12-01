import { after } from "next/server";
import { decideEscalation, runTick } from "@/lib/workflow";
import { ensureWakeChain } from "@/lib/wake";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  if (!["APPROVE", "REJECT"].includes(body.decision)) return Response.json({ ok: false, error: "decision must be APPROVE or REJECT" }, { status: 400 });
  const note = typeof body.note === "string" && body.note.trim() ? body.note.trim().slice(0, 1000) : null;
  const res = await decideEscalation(Number(id), body.decision === "APPROVE", note);
  if (res.ok) after(async () => {
    await runTick().catch((e) => console.error(e));
    await ensureWakeChain().catch((e) => console.error(e));
  });
  return Response.json(res, { status: res.ok ? 200 : 409 });
}
