// UNIT TESTS: the AI model fallback chain (Gemini models -> AI Gateway models -> give up), with the
// network faked so no real model is called. Run: npm run test:unit
import { test, describe, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";

type Reply = { status: number; body: unknown };
const realFetch = globalThis.fetch;
let behaviour: Record<string, () => Reply> = {};
let calls: string[] = [];
const bodies: Record<string, string> = {};

const ANALYSIS = { intent: "COUNTER", fee: 15000, rights_requested: false, rights_detail: null, summary: "Wants 15000." };
const geminiOk = (text: string): Reply => ({ status: 200, body: { candidates: [{ content: { parts: [{ text }], role: "model" }, finishReason: "STOP" }] } });
const geminiErr = (code: number, status: string, message: string): Reply => ({ status: code, body: { error: { code, status, message } } });
const gatewayOk = (text: string): Reply => ({ status: 200, body: { choices: [{ message: { role: "assistant", content: text } }] } });
const gatewayErr = (code: number, message: string): Reply => ({ status: code, body: { error: { message, type: "error" } } });

let ai: typeof import("../src/lib/ai");
const brief = { name: "Aisha", campaign: "Glow", deliverables: "1 reel", post_deadline: "2027-01-10" };
const read = () => ai.analyzeReply({ brief, currentOffer: 10000, thread: "", message: "Could you do 15000?" });

before(async () => {
  Object.assign(process.env, {
    GEMINI_API_KEY: "test-key", GEMINI_MODEL: "g-primary", GEMINI_FALLBACK_MODELS: "gemma-backup",
    AI_GATEWAY_API_KEY: "test-gateway-key", AI_GATEWAY_MODELS: "anthropic/model-a,openai/model-b", AI_TIMEOUT_MS: "3000",
    AI_DRAFTS: "on",
  });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    let model = "";
    if (url.includes("generativelanguage.googleapis.com")) model = url.match(/models\/([^:/?]+):/)?.[1] ?? "";
    else if (url.includes("ai-gateway.vercel.sh")) model = JSON.parse(String(init?.body ?? "{}")).model;
    calls.push(model);
    bodies[model] = String(init?.body ?? "");
    const r = (behaviour[model] ?? (() => geminiErr(500, "INTERNAL", "unexpected model")))();
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  ai = await import("../src/lib/ai");
});
after(() => { globalThis.fetch = realFetch; });
beforeEach(() => { ai.resetCooldowns(); calls = []; behaviour = {}; });

describe("AI model fallback chain", () => {
  test("Gemma models are asked for JSON in the prompt, without a schema (they don't support one)", async () => {
    behaviour["g-primary"] = () => geminiErr(503, "UNAVAILABLE", "high demand");
    behaviour["gemma-backup"] = () => geminiOk("Here you go:\n" + JSON.stringify(ANALYSIS));
    const a = await read();
    assert.equal(a.model, "gemma-backup");
    assert.match(bodies["g-primary"], /responseJsonSchema|response_json_schema/);
    assert.doesNotMatch(bodies["gemma-backup"], /responseJsonSchema|response_json_schema|responseMimeType|response_mime_type/);
  });

  test("the order is: Gemini primary, Gemini backups, then AI Gateway models", () => {
    assert.deepEqual(ai.modelChain().map((s) => `${s.provider}:${s.model}`),
      ["gemini:g-primary", "gemini:gemma-backup", "gateway:anthropic/model-a", "gateway:openai/model-b"]);
  });

  test("uses the primary Gemini model when it answers", async () => {
    behaviour["g-primary"] = () => geminiOk(JSON.stringify(ANALYSIS));
    const a = await read();
    assert.equal(a.source, "gemini");
    assert.equal(a.model, "g-primary");
    assert.equal(a.fee, 15000);
    assert.deepEqual(calls, ["g-primary"]);
  });

  test("quota on one Gemini model and overload on the other -> answered through AI Gateway", async () => {
    behaviour["g-primary"] = () => geminiErr(429, "RESOURCE_EXHAUSTED", "You exceeded your current quota");
    behaviour["gemma-backup"] = () => geminiErr(503, "UNAVAILABLE", "This model is currently experiencing high demand.");
    behaviour["anthropic/model-a"] = () => gatewayOk("```json\n" + JSON.stringify(ANALYSIS) + "\n```");
    const a = await read();
    assert.equal(a.source, "gateway");
    assert.equal(a.model, "anthropic/model-a");
    assert.equal(a.intent, "COUNTER");
    assert.deepEqual(calls, ["g-primary", "gemma-backup", "anthropic/model-a"]);

    // Next reply: the failing models are cooling down and are not called again.
    calls = [];
    await read();
    assert.deepEqual(calls, ["anthropic/model-a"]);
  });

  test("an unusable answer moves on to the next model", async () => {
    behaviour["g-primary"] = () => geminiOk("I think they want more money");
    behaviour["gemma-backup"] = () => geminiOk(JSON.stringify(ANALYSIS));
    const a = await read();
    assert.equal(a.model, "gemma-backup");
  });

  test("AI Gateway out of credits: the whole gateway is skipped for a while", async () => {
    behaviour["g-primary"] = () => geminiErr(503, "UNAVAILABLE", "high demand");
    behaviour["gemma-backup"] = () => geminiErr(503, "UNAVAILABLE", "high demand");
    behaviour["anthropic/model-a"] = () => gatewayErr(402, "insufficient_funds");
    behaviour["openai/model-b"] = () => gatewayOk(JSON.stringify(ANALYSIS));
    await assert.rejects(read(), (e: unknown) => e instanceof ai.AiUnavailable && e.transient);
    assert.deepEqual(calls, ["g-primary", "gemma-backup", "anthropic/model-a"], "model-b is not tried after a gateway auth/credit error");
  });

  test("every model busy -> AiUnavailable that is worth waiting for", async () => {
    for (const m of ["g-primary", "gemma-backup"]) behaviour[m] = () => geminiErr(503, "UNAVAILABLE", "high demand");
    for (const m of ["anthropic/model-a", "openai/model-b"]) behaviour[m] = () => gatewayErr(503, "provider unavailable");
    await assert.rejects(read(), (e: unknown) => e instanceof ai.AiUnavailable && e.transient && ai.isRateLimit(e));
  });

  test("drafting falls back the same way, and returns null when nothing answers", async () => {
    behaviour["g-primary"] = () => geminiErr(429, "RESOURCE_EXHAUSTED", "quota");
    behaviour["gemma-backup"] = () => geminiErr(429, "RESOURCE_EXHAUSTED", "quota");
    behaviour["anthropic/model-a"] = () => gatewayOk("Hi Aisha, we can offer 12000. Warm regards");
    const draft = await ai.draftReply({ action: "COUNTER_OFFER", brief, fee: 12000, creatorMessage: "15000?" });
    assert.match(draft ?? "", /12000/);

    ai.resetCooldowns();
    for (const m of ["g-primary", "gemma-backup"]) behaviour[m] = () => geminiErr(503, "UNAVAILABLE", "high demand");
    for (const m of ["anthropic/model-a", "openai/model-b"]) behaviour[m] = () => gatewayErr(503, "unavailable");
    assert.equal(await ai.draftReply({ action: "COUNTER_OFFER", brief, fee: 12000, creatorMessage: "15000?" }), null);
  });
});
