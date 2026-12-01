// Background work. runTick() is called by the cron endpoint, after uploads/decisions, and by "Run now".
import "server-only";
import { config } from "./config";
import { sql, logEvent, loadInvitation } from "./db";
import { processOutbox, queueEmail } from "./email";
import { pollGmail } from "./gmail";
import { processInbound } from "./negotiation";
import { baseSubject, decisionEmail, reminderEmail, reportEmail } from "./templates";

/** One reminder to creators who never replied; NO_RESPONSE if still silent after it. */
export async function runReminders() {
  const due = await sql`
    select i.id from invitations i join batches b on b.id = i.batch_id
    where b.status = 'ACTIVE' and i.status = 'INVITED' and not i.replied and not i.do_not_contact
      and i.reminder_sent_at is null and i.invited_at < now() - make_interval(secs => ${Math.round(config.reminderAfterMin * 60)})`;
  for (const { id } of due) {
    // Claim first so two concurrent runs can't both send a reminder.
    const [claimed] = await sql`update invitations set reminder_sent_at = now(), updated_at = now()
                                where id = ${id} and reminder_sent_at is null returning id`;
    if (!claimed) continue;
    const inv = (await loadInvitation(id))!;
    await queueEmail({
      batchId: inv.batch_id, invitationId: inv.id, kind: "REMINDER", to: inv.email,
      subject: "Re: " + baseSubject(inv.invite_id, inv.campaign),
      body: reminderEmail({ ...inv, offer: inv.current_offer }, config.currency),
    });
    await logEvent(`${inv.invite_id}: no reply, reminder sent.`, { batchId: inv.batch_id, invitationId: inv.id });
  }
  const silent = await sql`
    update invitations i set status = 'NO_RESPONSE', updated_at = now()
    from batches b where b.id = i.batch_id and b.status = 'ACTIVE' and i.status = 'INVITED' and not i.replied
      and i.reminder_sent_at < now() - make_interval(secs => ${Math.round(config.noResponseAfterMin * 60)})
      -- only once the reminder has actually gone out
      and exists (select 1 from emails e where e.invitation_id = i.id and e.kind = 'REMINDER' and e.status = 'SENT')
    returning i.id, i.batch_id, i.invite_id`;
  for (const r of silent) await logEvent(`${r.invite_id}: no reply after reminder. Marked NO_RESPONSE.`, { batchId: r.batch_id, invitationId: r.id });
}

/** Status shown in the final report. Unconfirmed conversations count as DECLINED. */
export function reportStatus(status: string, replied: boolean) {
  if (["CONFIRMED", "DECLINED", "NO_RESPONSE", "ESCALATED"].includes(status)) return status;
  return replied ? "DECLINED" : "NO_RESPONSE";
}

export function reportLines(rows: { invite_id: string; status: string; replied: boolean; agreed_fee: number | null }[]) {
  return rows
    .slice()
    .sort((a, b) => a.invite_id.localeCompare(b.invite_id, undefined, { numeric: true }))
    .map((r) => {
      const s = reportStatus(r.status, r.replied);
      const fee = s === "CONFIRMED" && r.agreed_fee != null ? String(Math.round(Number(r.agreed_fee))) : "-";
      return `${r.invite_id} | ${s} | ${fee}`;
    });
}

/** Why an invitation ended without a confirmation, in plain words for the report. */
export function reportReason(r: {
  status: string; replied: boolean; do_not_contact: boolean; final_offer_made: boolean; clarification_asked: boolean;
  current_offer: number; reminder_sent_at: unknown;
}, currency: string) {
  const offer = `${currency} ${Number(r.current_offer).toLocaleString("en-IN")}`;
  if (r.status === "ESCALATED") return "Asked for terms outside the brief; your decision is still pending.";
  if (r.do_not_contact) return "Asked not to be contacted again.";
  // PENDING at report time means the invitation email itself could not be sent.
  if (r.status === "PENDING") return "The invitation email could not be delivered, so the creator was never contacted (see failed emails on the dashboard).";
  if (["NEGOTIATING", "INVITED", "PENDING"].includes(r.status)) {
    return r.replied ? `Conversation still open at report time; no confirmation received (last offer ${offer}).`
      : r.reminder_sent_at ? "No reply to the invitation or the reminder." : "No reply to the invitation.";
  }
  if (r.status === "NO_RESPONSE") return r.reminder_sent_at ? "No reply to the invitation or the reminder." : "No reply to the invitation.";
  if (r.final_offer_made) return `Could not agree on a fee; our final offer was ${offer}.`;
  if (r.clarification_asked) return "Reply remained unclear after one clarification.";
  return "Declined the invitation.";
}

/**
 * At the end of the run window (REPORT_AFTER_MINUTES, under 2 hours) every manager in the file gets the
 * report for their own invitations, and any extra recipients typed on the upload page get the full report.
 */
export async function runReports() {
  const due = await sql`select id from batches where status = 'ACTIVE' and reported_at is null and report_due_at <= now()`;
  for (const { id } of due) {
    const [batch] = await sql`update batches set status = 'REPORTED', reported_at = now()
                              where id = ${id} and reported_at is null returning *`;
    if (!batch) continue; // another run got it
    const rows = await sql`
      select i.id, i.invite_id, i.status, i.replied, i.agreed_fee, i.manager_email, i.campaign, i.deliverables, i.post_deadline,
             i.current_offer, i.do_not_contact, i.final_offer_made, i.clarification_asked, i.reminder_sent_at, c.name, c.email
      from invitations i join creators c on c.batch_id = i.batch_id and c.creator_id = i.creator_id
      where i.batch_id = ${id}`;
    // Persist the final statuses so the dashboard matches the report.
    const final: Record<string, any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    for (const r of rows) {
      const s = reportStatus(r.status, r.replied);
      if (s !== r.status) await sql`update invitations set status = ${s}, updated_at = now() where id = ${r.id}`;
      final.push({ ...r, status: s, reason: reportReason(r as never, config.currency) });
    }
    const when = (t: unknown) => new Date(t as string).toLocaleString("en-IN", { timeZone: config.timeZone, dateStyle: "medium", timeStyle: "short" });
    const make = (subset: typeof final, audience: "manager" | "all") => reportEmail({
      audience, filename: batch.filename, openedAt: when(batch.created_at), closedAt: when(batch.reported_at),
      rows: subset as never, lines: reportLines(subset as never), currency: config.currency, appUrl: config.appUrl,
    });
    const managers = [...new Set(final.map((r) => String(r.manager_email).toLowerCase()))];
    for (const m of managers) {
      const e = make(final.filter((r) => String(r.manager_email).toLowerCase() === m), "manager");
      await queueEmail({ batchId: id, kind: "REPORT", to: m, subject: e.subject, body: e.text, html: e.html });
    }
    const extras = String(batch.owner_email ?? "").split(/[\s,]+/).filter((e) => e && !managers.includes(e));
    if (extras.length) {
      const e = make(final, "all");
      await queueEmail({ batchId: id, kind: "REPORT", to: extras[0], cc: extras.slice(1), subject: `${e.subject} (all campaigns)`, body: e.text, html: e.html });
    }
    await logEvent(`Final reports sent to ${managers.length} manager(s): ${managers.join(", ")}${extras.length ? `; full report to ${extras.join(", ")}` : ""}.`, { batchId: id });
  }
}

/** Manager approves or rejects an escalation from the dashboard. */
export async function decideEscalation(escalationId: number, approve: boolean, note: string | null) {
  const [esc] = await sql`
    update escalations e set status = ${approve ? "APPROVED" : "REJECTED"}, manager_note = ${note}, decided_at = now()
    from invitations i join batches b on b.id = i.batch_id
    where e.id = ${escalationId} and e.status = 'PENDING' and i.id = e.invitation_id and b.status = 'ACTIVE'
    returning e.*`;
  if (!esc) return { ok: false as const, error: "This request was already decided or the campaign has been reported." };
  const inv = (await loadInvitation(esc.invitation_id))!;
  await sql`update invitations set status = 'NEGOTIATING', updated_at = now() where id = ${inv.id} and status = 'ESCALATED'`;
  if (!inv.do_not_contact) {
    await queueEmail({
      batchId: inv.batch_id, invitationId: inv.id, kind: "NEGOTIATION", to: inv.email,
      subject: "Re: " + baseSubject(inv.invite_id, inv.campaign),
      body: decisionEmail(approve, inv, inv.current_offer, config.currency, esc.reason.replace(/^Creator requested /, ""), note),
    });
  }
  // Replies that arrived while the manager was deciding are now processed like any other reply.
  const held = await sql`update emails set status = 'RECEIVED', next_attempt_at = now(), ai_summary = null
                         where invitation_id = ${inv.id} and direction = 'IN' and status = 'WAITING' returning id`;
  await logEvent(`${inv.invite_id}: manager ${approve ? "APPROVED" : "REJECTED"} "${esc.reason}". Negotiation continues.${held.length ? ` ${held.length} reply(ies) received meanwhile will be answered now.` : ""}`, { batchId: inv.batch_id, invitationId: inv.id });
  return { ok: true as const };
}

/** Runs every background step once. A lease row stops overlapping runs. */
export async function runTick() {
  const [lease] = await sql`
    insert into settings (key, value, updated_at) values ('tick_lock', 'locked', now())
    on conflict (key) do update set value = 'locked', updated_at = now()
    where settings.value <> 'locked' or settings.updated_at < now() - interval '2 minutes'
    returning key`;
  if (!lease) return { skipped: "another run is in progress" };
  await sql`insert into settings (key, value, updated_at) values ('tick_count', '1', now())
            on conflict (key) do update set value = (coalesce(nullif(settings.value, ''), '0')::bigint + 1)::text, updated_at = now()`;
  try {
    const sent1 = await processOutbox(20_000);
    let gmail: unknown = null;
    try {
      gmail = await pollGmail();
    } catch (err) {
      gmail = { error: (err as Error).message };
      await logEvent(`Gmail polling failed: ${(err as Error).message}`, { level: "error" });
    }
    const replies = await processInbound(20_000);
    await runReminders();
    await runReports();
    const sent2 = await processOutbox(15_000);
    return { sent: sent1 + sent2, replies, gmail };
  } finally {
    await sql`update settings set value = 'free', updated_at = now() where key = 'tick_lock'`;
  }
}
