// Outbox pattern: every outgoing email is stored first, then sent with retries.
// The email row id is used as the Resend idempotency key, so a retry never sends twice.
import "server-only";
import { Resend } from "resend";
import { config } from "./config";
import { sql, logEvent } from "./db";
import { sendViaGmail } from "./gmail";

export type QueueInput = {
  batchId?: string | null;
  invitationId?: number | null;
  kind: string;
  to: string;
  cc?: string[];
  subject: string;
  body: string;
  html?: string | null;
  inReplyTo?: string | null;
};

export async function queueEmail(e: QueueInput) {
  const [row] = await sql`
    insert into emails (batch_id, invitation_id, direction, kind, to_email, cc, subject, body, html, in_reply_to, status)
    values (${e.batchId ?? null}, ${e.invitationId ?? null}, 'OUT', ${e.kind}, ${e.to},
            ${e.cc?.length ? e.cc.join(",") : null}, ${e.subject}, ${e.body}, ${e.html ?? null}, ${e.inReplyTo ?? null}, 'QUEUED')
    returning id`;
  return row.id as string;
}

type SendResult =
  | { ok: true; id: string; threadId?: string | null; messageId?: string | null }
  | { ok: false; error: string; permanent: boolean };

let resend: Resend | null = null;

// Emails to the creator continue the invitation's conversation; manager/owner emails start their own.
const CREATOR_KINDS = ["INVITE", "REMINDER", "NEGOTIATION"];

async function deliver(row: Record<string, unknown>): Promise<SendResult> {
  if (config.emailMode === "log") {
    console.log(`[email:log] to=${row.to_email} subject=${row.subject}`);
    return { ok: true, id: `log-${row.id}`, threadId: row.invitation_id ? `log-thread-${row.invitation_id}` : null };
  }
  if (config.emailMode === "gmail") {
    let threadId: string | null = null;
    const references: string[] = [];
    if (row.invitation_id && CREATOR_KINDS.includes(String(row.kind)) && row.kind !== "INVITE") {
      const [inv] = await sql`select gmail_thread_id, invite_message_id from invitations where id = ${row.invitation_id as number}`;
      threadId = inv?.gmail_thread_id ?? null;
      if (inv?.invite_message_id) references.push(inv.invite_message_id);
    }
    if (row.in_reply_to) references.push(String(row.in_reply_to));
    return sendViaGmail({
      to: String(row.to_email), cc: row.cc ? String(row.cc).split(",") : undefined,
      subject: String(row.subject), body: String(row.body), html: (row.html as string) ?? null,
      threadId, inReplyTo: (row.in_reply_to as string) ?? references.at(-1) ?? null, references,
    });
  }
  if (!config.resendApiKey) return { ok: false, error: "RESEND_API_KEY is not set", permanent: false };
  resend ??= new Resend(config.resendApiKey);
  try {
    const headers: Record<string, string> = {};
    if (row.in_reply_to) {
      headers["In-Reply-To"] = String(row.in_reply_to);
      headers["References"] = String(row.in_reply_to);
    }
    const { data, error } = await resend.emails.send(
      {
        from: config.emailFrom,
        to: [String(row.to_email)],
        cc: row.cc ? String(row.cc).split(",") : undefined,
        replyTo: config.replyTo || undefined,
        subject: String(row.subject),
        text: String(row.body),
        ...(row.html ? { html: String(row.html) } : {}),
        headers,
      },
      { idempotencyKey: `email-${row.id}` },
    );
    if (error) {
      const status = (error as { statusCode?: number }).statusCode ?? 0;
      // 4xx (except 429 rate limit) will not succeed on retry.
      const permanent = status >= 400 && status < 500 && status !== 429;
      return { ok: false, error: `${error.name}: ${error.message}`, permanent };
    }
    return { ok: true, id: data?.id ?? "" };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err), permanent: false };
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Sends queued emails until the queue is empty or the time budget runs out. */
export async function processOutbox(budgetMs = 40_000) {
  const start = Date.now();
  // Recover rows stuck in SENDING (e.g. a crashed function). Safe because of the idempotency key.
  await sql`update emails set status = 'QUEUED' where direction = 'OUT' and status = 'SENDING'
            and next_attempt_at < now() - interval '5 minutes'`;
  let sent = 0;
  while (Date.now() - start < budgetMs) {
    const [row] = await sql`
      update emails set status = 'SENDING', attempts = attempts + 1, next_attempt_at = now()
      where id = (select id from emails where direction = 'OUT' and status = 'QUEUED' and next_attempt_at <= now()
                  order by created_at limit 1 for update skip locked)
      returning *`;
    if (!row) break;
    const res = await deliver(row);
    if (res.ok) {
      await sql`update emails set status = 'SENT', provider_id = ${res.id}, last_error = null where id = ${row.id}`;
      if (row.kind === "INVITE" && row.invitation_id) {
        await sql`update invitations set status = 'INVITED', invited_at = now(), updated_at = now(),
                  gmail_thread_id = ${res.threadId ?? null}, invite_message_id = ${res.messageId ?? null}
                  where id = ${row.invitation_id} and status = 'PENDING'`;
      }
      sent++;
    } else {
      const attempts = Number(row.attempts);
      if (res.permanent || attempts >= config.maxSendAttempts) {
        await sql`update emails set status = 'FAILED', last_error = ${res.error} where id = ${row.id}`;
        await logEvent(`Email to ${row.to_email} failed after ${attempts} attempt(s): ${res.error}`, {
          batchId: row.batch_id, invitationId: row.invitation_id, level: "error",
        });
      } else {
        const backoffSec = 30 * 2 ** (attempts - 1); // 30s, 60s, 120s, 240s
        await sql`update emails set status = 'QUEUED', last_error = ${res.error},
                  next_attempt_at = now() + make_interval(secs => ${backoffSec}) where id = ${row.id}`;
      }
    }
    if (config.emailMode === "resend") await sleep(config.sendDelayMs);
  }
  return sent;
}

/** Puts FAILED emails back in the queue (manager clicked "Retry"). */
export async function retryFailed(batchId?: string) {
  const rows = batchId
    ? await sql`update emails set status = 'QUEUED', attempts = 0, next_attempt_at = now()
                where direction = 'OUT' and status = 'FAILED' and batch_id = ${batchId} returning id`
    : await sql`update emails set status = 'QUEUED', attempts = 0, next_attempt_at = now()
                where direction = 'OUT' and status = 'FAILED' returning id`;
  return rows.length;
}
