import "server-only";
import { config } from "./config";
import { sql, logEvent } from "./db";
import { queueEmail } from "./email";
import { baseSubject, inviteEmail, validationEmail } from "./templates";
import { validateWorkbook, isEmail, type ValidationError } from "./validate";
import { gmailStatus } from "./gmail";

export type UploadResult =
  | { ok: true; batchId: string; invitations: number }
  | { ok: false; batchId: string | null; errors: ValidationError[] };

/**
 * extraEmails is optional: a comma/space separated list of people who should also get the full report.
 * Every manager_email in the file always gets a report for their own invitations.
 */
export async function handleUpload(filename: string, buffer: Buffer, extraEmails: string): Promise<UploadResult> {
  const extras = [...new Set(extraEmails.split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean))];
  const bad = extras.filter((e) => !isEmail(e));
  if (bad.length) {
    return { ok: false, batchId: null, errors: [{ sheet: "Upload", message: `Not a valid email address: ${bad.join(", ")}. Fix it or leave the box empty.` }] };
  }
  const owner = extras.join(", "); // stored on the batch; empty when none

  if (config.emailMode === "gmail" && !(await gmailStatus()).connected) {
    return { ok: false, batchId: null, errors: [{ sheet: "Upload", message: "Connect Gmail first (button at the top). All emails are sent from that account." }] };
  }

  const result = validateWorkbook(buffer);

  // Invite IDs are used to match replies, so they must not clash with a batch that is still running.
  if (result.invitations.length) {
    const ids = result.invitations.map((i) => i.invite_id);
    const clash = await sql`
      select i.invite_id from invitations i join batches b on b.id = i.batch_id
      where b.status = 'ACTIVE' and i.invite_id in ${sql(ids)}`;
    for (const c of clash) {
      result.errors.push({ sheet: "Invitations", column: "invite_id", message: `invite_id "${c.invite_id}" is already used by an active campaign batch.` });
    }
  }

  if (result.errors.length) {
    const [batch] = await sql`
      insert into batches (filename, owner_email, status, errors)
      values (${filename}, ${owner}, 'INVALID', ${sql.json(result.errors)}) returning id`;
    // Ask the manager(s) for a corrected file; extra recipients are told too. If the file is too broken to
    // name any manager, the brand's own inbox (the connected Gmail account) is told instead.
    let recipients = [...new Set([...result.managerEmails, ...extras])];
    if (!recipients.length) {
      const own = (await gmailStatus()).email;
      if (own) recipients = [own];
    }
    for (const to of recipients) {
      await queueEmail({
        batchId: batch.id, kind: "VALIDATION", to,
        subject: `Action needed: corrections required for "${filename}"`,
        body: validationEmail(filename, result.errors, config.appUrl),
      });
    }
    await logEvent(`Upload "${filename}" failed validation with ${result.errors.length} error(s). ${recipients.length ? `Correction request emailed to ${recipients.join(", ")}.` : "No valid manager email in the file, so nobody could be emailed."}`, { batchId: batch.id, level: "warn" });
    return { ok: false, batchId: batch.id, errors: result.errors };
  }

  // Valid: store everything and queue one invitation per creator in a single transaction.
  const batchId = await sql.begin(async (tx) => {
    const [batch] = await tx`
      insert into batches (filename, owner_email, status, report_due_at)
      values (${filename}, ${owner}, 'ACTIVE', now() + make_interval(secs => ${Math.round(config.reportAfterMin * 60)}))
      returning id`;
    const creators = new Map(result.creators.map((c) => [c.creator_id, c]));
    for (const c of result.creators) {
      await tx`insert into creators ${tx({ batch_id: batch.id, ...c })}`;
    }
    for (const inv of result.invitations) {
      const c = creators.get(inv.creator_id)!;
      const [row] = await tx`
        insert into invitations ${tx({ batch_id: batch.id, ...inv, current_offer: c.standard_fee })} returning id`;
      await tx`
        insert into emails (batch_id, invitation_id, direction, kind, to_email, subject, body, status)
        values (${batch.id}, ${row.id}, 'OUT', 'INVITE', ${c.email}, ${baseSubject(inv.invite_id, inv.campaign)},
                ${inviteEmail({ name: c.name, ...inv, standard_fee: c.standard_fee }, config.currency)}, 'QUEUED')`;
    }
    await tx`insert into events (batch_id, message) values (${batch.id},
      ${`Upload "${filename}" validated: ${result.invitations.length} invitation(s) queued. Report due in ${config.reportAfterMin} minutes.`})`;
    return batch.id as string;
  });

  return { ok: true, batchId, invitations: result.invitations.length };
}
