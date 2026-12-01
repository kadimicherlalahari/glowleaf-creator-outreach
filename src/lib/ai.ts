// Gemini is used only to (1) interpret a creator's reply and (2) word a reply.
// It never sees the maximum fee and never decides anything: see negotiation.ts.
import "server-only";
import { GoogleGenAI } from "@google/genai";
import { config } from "./config";
import type { Action, Brief } from "./templates";

export type Intent = "ACCEPT" | "COUNTER" | "DECLINE" | "OPT_OUT" | "RIGHTS_REQUEST" | "QUESTION" | "UNCLEAR";
export type Analysis = {
  intent: Intent;
  fee: number | null;            // fee the creator accepts or asks for
  rights_requested: boolean;     // exclusivity / usage rights not covered by the brief
  rights_detail: string | null;
  summary: string;
  source: "gemini" | "rules";
};

let client: GoogleGenAI | null = null;
const ai = () => (client ??= new GoogleGenAI({ apiKey: config.geminiApiKey! }));

const ANALYSIS_SCHEMA = {
  type: "object",
  properties: {
    intent: { type: "string", enum: ["ACCEPT", "COUNTER", "DECLINE", "OPT_OUT", "RIGHTS_REQUEST", "QUESTION", "UNCLEAR"] },
    fee: { type: ["number", "null"] },
    rights_requested: { type: "boolean" },
    rights_detail: { type: ["string", "null"] },
    summary: { type: "string" },
  },
  required: ["intent", "fee", "rights_requested", "rights_detail", "summary"],
};

export async function analyzeReply(p: { brief: Brief; currentOffer: number; thread: string; message: string }): Promise<Analysis> {
  if (!config.geminiApiKey) return ruleBasedAnalysis(p.message, p.currentOffer);
  const prompt = `You classify a creator's email reply in a brand-collaboration negotiation for ${config.brand}.

Campaign brief: campaign "${p.brief.campaign}"; deliverables: ${p.brief.deliverables}; post deadline: ${p.brief.post_deadline}.
Our latest offer to the creator: ${p.currentOffer} ${config.currency}.

Earlier conversation (oldest first):
${p.thread || "(none)"}

Creator's NEW reply:
"""
${p.message}
"""

Return JSON:
- intent: ACCEPT (clearly agrees to a specific fee), COUNTER (asks for a different/higher fee or asks us to improve; rejecting our amount while still negotiating, e.g. "I can't accept 17,300" or "too low", is COUNTER), DECLINE (not interested in the collaboration at all), OPT_OUT (asks us to stop emailing / unsubscribe), RIGHTS_REQUEST (asks for exclusivity, content usage rights, whitelisting, licensing or other terms NOT in the brief), QUESTION (asks a question about the brief), UNCLEAR (ambiguous).
- fee: the number the creator accepts (ACCEPT) or asks for (COUNTER). For ACCEPT without a number, set fee to our latest offer ONLY if the reply clearly accepts that offer; otherwise null. Convert "15k" to 15000. Null if no fee.
- rights_requested: true if the reply requests exclusivity or content usage rights not covered by the brief.
- rights_detail: short description of that request, else null.
- summary: one short sentence.`;
  const res = await ai().models.generateContent({
    model: config.geminiModel,
    contents: prompt,
    config: { responseMimeType: "application/json", responseJsonSchema: ANALYSIS_SCHEMA, temperature: 0 },
  });
  const j = JSON.parse(res.text ?? "{}");
  const intents: Intent[] = ["ACCEPT", "COUNTER", "DECLINE", "OPT_OUT", "RIGHTS_REQUEST", "QUESTION", "UNCLEAR"];
  return {
    intent: intents.includes(j.intent) ? j.intent : "UNCLEAR",
    fee: typeof j.fee === "number" && Number.isFinite(j.fee) && j.fee > 0 ? j.fee : null,
    rights_requested: j.rights_requested === true,
    rights_detail: typeof j.rights_detail === "string" ? j.rights_detail : null,
    summary: typeof j.summary === "string" ? j.summary.slice(0, 300) : "",
    source: "gemini",
  };
}

const ACTION_GUIDE: Record<Action, string> = {
  COUNTER_OFFER: "Politely offer the fee below and ask them to reply to confirm they accept it.",
  FINAL_OFFER: "Politely state that the fee below is our best and final offer and ask them to reply to confirm.",
  PROPOSE_FEE: "Say we can agree to the fee below and ask them to reply confirming they accept it.",
  CONFIRM: "Confirm the collaboration at the fee below, restating the deliverables and deadline. Say the team will follow up with next steps.",
  CLARIFY: "Their reply was unclear. Ask, once, whether they want to proceed at the fee below, or which fee they would accept.",
  CLOSE: "Thank them and say we are closing the invitation for now. Do not mention any fee.",
  HOLD_ESCALATION: "Thank them and say their request is being reviewed by the team and we will get back to them shortly. Do not promise anything. Do not mention any fee.",
  ANSWER_QUESTION: "Answer their question using ONLY the brief. If the brief does not answer it, say the team will check. Restate the fee below and ask them to confirm.",
};

/** Asks Gemini for a short email body. Returns null on any problem so the caller uses the template. */
export async function draftReply(p: { action: Action; brief: Brief; fee: number; creatorMessage: string }): Promise<string | null> {
  if (!config.geminiApiKey) return null;
  const prompt = `Write a short, warm, professional email reply from the ${config.brand} partnerships team to creator ${p.brief.name}.
Brief: campaign "${p.brief.campaign}"; deliverables: ${p.brief.deliverables}; post deadline: ${p.brief.post_deadline}.
Fee to use: ${p.fee} ${config.currency}.
Instruction: ${ACTION_GUIDE[p.action]}
Rules: use no fee other than ${p.fee} ${config.currency}; do not promise exclusivity, usage rights, bonuses or anything outside the brief; under 120 words; plain text; no subject line; sign off as "Glowleaf Skincare Partnerships Team".

Creator's message:
"""
${p.creatorMessage}
"""`;
  try {
    const res = await ai().models.generateContent({ model: config.geminiModel, contents: prompt, config: { temperature: 0.4 } });
    return res.text?.trim() || null;
  } catch {
    return null;
  }
}

/** True when Gemini refused because of quota or rate limits (worth waiting for, not worth falling back). */
export function isRateLimit(err: unknown) {
  const e = err as { status?: number; message?: string };
  return e?.status === 429 || /\b429\b|RESOURCE_EXHAUSTED|rate limit|quota/i.test(String(e?.message ?? err));
}

// ---------- Rule-based fallback (no API key, or Gemini failing repeatedly) ----------

export function parseFeeFromText(t: string): number | null {
  const words = t.replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*(thousand|lakh|lac)\b/i);
  if (words) return Math.round(Number(words[1]) * (/^th/i.test(words[2]) ? 1000 : 100000));
  const m = t.replace(/,/g, "").match(/(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?)\s*(k)?\b/i);
  if (!m) return null;
  const n = Math.round(Number(m[1]) * (m[2] ? 1000 : 1));
  return n >= 100 ? n : null;
}

export function ruleBasedAnalysis(message: string, currentOffer: number): Analysis {
  const t = message.toLowerCase();
  const fee = parseFeeFromText(t);
  // Rights are flagged alongside the intent, so "I accept X with exclusivity" still escalates
  // and "I accept X" after an approved rights request still confirms.
  const rights = t.match(RIGHTS_RE)?.[0] ?? null;
  const base = { fee, rights_requested: !!rights, rights_detail: rights, source: "rules" as const };
  if (OPT_OUT_RE.test(t)) return { ...base, intent: "OPT_OUT", summary: "Asked not to be contacted." };
  if (/\b(not interested|decline|pass on this|no thanks|can't do|cannot do|won't be able)\b/.test(t)) return { ...base, intent: "DECLINE", summary: "Declined." };
  // "I can't accept 17,300" mid-negotiation means "pay me more", not "I'm out".
  if (/\b(can'?t|cannot|won'?t) accept\b/.test(t)) return { ...base, intent: "COUNTER", summary: "Rejected the offered amount." };
  const acceptWords = /\b(accept(ed)?|agree[d]?|deal|sounds good|happy to|count me in|let'?s do it|yes|yeah|yep|sure|ok(ay)?|fine|works|take it|done|confirmed?|in for it|acepto|j'?accepte|theek hai|thik hai|chalo|haan)\b|👍|🤝|✅/;
  const bareQuestion = /\?\s*$/.test(t.trim()) && !fee; // "ok?" is a question, not a yes
  if (acceptWords.test(t) && !bareQuestion && !/\b(can'?t|cannot|won'?t) (accept|agree|do)\b/.test(t)) {
    return { ...base, intent: "ACCEPT", fee: fee ?? currentOffer, summary: "Accepted." };
  }
  if (fee || /\b(more|higher|increase|better|budget)\b/.test(t)) return { ...base, intent: "COUNTER", summary: "Asked for a different fee." };
  if (rights) return { ...base, intent: "RIGHTS_REQUEST", summary: "Requested extra rights." };
  if (t.includes("?")) return { ...base, intent: "QUESTION", summary: "Asked a question." };
  return { ...base, intent: "UNCLEAR", summary: "Unclear reply." };
}

export const OPT_OUT_RE = /\b(unsubscribe|stop (e-?mailing|emailing|contacting|sending)|(no|don'?t send( me)?) (further|more|any more) (e-?mails|emails|messages)|remove me|do not (contact|e-?mail)|don'?t (contact|e-?mail) me)\b/i;
export const RIGHTS_RE = /\b(exclusiv\w*|usage rights?|content rights?|whitelist\w*|paid (usage|ads?)|perpetu\w*|buy-?out|licens\w*)\b/i;
