import "server-only";
import { config } from "./config";
import { sql } from "./db";
import { gmailStatus } from "./gmail";

export async function getDashboard(batchId: string | null) {
  const batches = await sql`select id, filename, status, created_at, report_due_at, reported_at, owner_email,
                                   case when status = 'INVALID' then errors end as errors
                            from batches order by created_at desc limit 20`;
  const selected =
    (batchId && batches.find((b) => b.id === batchId)) || batches.find((b) => b.status !== "INVALID") || null;
  // Show the newest failed upload if it came after the selected batch (manager must fix it).
  const invalid = batches.find((b) => b.status === "INVALID" && (!selected || b.created_at > selected.created_at)) ?? null;
  const id = selected?.id ?? null;
  const invalidId = invalid?.id ?? null;

  // Everything below is independent, so it runs in parallel (one database round trip of latency, not twenty).
  const [
    statsRows, invitations, emails, escalations, failed, events, totalsRows, running, accepted, managerRows,
    progressRows, managerAll, managerRun, inbox, gmail,
  ] = await Promise.all([
    id ? sql`
      select
        (select count(*)::int from invitations where batch_id = ${id}) as total,
        (select count(*)::int from emails where batch_id = ${id} and direction = 'OUT' and status = 'SENT') as emails_sent,
        (select count(*)::int from invitations where batch_id = ${id} and status = 'CONFIRMED') as confirmed,
        (select count(*)::int from invitations where batch_id = ${id} and status = 'DECLINED') as declined,
        (select count(*)::int from invitations where batch_id = ${id} and status = 'NO_RESPONSE') as no_response,
        (select count(*)::int from escalations e join invitations i on i.id = e.invitation_id
           where i.batch_id = ${id} and e.status = 'PENDING') as pending_decisions`
      : Promise.resolve([{ total: 0, emails_sent: 0, confirmed: 0, declined: 0, no_response: 0, pending_decisions: 0 }]),
    id ? sql`select i.id, i.invite_id, i.status, i.replied, i.reminder_sent_at, i.manager_email, i.updated_at, i.current_offer, i.agreed_fee, i.campaign, i.post_deadline, i.do_not_contact,
                    c.name, c.email, c.standard_fee, c.max_fee
             from invitations i join creators c on c.batch_id = i.batch_id and c.creator_id = i.creator_id
             where i.batch_id = ${id} order by i.invite_id`
       : Promise.resolve([]),
    sql`select e.id, e.direction, e.kind, e.to_email, e.from_email, e.subject, e.status, e.last_error, e.ai_summary, e.created_at, e.body,
               i.invite_id
        from emails e left join invitations i on i.id = e.invitation_id
        where e.batch_id = ${id} or (${invalidId}::uuid is not null and e.batch_id = ${invalidId})
        order by e.created_at desc limit 40`,
    // The manager's to-do list covers every running batch, not only the one being viewed.
    sql`select e.id, e.reason, e.creator_message, e.status, e.created_at, i.invite_id, i.current_offer, i.campaign,
               i.manager_email, c.name, c.email, b.filename
        from escalations e join invitations i on i.id = e.invitation_id
        join batches b on b.id = i.batch_id
        join creators c on c.batch_id = i.batch_id and c.creator_id = i.creator_id
        where e.status = 'PENDING' and b.status = 'ACTIVE' order by e.created_at`,
    sql`select count(*)::int as n from emails where direction = 'OUT' and status = 'FAILED'
        and (batch_id = ${id} or batch_id = ${invalidId})`,
    id ? sql`select level, message, created_at from events
             where batch_id = ${id} or batch_id is null or batch_id = ${invalidId}
             order by created_at desc limit 25`
       : sql`select level, message, created_at from events order by created_at desc limit 25`,
    // Whole-app overview (all runs).
    sql`select
      (select count(*)::int from batches where status <> 'INVALID') as runs,
      (select count(*)::int from batches where status = 'INVALID') as rejected_files,
      (select count(*)::int from batches where status = 'ACTIVE') as running,
      (select count(*)::int from emails where direction = 'OUT' and status = 'SENT') as emails_sent,
      (select count(*)::int from emails where direction = 'IN') as replies_read,
      (select count(*)::int from invitations where status = 'CONFIRMED') as deals,
      (select coalesce(sum(agreed_fee), 0)::float from invitations where status = 'CONFIRMED') as deal_value,
      (select coalesce(nullif(value, ''), '0')::int from settings where key = 'tick_count') as checks,
      (select value from settings where key = 'gmail_last_poll') as last_check`,
    sql`select b.id, b.filename, b.created_at, b.report_due_at,
               array_agg(distinct i.campaign) as campaigns,
               count(i.*)::int as total,
               count(*) filter (where i.status in ('CONFIRMED','DECLINED','NO_RESPONSE'))::int as done,
               count(*) filter (where i.status = 'CONFIRMED')::int as confirmed
        from batches b join invitations i on i.batch_id = b.id
        where b.status = 'ACTIVE' group by b.id order by b.created_at desc`,
    sql`select i.invite_id, i.agreed_fee, i.campaign, i.updated_at, c.name, b.filename
        from invitations i join creators c on c.batch_id = i.batch_id and c.creator_id = i.creator_id
        join batches b on b.id = i.batch_id
        where i.status = 'CONFIRMED' order by i.updated_at desc limit 8`,
    id ? sql`select distinct manager_email from invitations where batch_id = ${id} order by 1` : Promise.resolve([]),
    id ? sql`select
           count(*) filter (where status <> 'PENDING')::int as invited,
           count(*) filter (where replied)::int as replied,
           count(*) filter (where status in ('NEGOTIATING','ESCALATED'))::int as negotiating,
           count(*) filter (where reminder_sent_at is not null)::int as reminded,
           coalesce(sum(agreed_fee) filter (where status = 'CONFIRMED'), 0)::float as committed
         from invitations where batch_id = ${id}`
       : Promise.resolve([null]),
    managerStats(null),
    id ? managerStats(id) : Promise.resolve(null),
    // Emails the app sent to managers: what they would find in their inbox.
    sql`select e.id, e.kind, e.to_email, e.cc, e.subject, e.body, e.status, e.created_at, i.invite_id, b.filename,
               exists (select 1 from escalations x where x.invitation_id = e.invitation_id and x.status = 'PENDING' and b.status = 'ACTIVE') as needs_action
        from emails e join batches b on b.id = e.batch_id left join invitations i on i.id = e.invitation_id
        where e.direction = 'OUT' and e.kind in ('ESCALATION','VALIDATION','REPORT')
        order by e.created_at desc limit 15`,
    gmailStatus(),
  ]);
  const totals = totalsRows[0];
  const nextReport = running.length ? running.reduce((a, b) => (a.report_due_at < b.report_due_at ? a : b)) : null;

  return {
    manager: { all: managerAll, run: managerRun },
    inbox,
    nextReport: nextReport ? { report_due_at: nextReport.report_due_at, filename: nextReport.filename } : null,
    totals: { ...totals, checks: totals.checks ?? 0 },
    running,
    accepted,
    managers: managerRows.map((r) => (r as { manager_email: string }).manager_email),
    progress: progressRows[0],
    serverTime: new Date().toISOString(),
    batches: batches.map((b) => ({ id: b.id, filename: b.filename, status: b.status, created_at: b.created_at })),
    selected: selected ? { ...selected, errors: undefined } : null,
    invalid: invalid ?? null,
    stats: statsRows[0],
    invitations,
    emails,
    escalations,
    failedEmails: failed[0].n as number,
    events,
    gmail,
    currency: config.currency,
    testInbound: config.allowTestInbound,
  };
}

/** The four numbers a brand manager looks at first, for all runs (batchId null) or one run. */
async function managerStats(batchId: string | null) {
  const [r] = await sql`
    select
      count(*) filter (where i.invited_at is not null)::int as outreach,
      count(*) filter (where i.status = 'CONFIRMED')::int as confirmed,
      coalesce(sum(i.agreed_fee) filter (where i.status = 'CONFIRMED'), 0)::float as confirmed_value,
      count(*) filter (where i.status in ('PENDING','INVITED','NEGOTIATING','ESCALATED') and b.status = 'ACTIVE')::int as in_progress,
      count(*) filter (where i.status in ('NEGOTIATING','ESCALATED') and b.status = 'ACTIVE')::int as negotiating,
      count(*) filter (where i.status = 'DECLINED')::int as declined,
      count(*) filter (where i.status = 'NO_RESPONSE')::int as no_response,
      (select count(*)::int from emails e join batches b2 on b2.id = e.batch_id
        where e.direction = 'OUT' and e.status = 'SENT' and e.kind in ('REMINDER','NEGOTIATION')
          and b2.status <> 'INVALID' and (${batchId}::uuid is null or e.batch_id = ${batchId}::uuid)) as followups,
      (select count(*)::int from emails e where e.direction = 'IN' and e.invitation_id is not null
          and (${batchId}::uuid is null or e.batch_id = ${batchId}::uuid)) as replies
    from invitations i join batches b on b.id = i.batch_id
    where ${batchId}::uuid is null or i.batch_id = ${batchId}::uuid`;
  return r;
}
