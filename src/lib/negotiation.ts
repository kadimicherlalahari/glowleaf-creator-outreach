// All business rules live here. Gemini only supplies an interpretation (Analysis) and wording;
// decide() is deterministic and is the only place fees and statuses change.
import "server-only";
import { createHash } from "node:crypto";
import { config } from "./config";
import { sql, logEvent, loadInvitation, type Invitation } from "./db";
import { analyzeReply, draftReply, ruleBasedAnalysis, isRateLimit, requestedRight, OPT_OUT_RE, RIGHTS_RE, type Analysis } from "./ai";

class RateLimited extends Error {}
import { actionTemplate, baseSubject, escalationEmail, type Action, type Brief } from "./templates";
import { mailboxKey } from "./validate";

export type NegotiationState = {
  status: string; current_offer: number; standard_fee: number; max_fee: number;
  final_offer_made: boolean; clarification_asked: boolean; deliverables: string; rightsApproved: boolean;
  rightsRejected?: boolean;         // the manager already turned down a rights request for this invitation
};

export type Decision = {
  action: Action | null;            // reply to send to the creator (null = no email)
  status: string;
  offer: number;                    // new current_offer (never above max_fee)
  agreedFee: number | null;
  finalOfferMade: boolean;
  clarificationAsked: boolean;
  doNotContact: boolean;
  escalate: string | null;          // reason, when a manager decision is needed
  note: string;
};

const roundUp100 = (x: number) => Math.ceil(x / 100) * 100;

export function decide(s: NegotiationState, a: Analysis, message: string): Decision {
  const max = s.max_fee;
  const cur = Math.min(s.current_offer, max);
  const base: Decision = {
    action: null, status: "NEGOTIATING", offer: cur, agreedFee: null, finalOfferMade: s.final_offer_made,
    clarificationAsked: s.clarification_asked, doNotContact: false, escalate: null, note: "",
  };

  // 1. Opt-out always wins, checked with a fixed pattern as well as the AI intent.
  if (a.intent === "OPT_OUT" || OPT_OUT_RE.test(message)) {
    return { ...base, status: "DECLINED", doNotContact: true, note: "Creator asked not to be contacted. All contact stopped." };
  }

  // 2. Exclusivity / usage rights not in the brief -> manager. Mentions that turn the right down
  //    ("without exclusivity", "I don't need exclusivity") are not requests.
  const rightsWord = requestedRight(message);
  const regexRights = !!rightsWord && !s.deliverables.toLowerCase().includes(rightsWord.toLowerCase().slice(0, 6));
  if (!s.rightsApproved && (a.intent === "RIGHTS_REQUEST" || a.rights_requested || regexRights)) {
    if (s.rightsRejected) {
      // The manager already said no: don't ask them again, restate the offer under the original brief.
      return { ...base, action: "RIGHTS_DECLINED", note: "Creator asked again for terms the manager already rejected; restated the offer under the original brief." };
    }
    const detail = a.rights_detail || rightsWord || "rights not covered by the brief";
    return { ...base, status: "ESCALATED", action: "HOLD_ESCALATION", escalate: `Creator requested ${detail}`, note: `Escalated: ${detail}` };
  }

  const counter = (ask: number | null): Decision => {
    if (ask != null && ask <= max) {
      // Within budget: agree to their number, but only CONFIRM once they explicitly accept it.
      return { ...base, action: "PROPOSE_FEE", offer: ask, note: `Creator asked ${ask}; within budget, proposed ${ask} for confirmation.` };
    }
    if (s.final_offer_made) {
      return { ...base, status: "DECLINED", action: "CLOSE", note: `Creator still above budget after final offer of ${cur}. Closed.` };
    }
    const step = Math.max(roundUp100((max - s.standard_fee) / 2), 100);
    const next = Math.min(max, cur + step);
    if (next >= max) {
      return { ...base, action: "FINAL_OFFER", offer: max, finalOfferMade: true, note: `Creator asked ${ask ?? "for more"}; final offer ${max}.` };
    }
    return { ...base, action: "COUNTER_OFFER", offer: next, note: `Creator asked ${ask ?? "for more"}; countered at ${next}.` };
  };

  switch (a.intent) {
    case "ACCEPT": {
      if (a.fee == null) break; // acceptance without a specific fee is treated as unclear
      if (a.fee === cur) {
        return { ...base, status: "CONFIRMED", action: "CONFIRM", offer: cur, agreedFee: cur, note: `Creator accepted ${cur}. Confirmed.` };
      }
      // "Accepting" a fee we never offered is a counter-offer: propose it (if within budget) and wait for an explicit yes.
      return counter(a.fee);
    }
    case "COUNTER":
      return counter(a.fee);
    case "DECLINE":
      return { ...base, status: "DECLINED", action: "CLOSE", note: "Creator declined." };
    case "QUESTION":
      return { ...base, action: "ANSWER_QUESTION", note: "Creator asked a question; answered from the brief." };
  }

  // UNCLEAR (or acceptance without a fee): ask once, then decline.
  if (!s.clarification_asked) {
    return { ...base, action: "CLARIFY", clarificationAsked: true, note: "Unclear reply; asked for clarification." };
  }
  return { ...base, status: "DECLINED", action: "CLOSE", note: "Still unclear after one clarification. Marked DECLINED." };
}

/** Rejects AI drafts that mention any unapproved amount or terms; the template is used instead. */
export function draftIsSafe(draft: string, action: Action, fee: number, brief: Brief) {
  if (draft.length > 2000) return false;
  const briefNums = new Set((`${brief.deliverables} ${brief.post_deadline} ${brief.campaign}`.match(/\d+/g) ?? []).map(Number));
  const nums = (draft.replace(/(\d),(?=\d)/g, "$1").match(/\d+(?:\.\d+)?\s*k?\b/gi) ?? []).map((n) =>
    /k$/i.test(n.trim()) ? parseFloat(n) * 1000 : parseFloat(n));
  const feeAllowed = !["CLOSE", "HOLD_ESCALATION"].includes(action);
  for (const n of nums) {
    if (n < 100 || briefNums.has(n)) continue;
    if (feeAllowed && n === fee) continue;
    return false;
  }
  if (action !== "HOLD_ESCALATION" && RIGHTS_RE.test(draft)) return false;
  if (action !== "CONFIRM" && /\b(is confirmed|we have a deal|locked in|deal is (done|confirmed))\b/i.test(draft)) return false;
  return true;
}

// ---------------- Inbound replies ----------------

export const bodyHash = (body: string) => createHash("sha256").update(body.toLowerCase().replace(/\s+/g, " ").trim()).digest("hex");

/** Removes quoted history and signatures so only the creator's new text is analysed. */
export function stripQuoted(text: string) {
  const cut = text.search(/(\n\s*On [^\n]*(\n[^\n]*)?wrote:|\n-{2,}\s*Original Message|\n\s*From: .+\n\s*(Sent|Date): |\n>)/i);
  return (cut > 0 ? text.slice(0, cut) : text).trim();
}

type Ingest = { externalId: string; from: string; subject: string; body: string; messageId?: string | null; threadId?: string | null };

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Stores one inbound email, linked to its invitation. Safe to call repeatedly for the same message.
 * A reply is linked by, in order: the Gmail conversation it belongs to, the invite ID anywhere in the
 * subject (brackets optional), or the sender being a creator with exactly one invitation.
 */
export async function ingestInbound(m: Ingest): Promise<"stored" | "duplicate" | "unmatched" | "ignored"> {
  const from = m.from.trim().toLowerCase();
  const fromKey = mailboxKey(from); // Gmail "+alias" replies come from the base address
  const threadId = m.threadId ?? null;
  const active = await sql`
    select i.id, i.batch_id, i.invite_id, i.gmail_thread_id, c.email from invitations i
    join batches b on b.id = i.batch_id
    join creators c on c.batch_id = i.batch_id and c.creator_id = i.creator_id
    where b.status = 'ACTIVE'`;
  // A reply in the email thread of a campaign that has already been reported belongs to that old campaign,
  // even if the same creator and invite ID are in a newer upload: keep it out of the new negotiation.
  if (threadId && !active.some((c) => c.gmail_thread_id === threadId)) {
    const [old] = await sql`select i.id, i.batch_id, i.invite_id from invitations i join batches b on b.id = i.batch_id
                            where i.gmail_thread_id = ${threadId} and b.status <> 'ACTIVE' order by b.created_at desc limit 1`;
    if (old) {
      const [row] = await sql`
        insert into emails (batch_id, invitation_id, direction, kind, to_email, from_email, subject, body, status, gmail_message_id, provider_id)
        values (${old.batch_id}, ${old.id}, 'IN', 'REPLY', 'inbox', ${from}, ${m.subject}, ${stripQuoted(m.body)}, 'IGNORED', ${m.externalId}, ${m.messageId ?? null})
        on conflict (gmail_message_id) do nothing returning id`;
      if (row) await logEvent(`Reply from ${from} about ${old.invite_id} not processed: that campaign has already been reported.`, { batchId: old.batch_id, invitationId: old.id, level: "warn" });
      return row ? "ignored" : "duplicate";
    }
  }
  const candidates = active.filter((c) => mailboxKey(c.email) === fromKey || (threadId && c.gmail_thread_id === threadId));
  if (!candidates.length) return "unmatched";

  const one = <T,>(xs: T[]) => (xs.length === 1 ? xs[0] : null);
  const byThread = candidates.filter((c) => threadId && c.gmail_thread_id === threadId);
  const bySubject = candidates.filter((c) =>
    new RegExp(`(^|[^A-Za-z0-9_-])${escapeRe(c.invite_id)}($|[^A-Za-z0-9_-])`, "i").test(m.subject));
  const bySender = candidates.filter((c) => mailboxKey(c.email) === fromKey);
  const inv = one(byThread) ?? one(bySubject) ?? one(bySender);
  const body = stripQuoted(m.body);

  // Not linkable, or linked by conversation but sent by someone other than the creator: keep it out of the negotiation.
  if (!inv || mailboxKey(inv.email) !== fromKey) {
    const ref = inv ?? candidates[0];
    const reason = inv ? `not the invited creator's address` : `${from} has several invitations and the reply doesn't say which`;
    const [row] = await sql`
      insert into emails (batch_id, invitation_id, direction, kind, to_email, from_email, subject, body, status, gmail_message_id, provider_id)
      values (${ref.batch_id}, ${ref.id}, 'IN', 'REPLY', 'inbox', ${from}, ${m.subject}, ${body}, 'IGNORED', ${m.externalId}, ${m.messageId ?? null})
      on conflict (gmail_message_id) do nothing returning id`;
    if (row) await logEvent(`Reply from ${from} not processed: ${reason}.`, { batchId: ref.batch_id, invitationId: ref.id, level: "warn" });
    return row ? "ignored" : "duplicate";
  }
  const hash = bodyHash(body);
  // A duplicate is the same text again before the app has answered (a re-sent or re-delivered email).
  // Repeating yourself after the app replied ("still 40000") is a new message.
  const [dupe] = await sql`select 1 from emails e where e.invitation_id = ${inv.id} and e.direction = 'IN'
                           and e.body_hash = ${hash} and e.status in ('RECEIVED','PROCESSING','PROCESSED','WAITING')
                           and e.created_at > coalesce((select max(o.created_at) from emails o where o.invitation_id = ${inv.id}
                             and o.direction = 'OUT' and o.kind in ('INVITE','REMINDER','NEGOTIATION')), '-infinity'::timestamptz)`;
  const [row] = await sql`
    insert into emails (batch_id, invitation_id, direction, kind, to_email, from_email, subject, body, status, gmail_message_id, provider_id, body_hash)
    values (${inv.batch_id}, ${inv.id}, 'IN', 'REPLY', 'inbox', ${from}, ${m.subject}, ${body},
            ${dupe ? "DUPLICATE" : "RECEIVED"}, ${m.externalId}, ${m.messageId ?? null}, ${hash})
    on conflict (gmail_message_id) do nothing returning id`;
  if (!row) return "duplicate";
  if (dupe) {
    await logEvent(`Duplicate reply from ${from} for ${inv.invite_id} ignored.`, { batchId: inv.batch_id, invitationId: inv.id });
    return "duplicate";
  }
  await sql`update invitations set last_inbound_at = now(), replied = true, updated_at = now() where id = ${inv.id}`;
  return "stored";
}

const briefOf = (i: Invitation): Brief => ({ name: i.name, campaign: i.campaign, deliverables: i.deliverables, post_deadline: i.post_deadline });

async function threadText(invitationId: number, excludeId: string) {
  const rows = await sql`select direction, body from emails where invitation_id = ${invitationId} and id <> ${excludeId}
                         and status in ('SENT','PROCESSED') order by created_at desc limit 6`;
  return rows.reverse().map((r) => `${r.direction === "OUT" ? "Glowleaf" : "Creator"}: ${String(r.body).slice(0, 800)}`).join("\n\n");
}

/** Processes received replies one at a time (claimed atomically, so concurrent runs never double-process). */
export async function processInbound(budgetMs = 30_000) {
  const start = Date.now();
  let processed = 0;
  while (Date.now() - start < budgetMs) {
    const [email] = await sql`
      update emails set status = 'PROCESSING', attempts = attempts + 1
      where id = (select id from emails where direction = 'IN' and status = 'RECEIVED' and next_attempt_at <= now()
                  order by created_at limit 1 for update skip locked)
      returning *`;
    if (!email) break;
    try {
      await handleReply(email);
    } catch (err) {
      if (err instanceof RateLimited) {
        // Put it back untouched and stop for this run; the next run (about a minute later) tries again.
        await sql`update emails set status = 'RECEIVED', attempts = attempts - 1, next_attempt_at = now() + interval '30 seconds' where id = ${email.id}`;
        await sql`update emails set next_attempt_at = greatest(next_attempt_at, now() + interval '30 seconds')
                  where direction = 'IN' and status = 'RECEIVED'`;
        const [warned] = await sql`select 1 from events where message like 'AI models busy%' and created_at > now() - interval '10 minutes'`;
        if (!warned) await logEvent(`AI models busy or over quota (Gemini and backups): replies wait up to ${config.aiWaitMinutes} minutes before the simpler rule-based reader is used. ${String(err.message).slice(0, 300)}`, { level: "warn" });
        break;
      }
      const msg = err instanceof Error ? err.message : String(err);
      const giveUp = Number(email.attempts) >= 5;
      await sql`update emails set status = ${giveUp ? "IGNORED" : "RECEIVED"}, last_error = ${msg},
                next_attempt_at = now() + interval '1 minute' where id = ${email.id}`;
      if (giveUp) await logEvent(`Reply could not be processed after 5 attempts and needs manual review: ${msg}`, { batchId: email.batch_id, invitationId: email.invitation_id, level: "error" });
      await logEvent(`Error processing reply: ${msg}`, { batchId: email.batch_id, invitationId: email.invitation_id, level: "error" });
    }
    processed++;
  }
  return processed;
}

async function handleReply(email: Record<string, unknown>) {
  const done = (summary: string) => sql`update emails set status = 'PROCESSED', processed_at = now(), ai_summary = ${summary} where id = ${email.id as string}`;
  const inv = await loadInvitation(email.invitation_id as number);
  if (!inv) return done("Invitation not found");
  const message = String(email.body);
  const [batch] = await sql`select status from batches where id = ${inv.batch_id}`;

  if (batch.status !== "ACTIVE") return done("Campaign already reported; no action.");
  if (OPT_OUT_RE.test(message) && !inv.do_not_contact) {
    await sql`update invitations set do_not_contact = true,
              status = case when status = 'CONFIRMED' then status else 'DECLINED' end, updated_at = now() where id = ${inv.id}`;
    await sql`update emails set status = 'CANCELLED' where invitation_id = ${inv.id} and direction = 'OUT' and status = 'QUEUED' and kind <> 'ESCALATION'`;
    await logEvent(`${inv.invite_id}: creator asked not to be contacted. All contact stopped.`, { batchId: inv.batch_id, invitationId: inv.id });
    return done("Opt-out request: contact stopped.");
  }
  if (["CONFIRMED", "DECLINED"].includes(inv.status) || inv.do_not_contact) return done(`Invitation already ${inv.status}; no action.`);
  if (inv.status === "ESCALATED") {
    // Keep it for later: once the manager decides, it is processed like any other reply (see decideEscalation).
    await sql`update emails set status = 'WAITING', ai_summary = 'Held until the manager decides on the escalation.' where id = ${email.id as string}`;
    return;
  }

  // Interpret the reply. If every AI model is busy or over quota we wait (up to aiWaitMinutes);
  // other AI errors are retried twice. After that the rule-based reader is used.
  let analysis: Analysis;
  try {
    analysis = await analyzeReply({ brief: briefOf(inv), currentOffer: inv.current_offer, thread: await threadText(inv.id, email.id as string), message });
  } catch (err) {
    // Busy / over quota everywhere: wait for a model rather than degrade to the rule-based reader.
    const ageMin = (Date.now() - new Date(email.created_at as string).getTime()) / 60000;
    if (isRateLimit(err) && ageMin < config.aiWaitMinutes) throw new RateLimited(String((err as Error).message ?? err));
    if (Number(email.attempts) < 3 && !isRateLimit(err)) throw err;
    analysis = ruleBasedAnalysis(message, inv.current_offer);
    await logEvent(`${inv.invite_id}: AI unavailable, used rule-based reading. ${String((err as Error)?.message ?? err).slice(0, 300)}`, { batchId: inv.batch_id, invitationId: inv.id, level: "warn" });
  }

  const decided = await sql`select status from escalations where invitation_id = ${inv.id} and status in ('APPROVED', 'REJECTED')`;
  const approved = decided.some((e) => e.status === "APPROVED");
  const rejected = decided.some((e) => e.status === "REJECTED");
  const d = decide({
    status: inv.status, current_offer: inv.current_offer, standard_fee: inv.standard_fee, max_fee: inv.max_fee,
    final_offer_made: inv.final_offer_made, clarification_asked: inv.clarification_asked,
    deliverables: inv.deliverables, rightsApproved: approved, rightsRejected: rejected,
  }, analysis, message);

  // Hard guarantees, independent of decide(): never above max, agreed fee only when confirmed.
  if (d.offer > inv.max_fee) throw new Error("Offer above max_fee blocked");
  if (d.status === "CONFIRMED" && (d.agreedFee == null || d.agreedFee > inv.max_fee)) throw new Error("Invalid confirmation blocked");

  // Word the reply (AI draft only if it passes the safety check).
  let body: string | null = null;
  let bodySource = "";
  if (d.action && !d.doNotContact) {
    const brief = briefOf(inv);
    const fee = d.agreedFee ?? d.offer;
    const draft = await draftReply({ action: d.action, brief, fee, creatorMessage: message });
    const safe = !!draft && draftIsSafe(draft, d.action, fee, brief);
    body = safe ? draft : actionTemplate(d.action, brief, fee, config.currency);
    // Recorded so the dashboard and the test evaluator can tell AI wording from the safe template.
    bodySource = `${d.action}: ${safe ? "AI draft" : draft ? "template (AI draft failed the safety check)" : config.aiDrafts ? "template (AI unavailable)" : "template"}`;
  }

  await sql.begin(async (tx) => {
    await tx`update invitations set status = ${d.status}, current_offer = ${d.offer}, agreed_fee = ${d.agreedFee},
             final_offer_made = ${d.finalOfferMade}, clarification_asked = ${d.clarificationAsked},
             do_not_contact = ${d.doNotContact || inv.do_not_contact}, updated_at = now() where id = ${inv.id}`;
    if (body) {
      await tx`insert into emails (batch_id, invitation_id, direction, kind, to_email, subject, body, in_reply_to, status, ai_summary)
               values (${inv.batch_id}, ${inv.id}, 'OUT', 'NEGOTIATION', ${inv.email},
                       ${"Re: " + baseSubject(inv.invite_id, inv.campaign)}, ${body}, ${(email.provider_id as string) ?? null}, 'QUEUED', ${bodySource})`;
    }
    if (d.escalate) {
      await tx`insert into escalations (invitation_id, reason, creator_message) values (${inv.id}, ${d.escalate}, ${message})`;
      await tx`insert into emails (batch_id, invitation_id, direction, kind, to_email, subject, body, status)
               values (${inv.batch_id}, ${inv.id}, 'OUT', 'ESCALATION', ${inv.manager_email},
                       ${`[${inv.invite_id}] Manager decision needed: ${inv.name}`},
                       ${escalationEmail({ inviteId: inv.invite_id, name: inv.name, email: inv.email, campaign: inv.campaign, reason: d.escalate, message, offer: d.offer, currency: config.currency, appUrl: config.appUrl })},
                       'QUEUED')`;
    }
    await tx`update emails set status = 'PROCESSED', processed_at = now(),
             ai_summary = ${`${analysis.intent}${analysis.fee ? ` ${analysis.fee}` : ""} (${analysis.source}${analysis.model ? `, ${analysis.model}` : ""}): ${analysis.summary}`} where id = ${email.id as string}`;
    await tx`insert into events (batch_id, invitation_id, level, message)
             values (${inv.batch_id}, ${inv.id}, ${d.escalate ? "warn" : "info"}, ${`${inv.invite_id}: ${d.note}`})`;
  });
}
