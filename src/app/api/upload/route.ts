import { after } from "next/server";
import { handleUpload } from "@/lib/upload";
import { runTick } from "@/lib/workflow";
import { ensureWakeChain } from "@/lib/wake";

export const maxDuration = 300;

export async function POST(req: Request) {
  const form = await req.formData();
  const file = form.get("file");
  const extras = String(form.get("extra_emails") ?? form.get("owner_email") ?? "");
  if (!(file instanceof File) || !file.size) {
    return Response.json({ ok: false, errors: [{ sheet: "Upload", message: "Please choose an Excel file." }] }, { status: 400 });
  }
  if (!/\.(xlsx|xls)$/i.test(file.name) || file.size > 5 * 1024 * 1024) {
    return Response.json({ ok: false, errors: [{ sheet: "Upload", message: "Upload an .xlsx or .xls file under 5 MB." }] }, { status: 400 });
  }
  const result = await handleUpload(file.name, Buffer.from(await file.arrayBuffer()), extras);
  // Send invitations (or the correction request) in the background after responding.
  after(async () => {
    await runTick().catch((e) => console.error("tick after upload failed", e));
    await ensureWakeChain().catch((e) => console.error("could not start wake chain", e));
  });
  return Response.json(result, { status: result.ok ? 200 : 422 });
}
