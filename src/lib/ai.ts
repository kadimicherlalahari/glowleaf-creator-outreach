// AI is used only to (1) interpret a creator's reply and (2) word a reply.
// It never sees the maximum fee and never decides anything: see negotiation.ts.
//
// Models are tried in order until one answers (see modelChain()):
//   1. the free-tier Gemini / Gemma models in GEMINI_MODEL + GEMINI_FALLBACK_MODELS (each has its own quota),
//   2. only if AI_GATEWAY_MODELS is set: paid Vercel AI Gateway models (off by default),
//   3. if every model fails, the caller waits a couple of minutes and finally uses ruleBasedAnalysis().
// A model that is over quota, overloaded or gone is skipped for a while ("cooldown"), so one bad
// model does not slow down every reply.
import "server-only";
import { GoogleGenAI } from "@google/genai";
import { getVercelOidcToken } from "@vercel/oidc";
import { config } from "./config";
import type { Action, Brief } from "./templates";

export type Intent = "ACCEPT" | "COUNTER" | "DECLINE" | "OPT_OUT" | "RIGHTS_REQUEST" | "QUESTION" | "UNCLEAR";
export type Analysis = {
  intent: Intent;
  fee: number | null;            // fee the creator accepts or asks for
  rights_requested: boolean;     // exclusivity / usage rights not covered by the brief
  rights_detail: string | null;
  summary: string;
  source: "gemini" | "gateway" | "rules";
  model?: string;                // the model that read the reply (AI sources only)
};

// ---------------- Model chain ----------------

type Provider = "gemini" | "gateway";
type Step = { provider: Provider; model: string };

export function gatewayEnabled() {
  return config.gatewayModels.length > 0 &&
    !!(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL || process.env.VERCEL_OIDC_TOKEN);
}

/** Every model the app may use, in the order it tries them. */
export function modelChain(): Step[] {
  const steps: Step[] = [];
  if (config.geminiApiKey) for (const model of config.geminiModels) steps.push({ provider: "gemini", model });
  if (gatewayEnabled()) for (const model of config.gatewayModels) steps.push({ provider: "gateway", model });
  return steps;
}

/** Thrown when no model could answer. `transient` = worth waiting for (quota, overload), not worth falling back yet. */
export class AiUnavailable extends Error {
  constructor(message: string, public transient: boolean) {
    super(message);
  }
}

type FailureKind = "rate" | "busy" | "auth" | "gone" | "other";

export function classifyFailure(status: number, message: string): FailureKind {
  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(message)) return "rate";
  if ([500, 502, 503, 504].includes(status) || /UNAVAILABLE|overloaded|high demand|timed? ?out|timeout|abort/i.test(message)) return "busy";
  if ([401, 402, 403].includes(status)) return "auth";
  if (status === 404 || /NOT_FOUND|no longer available/i.test(message)) return "gone";
  return "other";
}

function cooldownMs(kind: FailureKind, message: string) {
  switch (kind) {
    // A used-up daily free quota does not come back for hours: don't keep asking.
    case "rate": return /per ?day|PerDay|daily/i.test(message) ? 2 * 60 * 60_000 : 60_000;
    case "busy": return 30_000;
    case "auth": return 15 * 60_000;
    case "gone": return 6 * 60 * 60_000;
    default: return 0;
  }
}

const cooldownUntil = new Map<string, number>();
const GATEWAY_ALL = "gateway:*";
const cooling = (key: string) => (cooldownUntil.get(key) ?? 0) > Date.now();

/** Test helper: forget every cooldown. */
export function resetCooldowns() {
  cooldownUntil.clear();
}

class StepError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

let gemini: GoogleGenAI | null = null;
const geminiClient = () => (gemini ??= new GoogleGenAI({ apiKey: config.geminiApiKey! }));

async function callGemini(model: string, prompt: string, schema: object | undefined, temperature: number) {
  try {
    // Gemma models don't take a JSON schema; the prompt asks for JSON only and parseAnalysis() reads it.
    const jsonMode = !!schema && !/^gemma/i.test(model);
    const res = await geminiClient().models.generateContent({
      model,
      contents: prompt,
      config: {
        temperature,
        abortSignal: AbortSignal.timeout(config.aiTimeoutMs),
        ...(jsonMode ? { responseMimeType: "application/json", responseJsonSchema: schema } : {}),
      },
    });
    return res.text ?? "";
  } catch (err) {
    const e = err as { status?: number; message?: string };
    throw new StepError(String(e?.message ?? err).slice(0, 300), Number(e?.status) || 0);
  }
}

async function gatewayToken() {
  if (process.env.AI_GATEWAY_API_KEY) return process.env.AI_GATEWAY_API_KEY;
  try {
    return await getVercelOidcToken();
  } catch (err) {
    throw new StepError(`AI Gateway sign-in failed: ${(err as Error).message}`, 401);
  }
}

async function callGateway(model: string, prompt: string, schema: object | undefined, temperature: number) {
  const token = await gatewayToken();
  let res: Response;
  try {
    res = await fetch("https://ai-gateway.vercel.sh/v1/chat/completions", {
      method: "POST",
      signal: AbortSignal.timeout(config.aiTimeoutMs),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        temperature,
        messages: [{ role: "user", content: prompt }],
        ...(schema ? { response_format: { type: "json_schema", json_schema: { name: "reply_analysis", schema } } } : {}),
      }),
    });
  } catch (err) {
    throw new StepError(`AI Gateway request failed: ${(err as Error).message}`, 0);
  }
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new StepError(`AI Gateway ${res.status}: ${j?.error?.message ?? j?.error?.type ?? res.statusText}`.slice(0, 300), res.status);
  return String(j?.choices?.[0]?.message?.content ?? "");
}

/**
 * Runs one AI task on the first model that answers. `accept` turns the text into a result and throws if
 * the answer is unusable, in which case the next model is tried.
 */
async function runChain<T>(task: { prompt: string; schema?: object; temperature: number }, accept: (text: string) => T):
  Promise<{ value: T; provider: Provider; model: string }> {
  const steps = modelChain();
  if (!steps.length) throw new AiUnavailable("No AI model is configured", false);
  const failures: string[] = [];
  let transient = false;
  for (const s of steps) {
    const key = `${s.provider}:${s.model}`;
    if (cooling(key) || (s.provider === "gateway" && cooling(GATEWAY_ALL))) {
      failures.push(`${key}: cooling down`);
      transient = true;
      continue;
    }
    try {
      const text = s.provider === "gemini"
        ? await callGemini(s.model, task.prompt, task.schema, task.temperature)
        : await callGateway(s.model, task.prompt, task.schema, task.temperature);
      if (!text.trim()) throw new StepError("empty answer", 0);
      return { value: accept(text), provider: s.provider, model: s.model };
    } catch (err) {
      const status = err instanceof StepError ? err.status : 0;
      const message = (err as Error)?.message ?? String(err);
      const kind = classifyFailure(status, message);
      if (kind === "rate" || kind === "busy") transient = true;
      const ms = cooldownMs(kind, message);
      if (ms) cooldownUntil.set(s.provider === "gateway" && kind === "auth" ? GATEWAY_ALL : key, Date.now() + ms);
      failures.push(`${key}: ${message}`);
      console.warn(`AI model ${key} failed (${kind}): ${message}`);
    }
  }
  throw new AiUnavailable(`All AI models failed. ${failures.join(" | ")}`.slice(0, 1500), transient);
}

/** True when the AI failed for a reason worth waiting for (quota, rate limit, overload), not worth falling back. */
export function isRateLimit(err: unknown) {
  if (err instanceof AiUnavailable) return err.transient;
  const e = err as { status?: number; message?: string };
  return e?.status === 429 || /\b429\b|RESOURCE_EXHAUSTED|rate limit|quota/i.test(String(e?.message ?? err));
}

// ---------------- Reading a reply ----------------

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
  additionalProperties: false,
};

const INTENTS: Intent[] = ["ACCEPT", "COUNTER", "DECLINE", "OPT_OUT", "RIGHTS_REQUEST", "QUESTION", "UNCLEAR"];

/** Parses a model's JSON answer (tolerates ```json fences). Throws if it is not usable. */
export function parseAnalysis(text: string): Omit<Analysis, "source" | "model"> {
  const raw = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = raw.indexOf("{"), end = raw.lastIndexOf("}");
  const j = JSON.parse(start >= 0 && end > start ? raw.slice(start, end + 1) : raw);
  if (!INTENTS.includes(j.intent)) throw new Error(`unknown intent ${JSON.stringify(j.intent)}`);
  return {
    intent: j.intent,
    fee: typeof j.fee === "number" && Number.isFinite(j.fee) && j.fee > 0 ? j.fee : null,
    rights_requested: j.rights_requested === true,
    rights_detail: typeof j.rights_detail === "string" ? j.rights_detail : null,
    summary: typeof j.summary === "string" ? j.summary.slice(0, 300) : "",
  };
}

export async function analyzeReply(p: { brief: Brief; currentOffer: number; thread: string; message: string }): Promise<Analysis> {
  if (!modelChain().length) return ruleBasedAnalysis(p.message, p.currentOffer);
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
- intent: ACCEPT (clearly agrees to a specific fee), COUNTER (asks for a different/higher fee or asks us to improve; rejecting our amount while still negotiating, e.g. "I can't accept 17,300", "not ok with 10000" or "too low", is COUNTER), DECLINE (not interested in the collaboration at all), OPT_OUT (asks us to stop emailing / unsubscribe), RIGHTS_REQUEST (asks for exclusivity, content usage rights, whitelisting, licensing or other terms NOT in the brief), QUESTION (asks a question about the brief), UNCLEAR (ambiguous).
- fee: the number the creator accepts (ACCEPT) or asks for (COUNTER). For ACCEPT without a number, set fee to our latest offer ONLY if the reply clearly accepts that offer; otherwise null. Convert "15k" to 15000. Null if no fee.
- rights_requested: true only if the reply ASKS FOR exclusivity or content usage rights not covered by the brief. Saying they do not need them, or agreeing to go ahead without them, is false.
- rights_detail: short description of that request, else null.
- summary: one short sentence.
Answer with the JSON object only.`;
  const r = await runChain({ prompt, schema: ANALYSIS_SCHEMA, temperature: 0 }, parseAnalysis);
  return { ...r.value, source: r.provider, model: r.model };
}

// ---------------- Wording a reply ----------------

const ACTION_GUIDE: Record<Action, string> = {
  COUNTER_OFFER: "Politely offer the fee below and ask them to reply to confirm they accept it.",
  FINAL_OFFER: "Politely state that the fee below is our best and final offer and ask them to reply to confirm.",
  PROPOSE_FEE: "Say we can agree to the fee below and ask them to reply confirming they accept it.",
  CONFIRM: "Confirm the collaboration at the fee below, restating the deliverables and deadline. Say the team will follow up with next steps.",
  CLARIFY: "Their reply was unclear. Ask, once, whether they want to proceed at the fee below, or which fee they would accept.",
  CLOSE: "Thank them and say we are closing the invitation for now. Do not mention any fee.",
  HOLD_ESCALATION: "Thank them and say their request is being reviewed by the team and we will get back to them shortly. Do not promise anything. Do not mention any fee.",
  ANSWER_QUESTION: "Answer their question using ONLY the brief. If the brief does not answer it, say the team will check. Restate the fee below and ask them to confirm.",
  RIGHTS_DECLINED: "Say, kindly, that the extra terms they asked for were already reviewed and cannot be included. Restate the fee below under the original brief and ask them to confirm.",
};

/** Asks the AI for a short email body. Returns null on any problem so the caller uses the template. */
export async function draftReply(p: { action: Action; brief: Brief; fee: number; creatorMessage: string }): Promise<string | null> {
  if (!config.aiDrafts || !modelChain().length) return null;
  const prompt = `Write a short, warm, professional email reply from the ${config.brand} partnerships team to creator ${p.brief.name}.
Brief: campaign "${p.brief.campaign}"; deliverables: ${p.brief.deliverables}; post deadline: ${p.brief.post_deadline}.
Fee to use: ${p.fee} ${config.currency}.
Instruction: ${ACTION_GUIDE[p.action]}
Rules: use no fee other than ${p.fee} ${config.currency}; do not promise exclusivity, usage rights, bonuses or anything outside the brief; under 120 words; plain text; no subject line; sign off as "Glowleaf Skincare Partnerships Team". Reply with the email body only.

Creator's message:
"""
${p.creatorMessage}
"""`;
  try {
    const r = await runChain({ prompt, temperature: 0.4 }, (t) => t.trim());
    return r.value || null;
  } catch {
    return null;
  }
}

// ---------- Rule-based fallback (no AI configured, or every model failing) ----------

const AMOUNT_RE = /(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?)\s*(k|thousand|lakh|lac)?\b/gi;

/** Every amount (>= 100) in the text, in order. "15k" = 15000, "17.3 thousand" = 17300, "2 lakh" = 200000. */
export function parseFeesFromText(t: string): number[] {
  const out: number[] = [];
  for (const m of t.replace(/(\d),(?=\d)/g, "$1").matchAll(AMOUNT_RE)) {
    const unit = (m[2] ?? "").toLowerCase();
    const mult = unit === "k" || unit === "thousand" ? 1000 : unit === "lakh" || unit === "lac" ? 100000 : 1;
    const n = Math.round(Number(m[1]) * mult);
    if (n >= 100) out.push(n);
  }
  return out;
}

export function parseFeeFromText(t: string): number | null {
  return parseFeesFromText(t)[0] ?? null;
}

const NEG = String.raw`(?:not|no|never|isn'?t|doesn'?t|don'?t|do not|can'?t|cannot|won'?t|wouldn'?t|couldn'?t|unable to)`;
const ACCEPT_WORD = String.raw`(?:ok(?:ay)?|deal|fine|good|work(?:s|ing)?|accept\w*|agree\w*|do|take|enough|happy|possible)`;
// "not ok with 10000", "no deal at 10000", "can't do 10000", "doesn't work for me", "can't accept 17,300"
const NEGATED_ACCEPT_RE = new RegExp(String.raw`\b${NEG}\s+(?:\w+\s+){0,2}?${ACCEPT_WORD}\b`, "i");
const ACCEPT_RE = /\b(accept(ed)?|agree[ds]?|deal|sounds good|sounds great|happy to|glad to|delighted|love to|count me in|i'?m in|let'?s do it|let'?s go|yes|yeah|yep|sure|ok(ay)?|alright|all right|fine|works|take it|done|confirmed?|absolutely|definitely|perfect|in for it|acepto|j'?accepte|theek hai|thik hai|chalo|haan)\b|👍|🤝|✅|हाँ|हां|ठीक है|मंजूर|मंज़ूर/i;
// Asking for more money, even alongside a "yes" ("ok, but can you do better?").
const COUNTER_RE = /\b(too low|low for me|not enough|higher|increase|bump|raise|at least|minimum|instead|better offer|do better|pay more|more money|(can|could) you (do|go|make it|pay) (more|better|higher|a bit more))\b/i;
// Weaker hints of a counter-offer, used only when the reply is not a "yes".
const WEAK_COUNTER_RE = /\b(more|better|budget)\b/i;
const DECLINE_RE = /\b(not interested|no thanks|no thank you|pass on this|i'?ll pass|i will pass|not for me|not a (good )?fit|declin\w*|won'?t be able|unable to (take part|participate|join|do this)|can'?t do (this|it)|cannot do (this|it)|can'?t take (this|it) on)\b/i;
// Phrases that contain a negation word but are not a refusal.
const HARMLESS_NEG_RE = /\b(no (problem|worries|issues?)|not a problem|why not)\b/gi;

export function ruleBasedAnalysis(message: string, currentOffer: number): Analysis {
  const t = message.toLowerCase().replace(HARMLESS_NEG_RE, " ");
  const fees = parseFeesFromText(t);
  const others = fees.filter((f) => f !== currentOffer);
  const asked = others.length ? others[others.length - 1] : null; // the amount they want, if not our offer
  // Rights are flagged alongside the intent, so "I accept X with exclusivity" still escalates
  // and "I accept X" after an approved rights request still confirms.
  const rights = requestedRight(message);
  const base = { fee: fees[0] ?? null, rights_requested: !!rights, rights_detail: rights, source: "rules" as const };
  if (OPT_OUT_RE.test(t)) return { ...base, intent: "OPT_OUT", summary: "Asked not to be contacted." };
  const counterWords = COUNTER_RE.test(t);
  // A refusal of the whole collaboration, unless they name a fee or ask for more ("I'll pass unless you can do 15000").
  if (DECLINE_RE.test(t) && asked == null && !counterWords) return { ...base, intent: "DECLINE", summary: "Declined." };
  // "Not ok with 10000, I need 15000" / "I can't accept 17,300" / "10000 is too low": pay me more, not a yes.
  if (NEGATED_ACCEPT_RE.test(t) || DECLINE_RE.test(t) || counterWords) {
    return { ...base, intent: "COUNTER", fee: asked, summary: "Asked for a different fee." };
  }
  const bareQuestion = /\?\s*$/.test(t.trim()) && !fees.length; // "ok?" is a question, not a yes
  if (ACCEPT_RE.test(t) && !bareQuestion) {
    // "Yes, 10000 works" accepts our offer; "Sure, 15000 then" proposes their own number (decide() asks them to confirm it).
    const fee = fees.includes(currentOffer) ? currentOffer : asked ?? currentOffer;
    return { ...base, intent: "ACCEPT", fee, summary: "Accepted." };
  }
  if (asked != null || fees.length || WEAK_COUNTER_RE.test(t)) return { ...base, intent: "COUNTER", fee: asked, summary: "Asked for a different fee." };
  if (rights) return { ...base, intent: "RIGHTS_REQUEST", summary: "Requested extra rights." };
  if (t.includes("?")) return { ...base, intent: "QUESTION", summary: "Asked a question." };
  return { ...base, intent: "UNCLEAR", summary: "Unclear reply." };
}

export const OPT_OUT_RE = /\b(unsubscribe|stop (e-?mailing|emailing|contacting|sending)|(no|don'?t send( me)?) (further|more|any more) (e-?mails|emails|messages)|remove me|do not (contact|e-?mail)|don'?t (contact|e-?mail) me)\b/i;
export const RIGHTS_RE = /\b(exclusiv\w*|usage rights?|content rights?|whitelist\w*|paid (usage|ads?)|perpetu\w*|buy-?out|licens\w*)\b/i;

const RIGHTS_RE_G = new RegExp(RIGHTS_RE.source, "gi");
const NEG_BEFORE_RE = /\b(no|not|without|don'?t|do not|doesn'?t|won'?t|never|drop(ping)?|forget|skip|waive|no need for|not asking for|instead of)\b[^.!?\n]{0,30}$/i;
const NEG_AFTER_RE = /^[^.!?\n]{0,25}\b(not (needed|required|necessary|important|an issue)|isn'?t (needed|required|necessary)|is optional|is not a must)\b/i;

/**
 * The extra right the creator is asking for (exclusivity, usage rights, ...), or null.
 * Mentions that turn the right down ("without exclusivity", "I don't need exclusivity",
 * "exclusivity is not needed") are not requests.
 */
export function requestedRight(message: string): string | null {
  for (const m of message.matchAll(RIGHTS_RE_G)) {
    const before = message.slice(Math.max(0, m.index! - 40), m.index!);
    const after = message.slice(m.index! + m[0].length);
    if (NEG_BEFORE_RE.test(before) || NEG_AFTER_RE.test(after)) continue;
    return m[0];
  }
  return null;
}
