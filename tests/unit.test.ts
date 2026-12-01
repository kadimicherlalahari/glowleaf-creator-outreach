// UNIT TESTS: single functions in isolation (no database, no network, no AI).
// Run: npm run test:unit
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { validateWorkbook, mailboxKey, parseDate, isEmail } from "../src/lib/validate";
import { decide, draftIsSafe, stripQuoted, type NegotiationState } from "../src/lib/negotiation";
import { ruleBasedAnalysis, parseFeeFromText, type Analysis } from "../src/lib/ai";
import { reportLines, reportStatus } from "../src/lib/workflow";
import { inviteEmail, baseSubject, actionTemplate } from "../src/lib/templates";
import { workbook, validWorkbook, CREATOR_HEADER, INVITATION_HEADER, futureDate } from "./helpers/workbook.mjs";

const D = futureDate(30);
const creator = (id: string, extra: Record<string, unknown> = {}) =>
  ({ creator_id: id, name: `Name ${id}`, email: `${id.toLowerCase()}@example.com`, niche: "skincare", standard_fee: 10000, max_fee: 12000, ...extra });
const invite = (id: string, cid: string, extra: Record<string, unknown> = {}) =>
  ({ invite_id: id, creator_id: cid, campaign: "Glow", deliverables: "1 reel", post_deadline: D, manager_email: "mgr@example.com", ...extra });
const errorsOf = (buf: Buffer) => validateWorkbook(buf).errors.map((e) => e.message).join(" | ");

describe("validateWorkbook", () => {
  test("accepts a valid workbook", () => {
    const r = validateWorkbook(validWorkbook([creator("C1"), creator("C2")], [invite("INV-1", "C1"), invite("INV-2", "C2")]));
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(r.invitations.length, 2);
    assert.deepEqual(r.managerEmails, ["mgr@example.com"]);
  });
  test("rejects a file that is not Excel, with a clear message", () => {
    const r = validateWorkbook(Buffer.from("creator_id,name\nC1,A"));
    assert.equal(r.ok, false);
    assert.match(r.errors[0].message, /not a valid Excel workbook/);
  });
  test("still finds the manager to notify when columns are missing", () => {
    const buf = workbook({ Creators: [CREATOR_HEADER], Invitations: [["invite_id", "manager_email"], ["I-1", "Boss@Example.com"], ["I-2", "bad"]] });
    assert.deepEqual(validateWorkbook(buf).managerEmails, ["boss@example.com"]);
  });
  test("reports a missing sheet", () => {
    const buf = workbook({ Creators: [CREATOR_HEADER, Object.values(creator("C1"))], Other: [["x"]] });
    assert.match(errorsOf(buf), /Invitations/);
  });
  test("reports missing columns", () => {
    const buf = workbook({ Creators: [CREATOR_HEADER.filter((h) => h !== "max_fee")], Invitations: [INVITATION_HEADER] });
    assert.match(errorsOf(buf), /Missing required column\(s\): max_fee/);
  });
  test("reports empty sheets", () => {
    const buf = workbook({ Creators: [CREATOR_HEADER], Invitations: [INVITATION_HEADER] });
    assert.match(errorsOf(buf), /no data rows/);
  });
  test("reports empty fields, bad emails, bad fees and max below standard", () => {
    const buf = validWorkbook(
      [creator("C1", { name: "" }), creator("C2", { email: "not-an-email" }), creator("C3", { standard_fee: "abc" }), creator("C4", { max_fee: 5000 })],
      [invite("INV-1", "C1")],
    );
    const msg = errorsOf(buf);
    assert.match(msg, /name is empty/);
    assert.match(msg, /not a valid email/);
    assert.match(msg, /standard_fee "abc" must be a positive number/);
    assert.match(msg, /max_fee \(5000\) must be greater than or equal/);
  });
  test("reports duplicates and unknown creators", () => {
    const buf = validWorkbook([creator("C1"), creator("C1")], [invite("INV-1", "C1"), invite("INV-1", "C1"), invite("INV-2", "NOPE")]);
    const msg = errorsOf(buf);
    assert.match(msg, /creator_id "C1" is duplicated/);
    assert.match(msg, /invite_id "INV-1" is duplicated/);
    assert.match(msg, /"NOPE" does not exist/);
  });
  test("reports past and impossible deadlines and bad manager emails", () => {
    const buf = validWorkbook([creator("C1")], [
      invite("INV-1", "C1", { post_deadline: "2020-01-01" }),
      invite("INV-2", "C1", { post_deadline: "31/02/2030" }),
      invite("INV-3", "C1", { manager_email: "boss@" }),
    ]);
    const msg = errorsOf(buf);
    assert.match(msg, /in the past/);
    assert.match(msg, /not a valid date/);
    assert.match(msg, /manager_email "boss@"/);
  });
  test("accepts rupee symbols, commas and DD/MM/YYYY dates; skips blank rows", () => {
    const buf = workbook({
      Creators: [CREATOR_HEADER, ["C1", "A", "a@example.com", "x", "₹12,000", "Rs. 15,000"], [null, null, null, null, null, null]],
      Invitations: [INVITATION_HEADER, ["INV-1", "C1", "Glow", "1 reel", "15/06/2099", "m@example.com"]],
    });
    const r = validateWorkbook(buf);
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(r.creators[0].standard_fee, 12000);
    assert.equal(r.invitations[0].post_deadline, "2099-06-15");
  });
  test("rejects unsafe IDs", () => {
    assert.match(errorsOf(validWorkbook([creator("C 1")], [invite("INV-1", "C 1")])), /creator_id "C 1" is invalid/);
  });
});

describe("helpers", () => {
  test("mailboxKey treats Gmail dots and +aliases as one inbox", () => {
    assert.equal(mailboxKey("Cha.Lo+aisha@gmail.com"), "chalo@gmail.com");
    assert.equal(mailboxKey("a+b@school.co"), "a+b@school.co");
  });
  test("parseDate formats", () => {
    assert.equal(parseDate("2030-1-5"), "2030-01-05");
    assert.equal(parseDate("05.01.2030"), "2030-01-05");
    assert.equal(parseDate(47484), "2030-01-01");
    assert.equal(parseDate("tomorrow"), null);
  });
  test("isEmail", () => {
    assert.ok(isEmail("x@y.co"));
    assert.ok(!isEmail("x@y"));
  });
  test("parseFeeFromText", () => {
    assert.equal(parseFeeFromText("can you do ₹14,000?"), 14000);
    assert.equal(parseFeeFromText("15k works"), 15000);
    assert.equal(parseFeeFromText("in 2 weeks"), null);
    assert.equal(parseFeeFromText("17.3 thousand rupees"), 17300);
    assert.equal(parseFeeFromText("2 lakh"), 200000);
  });
  test("stripQuoted removes the quoted thread", () => {
    assert.equal(stripQuoted("Yes, I accept 14000\n\nOn Mon, 1 Dec 2026 Glowleaf wrote:\n> old text"), "Yes, I accept 14000");
  });
});

describe("ruleBasedAnalysis (fallback when Gemini is unavailable)", () => {
  const cases: [string, string, number | null][] = [
    ["Yes, I accept 12000", "ACCEPT", 12000],
    ["Could you do 15000?", "COUNTER", 15000],
    ["Not interested, thanks", "DECLINE", null],
    ["Please stop emailing me", "OPT_OUT", null],
    ["What is the deadline?", "QUESTION", null],
    ["hmm", "UNCLEAR", null],
    // found by the stress test (fallback reader)
    ["Fine, 20500 works.", "ACCEPT", 20500],
    ["Hmm okay, I'll take it.", "ACCEPT", null],
    ["Theek hai, done.", "ACCEPT", null],
    ["👍 accepted", "ACCEPT", null],
    ["ok", "ACCEPT", null],
    ["Vale, acepto 10000.", "ACCEPT", 10000],
    ["I cannot accept INR 17,300.", "COUNTER", 17300],
    ["ok?", "QUESTION", null],
    ["I'd do it for 17.3 thousand rupees.", "COUNTER", 17300],
  ];
  for (const [msg, intent, fee] of cases) {
    test(`"${msg}" -> ${intent}`, () => {
      const a = ruleBasedAnalysis(msg, 12000);
      assert.equal(a.intent, intent);
      if (fee != null) assert.equal(a.fee, fee);
    });
  }
  test("flags exclusivity alongside acceptance", () => {
    const a = ruleBasedAnalysis("I accept 8000 but need 3 months exclusivity", 8000);
    assert.equal(a.intent, "ACCEPT");
    assert.equal(a.rights_requested, true);
  });
});

describe("decide (negotiation rules)", () => {
  const state = (o: Partial<NegotiationState> = {}): NegotiationState => ({
    status: "INVITED", current_offer: 20000, standard_fee: 20000, max_fee: 26000, final_offer_made: false,
    clarification_asked: false, deliverables: "1 reel", rightsApproved: false, ...o,
  });
  const an = (intent: Analysis["intent"], fee: number | null = null, extra: Partial<Analysis> = {}): Analysis =>
    ({ intent, fee, rights_requested: false, rights_detail: null, summary: "", source: "rules", ...extra });

  test("accepting the current offer confirms", () => {
    const d = decide(state(), an("ACCEPT", 20000), "yes");
    assert.equal(d.status, "CONFIRMED");
    assert.equal(d.agreedFee, 20000);
  });
  test("counter within max is proposed, not confirmed", () => {
    const d = decide(state(), an("COUNTER", 24000), "24000?");
    assert.equal(d.status, "NEGOTIATING");
    assert.equal(d.action, "PROPOSE_FEE");
    assert.equal(d.offer, 24000);
  });
  test("accepting an amount we never offered is treated as a counter", () => {
    const d = decide(state(), an("ACCEPT", 25000), "I accept 25000");
    assert.equal(d.action, "PROPOSE_FEE");
    assert.notEqual(d.status, "CONFIRMED");
  });
  test("counter above max: step up, then final offer at max, then decline", () => {
    const d1 = decide(state(), an("COUNTER", 40000), "40000");
    assert.equal(d1.action, "COUNTER_OFFER");
    assert.equal(d1.offer, 23000);
    const d2 = decide(state({ current_offer: d1.offer }), an("COUNTER", 40000), "40000");
    assert.equal(d2.action, "FINAL_OFFER");
    assert.equal(d2.offer, 26000);
    const d3 = decide(state({ current_offer: 26000, final_offer_made: true }), an("COUNTER", 40000), "40000");
    assert.equal(d3.status, "DECLINED");
  });
  test("never offers more than max_fee, whatever the ask", () => {
    let s = state();
    for (let i = 0; i < 10; i++) {
      const d = decide(s, an("COUNTER", 1_000_000), "more");
      assert.ok(d.offer <= 26000);
      s = { ...s, current_offer: d.offer, final_offer_made: d.finalOfferMade };
    }
  });
  test("decline and opt-out", () => {
    assert.equal(decide(state(), an("DECLINE"), "no").status, "DECLINED");
    const d = decide(state(), an("ACCEPT", 20000), "please stop emailing me");
    assert.equal(d.status, "DECLINED");
    assert.equal(d.doNotContact, true);
  });
  test("rights requests escalate unless already approved", () => {
    assert.equal(decide(state(), an("ACCEPT", 20000), "yes with exclusivity").status, "ESCALATED");
    assert.equal(decide(state({ rightsApproved: true }), an("ACCEPT", 20000), "yes with exclusivity").status, "CONFIRMED");
  });
  test("unclear: clarify once, then decline", () => {
    const d1 = decide(state(), an("UNCLEAR"), "hmm");
    assert.equal(d1.action, "CLARIFY");
    assert.equal(decide(state({ clarification_asked: true }), an("UNCLEAR"), "hmm").status, "DECLINED");
  });
  test("questions get an answer and stay open", () => {
    const d = decide(state(), an("QUESTION"), "deadline?");
    assert.equal(d.action, "ANSWER_QUESTION");
    assert.equal(d.status, "NEGOTIATING");
  });
});

describe("AI draft safety check", () => {
  const brief = { name: "A", campaign: "Glow", deliverables: "1 reel", post_deadline: "2030-01-01" };
  test("allows the approved fee", () => assert.ok(draftIsSafe("We can offer INR 14,000.", "PROPOSE_FEE", 14000, brief)));
  test("blocks an unapproved amount", () => assert.ok(!draftIsSafe("We can offer INR 15,500.", "PROPOSE_FEE", 14000, brief)));
  test("blocks rights promises", () => assert.ok(!draftIsSafe("Happy to give exclusivity.", "PROPOSE_FEE", 14000, brief)));
  test("blocks premature confirmation", () => assert.ok(!draftIsSafe("The deal is confirmed!", "PROPOSE_FEE", 14000, brief)));
});

describe("emails and report format", () => {
  test("invite contains campaign, deliverables, deadline, fee and invite ID, never the max fee", () => {
    const body = inviteEmail({ name: "Aisha", campaign: "Winter Glow", deliverables: "1 reel + 2 stories", post_deadline: "2030-01-15", standard_fee: 12000 }, "INR");
    for (const s of ["Winter Glow", "1 reel + 2 stories", "2030-01-15", "12,000"]) assert.ok(body.includes(s), s);
    assert.ok(!body.includes("15,000"));
    assert.match(baseSubject("INV-001", "Winter Glow"), /\[INV-001\]/);
  });
  test("templates never mention another amount than the one given", () => {
    const b = { name: "A", campaign: "Glow", deliverables: "1 reel", post_deadline: "2030-01-01" };
    for (const a of ["COUNTER_OFFER", "FINAL_OFFER", "PROPOSE_FEE", "CONFIRM"] as const) {
      assert.ok(draftIsSafe(actionTemplate(a, b, 14000, "INR"), a, 14000, b), a);
    }
  });
  test("report lines use the exact format and order", () => {
    const lines = reportLines([
      { invite_id: "INV-10", status: "CONFIRMED", replied: true, agreed_fee: 12000 },
      { invite_id: "INV-2", status: "NEGOTIATING", replied: true, agreed_fee: null },
      { invite_id: "INV-1", status: "INVITED", replied: false, agreed_fee: null },
      { invite_id: "INV-3", status: "ESCALATED", replied: true, agreed_fee: null },
    ]);
    assert.deepEqual(lines, ["INV-1 | NO_RESPONSE | -", "INV-2 | DECLINED | -", "INV-3 | ESCALATED | -", "INV-10 | CONFIRMED | 12000"]);
  });
  test("mid-conversation at report time counts as DECLINED", () => {
    assert.equal(reportStatus("NEGOTIATING", true), "DECLINED");
    assert.equal(reportStatus("INVITED", false), "NO_RESPONSE");
  });
});
