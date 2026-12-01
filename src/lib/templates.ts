// Fixed email templates. Used for system emails and as the safe fallback when an AI draft is rejected.
import type { ValidationError } from "./validate";

const SIGN = "\n\nWarm regards,\nGlowleaf Skincare Partnerships Team";
const fmt = (currency: string, n: number) => `${currency} ${Number(n).toLocaleString("en-IN")}`;

export type Brief = { name: string; campaign: string; deliverables: string; post_deadline: string };

export const baseSubject = (inviteId: string, campaign: string) => `[${inviteId}] Glowleaf Skincare collaboration: ${campaign}`;

export function inviteEmail(b: Brief & { standard_fee: number }, currency: string) {
  return `Hi ${b.name},

We love your content and would like to invite you to collaborate with Glowleaf Skincare.

Campaign: ${b.campaign}
Deliverables: ${b.deliverables}
Post deadline: ${b.post_deadline}
Fee: ${fmt(currency, b.standard_fee)}

If this works for you, simply reply to this email to accept, or let us know if you have any questions.${SIGN}`;
}

export function reminderEmail(b: Brief & { offer: number }, currency: string) {
  return `Hi ${b.name},

Just following up on our invitation for the "${b.campaign}" campaign (deliverables: ${b.deliverables}; post deadline: ${b.post_deadline}; fee: ${fmt(currency, b.offer)}).

We'd love to hear from you. Please reply to this email to let us know if you're interested.${SIGN}`;
}

export type Action =
  | "COUNTER_OFFER" | "FINAL_OFFER" | "PROPOSE_FEE" | "CONFIRM" | "CLARIFY"
  | "CLOSE" | "HOLD_ESCALATION" | "ANSWER_QUESTION" | "RIGHTS_DECLINED";

/** Deterministic reply for each negotiation action. */
export function actionTemplate(action: Action, b: Brief, fee: number, currency: string) {
  const f = fmt(currency, fee);
  switch (action) {
    case "COUNTER_OFFER":
      return `Hi ${b.name},\n\nThank you for getting back to us. We'd like to offer ${f} for the "${b.campaign}" campaign (${b.deliverables}, post deadline ${b.post_deadline}).\n\nPlease reply to confirm if you accept ${f}.${SIGN}`;
    case "FINAL_OFFER":
      return `Hi ${b.name},\n\nThank you for your patience. The best we can offer for the "${b.campaign}" campaign is ${f}, which is our final offer.\n\nPlease reply to confirm if you accept ${f}.${SIGN}`;
    case "PROPOSE_FEE":
      return `Hi ${b.name},\n\nThank you! We can agree to ${f} for the "${b.campaign}" campaign (${b.deliverables}, post deadline ${b.post_deadline}).\n\nPlease reply to confirm that you accept ${f} and we'll lock it in.${SIGN}`;
    case "CONFIRM":
      return `Hi ${b.name},\n\nWonderful, this is confirmed! Agreed fee: ${f} for the "${b.campaign}" campaign.\nDeliverables: ${b.deliverables}\nPost deadline: ${b.post_deadline}\n\nOur team will be in touch with next steps.${SIGN}`;
    case "CLARIFY":
      return `Hi ${b.name},\n\nThank you for your reply. Just to make sure we understand you correctly: would you like to go ahead with the "${b.campaign}" campaign at ${f}? Please reply with a clear yes, or the fee you would accept.${SIGN}`;
    case "CLOSE":
      return `Hi ${b.name},\n\nThank you for considering the "${b.campaign}" campaign. We understand this one isn't a fit right now and we'll close the invitation. We hope to work together in the future.${SIGN}`;
    case "HOLD_ESCALATION":
      return `Hi ${b.name},\n\nThank you for your reply. Your request needs a quick review by our team, and we'll get back to you shortly.${SIGN}`;
    case "RIGHTS_DECLINED":
      return `Hi ${b.name},\n\nThank you for your reply. Our team has already reviewed your request for extra terms, and unfortunately we can't include them in this campaign.\n\nOur offer remains ${f} under the original brief (${b.deliverables}, post deadline ${b.post_deadline}). Please reply to confirm if you'd like to proceed at ${f}.${SIGN}`;
    case "ANSWER_QUESTION":
      return `Hi ${b.name},\n\nThanks for your question. Here are the campaign details:\nCampaign: ${b.campaign}\nDeliverables: ${b.deliverables}\nPost deadline: ${b.post_deadline}\nFee: ${f}\n\nPlease reply to confirm if you'd like to go ahead at ${f}.${SIGN}`;
  }
}

export function decisionEmail(approved: boolean, b: Brief, fee: number, currency: string, request: string, note?: string | null) {
  const f = fmt(currency, fee);
  const n = note ? `\n\nNote from our team: ${note}` : "";
  return approved
    ? `Hi ${b.name},\n\nGood news: our team has approved your request (${request}).${n}\n\nThe fee for the "${b.campaign}" campaign is ${f}. Please reply to confirm that you accept ${f}.${SIGN}`
    : `Hi ${b.name},\n\nThank you for your patience. Unfortunately we can't accommodate your request (${request}) for this campaign.${n}\n\nOur offer remains ${f} under the original brief (${b.deliverables}, post deadline ${b.post_deadline}). Please reply to confirm if you'd like to proceed at ${f}.${SIGN}`;
}

export function validationEmail(filename: string, errors: ValidationError[], appUrl: string) {
  const lines = errors.map((e) => `- ${e.sheet}${e.row ? ` row ${e.row}` : ""}${e.column ? ` [${e.column}]` : ""}: ${e.message}`);
  return `Hello,

The creator outreach workbook "${filename}" could not be processed because it has ${errors.length} problem(s). No creators have been contacted.

${lines.join("\n")}

Please correct the file and upload it again at ${appUrl}.

Glowleaf Creator Outreach`;
}

export function escalationEmail(p: { inviteId: string; name: string; email: string; campaign: string; reason: string; message: string; offer: number; currency: string; appUrl: string }) {
  return `Hello,

A creator reply needs your decision.

Invitation: ${p.inviteId}
Creator: ${p.name} <${p.email}>
Campaign: ${p.campaign}
Current offer: ${fmt(p.currency, p.offer)}
Reason: ${p.reason}

Creator's message:
"""
${p.message}
"""

Please approve or reject this request on the dashboard: ${p.appUrl}

Glowleaf Creator Outreach`;
}

// ---------------- Final report ----------------

export type ReportRow = {
  invite_id: string; status: string; agreed_fee: number | null; name: string; email: string; campaign: string;
  deliverables: string; post_deadline: string; current_offer: number; reason: string;
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The formal end-of-run report. The plain text keeps the required status lines
 * ("INV-001 | CONFIRMED | 12000") together in one block, exactly in that format, so they stay machine-readable.
 */
export function reportEmail(p: {
  audience: "manager" | "all"; filename: string; openedAt: string; closedAt: string; rows: ReportRow[];
  lines: string[]; currency: string; appUrl: string;
}) {
  const f = (n: number) => fmt(p.currency, n);
  const campaigns = [...new Set(p.rows.map((r) => r.campaign))];
  const by = (s: string) => p.rows.filter((r) => r.status === s);
  const confirmed = by("CONFIRMED"), declined = by("DECLINED"), none = by("NO_RESPONSE"), pending = by("ESCALATED");
  const committed = confirmed.reduce((a, r) => a + Number(r.agreed_fee ?? 0), 0);
  const total = p.rows.length;
  const scope = p.audience === "manager"
    ? `the ${total} invitation${total === 1 ? "" : "s"} assigned to you for ${campaigns.join(", ")}`
    : `all ${total} invitation${total === 1 ? "" : "s"} in this run (${campaigns.join(", ")})`;
  const subject = `Final outreach report: ${campaigns.join(", ")} (${confirmed.length} of ${total} confirmed)`;

  const notConfirmed = [...pending, ...declined, ...none];
  const steps = [
    confirmed.length && `Share the content brief, product and agreement with the ${confirmed.length} confirmed creator${confirmed.length === 1 ? "" : "s"}.`,
    pending.length && `Decide the ${pending.length} pending request${pending.length === 1 ? "" : "s"} on the dashboard. These creators are not confirmed.`,
    (declined.length || none.length) && "Declined and unresponsive creators will not be contacted again in this run. Consider them for a future campaign.",
  ].filter(Boolean) as string[];

  const text = `Dear Campaign Manager,

Please find below the final report for the Glowleaf Skincare creator outreach run "${p.filename}", which opened on ${p.openedAt} and closed on ${p.closedAt}. It covers ${scope}.

STATUS REPORT
${p.lines.join("\n")}

SUMMARY
Confirmed:              ${confirmed.length} of ${total}${confirmed.length ? ` (${f(committed)} committed)` : ""}
Declined:               ${declined.length}
No response:            ${none.length}${pending.length ? `\nAwaiting your decision: ${pending.length}` : ""}

CONFIRMED COLLABORATIONS
${confirmed.length ? confirmed.map((r, i) => `${i + 1}. ${r.invite_id}: ${r.name} <${r.email}>, ${f(Number(r.agreed_fee))}, ${r.deliverables}, post by ${r.post_deadline}`).join("\n") : "None."}

NOT CONFIRMED
${notConfirmed.length ? notConfirmed.map((r, i) => `${i + 1}. ${r.invite_id}: ${r.name} <${r.email}>, ${r.status}. ${r.reason}`).join("\n") : "None."}

RECOMMENDED NEXT STEPS
${steps.map((s) => `- ${s}`).join("\n") || "- No action needed."}

Every conversation is available on the dashboard: ${p.appUrl}

Kind regards,
Glowleaf Creator Outreach Assistant
on behalf of the Glowleaf Skincare Partnerships Team`;

  const chip = (s: string) => {
    const c: Record<string, string> = { CONFIRMED: "#166534;background:#dcfce7", DECLINED: "#9f1239;background:#ffe4e6", NO_RESPONSE: "#44403c;background:#e7e5e4", ESCALATED: "#92400e;background:#fef3c7" };
    return `<span style="display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600;color:${c[s] ?? "#44403c;background:#f5f5f4"}">${s.replace("_", " ")}</span>`;
  };
  const tile = (label: string, value: string, color: string) =>
    `<td style="padding:12px 16px;background:#fafaf9;border-radius:10px;text-align:center"><div style="font-size:24px;font-weight:700;color:${color}">${value}</div><div style="font-size:12px;color:#78716c">${label}</div></td>`;
  const row = (r: ReportRow) => `<tr>
      <td style="padding:8px;border-top:1px solid #e7e5e4;font-family:monospace">${esc(r.invite_id)}</td>
      <td style="padding:8px;border-top:1px solid #e7e5e4">${esc(r.name)}<div style="color:#78716c;font-size:12px">${esc(r.email)}</div></td>
      <td style="padding:8px;border-top:1px solid #e7e5e4">${esc(r.campaign)}</td>
      <td style="padding:8px;border-top:1px solid #e7e5e4">${chip(r.status)}</td>
      <td style="padding:8px;border-top:1px solid #e7e5e4;text-align:right;font-weight:600">${r.status === "CONFIRMED" ? esc(f(Number(r.agreed_fee))) : "-"}</td>
      <td style="padding:8px;border-top:1px solid #e7e5e4;color:#57534e;font-size:13px">${esc(r.status === "CONFIRMED" ? `${r.deliverables}, post by ${r.post_deadline}` : r.reason)}</td>
    </tr>`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#292524;max-width:760px">
  <div style="background:#1f4a37;color:#fff;padding:18px 22px;border-radius:12px 12px 0 0">
    <div style="font-size:12px;letter-spacing:1px;opacity:.8">GLOWLEAF SKINCARE · CREATOR OUTREACH</div>
    <div style="font-size:20px;font-weight:700;margin-top:4px">Final outreach report</div>
    <div style="font-size:13px;opacity:.85;margin-top:2px">${esc(campaigns.join(", "))} · ${esc(p.filename)}</div>
  </div>
  <div style="border:1px solid #e7e5e4;border-top:0;padding:20px 22px;border-radius:0 0 12px 12px">
    <p>Dear Campaign Manager,</p>
    <p>Please find below the final report for the creator outreach run that opened on <b>${esc(p.openedAt)}</b> and closed on <b>${esc(p.closedAt)}</b>. It covers ${esc(scope)}.</p>
    <table style="border-collapse:separate;border-spacing:8px 0;margin:8px -8px 16px"><tr>
      ${tile("Confirmed", `${confirmed.length}/${total}`, "#166534")}${tile("Committed", f(committed), "#166534")}
      ${tile("Declined", String(declined.length), "#9f1239")}${tile("No response", String(none.length), "#57534e")}
      ${pending.length ? tile("Awaiting you", String(pending.length), "#b45309") : ""}
    </tr></table>
    <table style="width:100%;border-collapse:collapse;font-size:14px">
      <tr style="text-align:left;color:#78716c;font-size:12px"><th style="padding:8px">Invite</th><th style="padding:8px">Creator</th><th style="padding:8px">Campaign</th><th style="padding:8px">Status</th><th style="padding:8px;text-align:right">Fee</th><th style="padding:8px">Details</th></tr>
      ${p.rows.slice().sort((a, b) => a.invite_id.localeCompare(b.invite_id, undefined, { numeric: true })).map(row).join("")}
    </table>
    <p style="margin-top:18px;font-weight:600">Recommended next steps</p>
    <ul style="margin-top:4px">${(steps.length ? steps : ["No action needed."]).map((s) => `<li>${esc(s)}</li>`).join("")}</ul>
    <p style="margin-top:14px;font-size:13px;color:#57534e">Status lines:</p>
    <pre style="background:#fafaf9;border:1px solid #e7e5e4;border-radius:8px;padding:10px;font-size:13px">${esc(p.lines.join("\n"))}</pre>
    <p><a href="${esc(p.appUrl)}" style="color:#1f4a37">Open the dashboard</a> for every conversation.</p>
    <p>Kind regards,<br>Glowleaf Creator Outreach Assistant<br><span style="color:#78716c">on behalf of the Glowleaf Skincare Partnerships Team</span></p>
  </div>
</div>`;
  return { subject, text, html };
}
