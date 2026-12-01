// Testing only: everything the stress-test evaluator needs about the invitations whose ID starts with a prefix.
import "server-only";
import { sql } from "./db";

export async function exportRun(prefix: string) {
  const like = `${prefix}%`;
  const invitations = await sql`
    select i.id, i.batch_id, i.invite_id, i.status, i.agreed_fee, i.current_offer, i.final_offer_made, i.do_not_contact,
           i.clarification_asked, i.reminder_sent_at, i.manager_email, i.campaign, c.name, c.email, c.standard_fee, c.max_fee
    from invitations i join creators c on c.batch_id = i.batch_id and c.creator_id = i.creator_id
    where i.invite_id like ${like} order by i.id`;
  const batchIds = [...new Set(invitations.map((i) => i.batch_id as string))];
  const emails = batchIds.length ? await sql`
    select id, batch_id, invitation_id, direction, kind, status, to_email, from_email, subject, body, ai_summary, created_at
    from emails where batch_id in ${sql(batchIds)} order by created_at, id` : [];
  const escalations = invitations.length ? await sql`
    select e.id, e.invitation_id, e.status, e.reason from escalations e where e.invitation_id in ${sql(invitations.map((i) => i.id as number))}` : [];
  const batches = batchIds.length ? await sql`select id, filename, status, created_at, report_due_at, reported_at from batches where id in ${sql(batchIds)}` : [];
  return { invitations, emails, escalations, batches };
}
