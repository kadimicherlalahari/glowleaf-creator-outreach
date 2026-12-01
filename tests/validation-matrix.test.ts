// VALIDATION MATRIX: every way an uploaded workbook can be wrong (and a few unusual-but-valid ones).
// Each case changes one thing in an otherwise valid file and checks the exact error the manager will see.
// Run: npm run test:unit
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { validateWorkbook } from "../src/lib/validate";
import { workbook, CREATOR_HEADER, INVITATION_HEADER, futureDate } from "./helpers/workbook.mjs";

const D = futureDate(30);
const C = ["C1", "Asha", "asha@example.com", "skincare", 10000, 12000];
const I = ["INV-1", "C1", "Glow", "1 reel", D, "mgr@example.com"];
const set = (row: unknown[], header: string[], col: string, v: unknown) => row.map((x, i) => (header[i] === col ? v : x));
const run = (creators: unknown[][], invitations: unknown[][], names = ["Creators", "Invitations"], headers = [CREATOR_HEADER, INVITATION_HEADER]) =>
  validateWorkbook(workbook({ [names[0]]: [headers[0], ...creators], [names[1]]: [headers[1], ...invitations] }));

type Case = [string, () => ReturnType<typeof validateWorkbook>, RegExp | null];
const cases: Case[] = [
  // ---- valid variations
  ["baseline file", () => run([C], [I]), null],
  ["sheet names in other case", () => run([C], [I], ["CREATORS", "invitations"]), null],
  ["unnamed sheets in the right order", () => run([C], [I], ["Sheet1", "Sheet2"]), null],
  ["columns in a different order", () => run([[...C].reverse()], [[...I].reverse()], undefined, [[...CREATOR_HEADER].reverse(), [...INVITATION_HEADER].reverse()]), null],
  ["header with spaces and capitals", () => run([C], [I], undefined, [CREATOR_HEADER.map((h) => ` ${h.toUpperCase()} `), INVITATION_HEADER]), null],
  ["extra unknown columns", () => run([[...C, "x"]], [[...I, "y"]], undefined, [[...CREATOR_HEADER, "notes"], [...INVITATION_HEADER, "comments"]]), null],
  ["fee with ₹ and commas", () => run([set(C, CREATOR_HEADER, "standard_fee", "₹10,000")], [I]), null],
  ["fee with Rs. prefix", () => run([set(C, CREATOR_HEADER, "max_fee", "Rs. 12,000")], [I]), null],
  ["fee with INR prefix", () => run([set(C, CREATOR_HEADER, "max_fee", "INR 12000")], [I]), null],
  ["max equal to standard", () => run([set(C, CREATOR_HEADER, "max_fee", 10000)], [I]), null],
  ["deadline as DD/MM/YYYY", () => run([C], [set(I, INVITATION_HEADER, "post_deadline", D.split("-").reverse().join("/"))]), null],
  ["deadline as DD-MM-YYYY", () => run([C], [set(I, INVITATION_HEADER, "post_deadline", D.split("-").reverse().join("-"))]), null],
  ["deadline today", () => run([C], [set(I, INVITATION_HEADER, "post_deadline", new Date().toISOString().slice(0, 10))]), null],
  ["blank rows between data", () => run([C, [null, null, null, null, null, null]], [[null, null, null, null, null, null], I]), null],
  ["one creator, several invitations", () => run([C], [I, set(I, INVITATION_HEADER, "invite_id", "INV-2")]), null],
  ["email with plus alias and capitals", () => run([set(C, CREATOR_HEADER, "email", "Asha+Glow@Example.COM")], [I]), null],
  // ---- invalid
  ["missing Creators sheet", () => validateWorkbook(workbook({ Invitations: [INVITATION_HEADER, I], Other: [["x"]] })), /Sheet "Creators" is missing/],
  ["missing Invitations sheet", () => validateWorkbook(workbook({ Creators: [CREATOR_HEADER, C], Other: [["x"]] })), /Sheet "Invitations" is missing/],
  ["Creators sheet has no rows", () => run([], [I]), /Creators" has no data rows/],
  ["Invitations sheet has no rows", () => run([C], []), /Invitations" has no data rows/],
  ...CREATOR_HEADER.map((col): Case => [`Creators column ${col} missing`, () => run([C.filter((_, i) => CREATOR_HEADER[i] !== col)], [I], undefined, [CREATOR_HEADER.filter((h) => h !== col), INVITATION_HEADER]), new RegExp(`Missing required column\\(s\\): ${col}`)]),
  ...INVITATION_HEADER.map((col): Case => [`Invitations column ${col} missing`, () => run([C], [I.filter((_, i) => INVITATION_HEADER[i] !== col)], undefined, [CREATOR_HEADER, INVITATION_HEADER.filter((h) => h !== col)]), new RegExp(`Missing required column\\(s\\): ${col}`)]),
  ...CREATOR_HEADER.map((col): Case => [`Creators ${col} empty`, () => run([set(C, CREATOR_HEADER, col, "")], [I]), new RegExp(`${col} is empty`)]),
  ...INVITATION_HEADER.map((col): Case => [`Invitations ${col} empty`, () => run([C], [set(I, INVITATION_HEADER, col, " ")]), new RegExp(`${col} is empty`)]),
  ["creator email without @", () => run([set(C, CREATOR_HEADER, "email", "asha.example.com")], [I]), /email "asha.example.com" is not a valid email/],
  ["creator email without domain ending", () => run([set(C, CREATOR_HEADER, "email", "asha@example")], [I]), /not a valid email/],
  ["creator email with space", () => run([set(C, CREATOR_HEADER, "email", "as ha@example.com")], [I]), /not a valid email/],
  ["manager email invalid", () => run([C], [set(I, INVITATION_HEADER, "manager_email", "boss@")]), /manager_email "boss@"/],
  ["standard fee is text", () => run([set(C, CREATOR_HEADER, "standard_fee", "ten thousand")], [I]), /standard_fee "ten thousand" must be a positive number/],
  ["standard fee zero", () => run([set(C, CREATOR_HEADER, "standard_fee", 0)], [I]), /standard_fee "0" must be a positive number/],
  ["standard fee negative", () => run([set(C, CREATOR_HEADER, "standard_fee", -100)], [I]), /must be a positive number/],
  ["max fee is text", () => run([set(C, CREATOR_HEADER, "max_fee", "lots")], [I]), /max_fee "lots" must be a positive number/],
  ["max fee below standard", () => run([set(C, CREATOR_HEADER, "max_fee", 9000)], [I]), /max_fee \(9000\) must be greater than or equal to standard_fee \(10000\)/],
  ["fee with two decimal points", () => run([set(C, CREATOR_HEADER, "standard_fee", "10.000.5")], [I]), /must be a positive number/],
  ["duplicate creator_id", () => run([C, set(C, CREATOR_HEADER, "name", "Other")], [I]), /creator_id "C1" is duplicated/],
  ["duplicate invite_id", () => run([C], [I, I]), /invite_id "INV-1" is duplicated/],
  ["invitation for unknown creator", () => run([C], [set(I, INVITATION_HEADER, "creator_id", "C404")]), /"C404" does not exist in the Creators sheet/],
  ["creator_id with spaces", () => run([set(C, CREATOR_HEADER, "creator_id", "C 1")], [set(I, INVITATION_HEADER, "creator_id", "C 1")]), /creator_id "C 1" is invalid/],
  ["invite_id with symbols", () => run([C], [set(I, INVITATION_HEADER, "invite_id", "INV#1")]), /invite_id "INV#1" is invalid/],
  ["invite_id too long", () => run([C], [set(I, INVITATION_HEADER, "invite_id", "X".repeat(60))]), /is invalid/],
  ["deadline in the past", () => run([C], [set(I, INVITATION_HEADER, "post_deadline", "2020-05-01")]), /post_deadline 2020-05-01 is in the past/],
  ["deadline 31 February", () => run([C], [set(I, INVITATION_HEADER, "post_deadline", "2030-02-31")]), /is not a valid date/],
  ["deadline as words", () => run([C], [set(I, INVITATION_HEADER, "post_deadline", "next Friday")]), /"next Friday" is not a valid date/],
  ["deadline in US order MM/DD/YYYY that is impossible", () => run([C], [set(I, INVITATION_HEADER, "post_deadline", "12/31/2030")]), /is not a valid date/],
  ["deadline year out of range", () => run([C], [set(I, INVITATION_HEADER, "post_deadline", "3030-01-01")]), /is not a valid date/],
  ["text file renamed to .xlsx", () => validateWorkbook(Buffer.from("creator_id,name\nC1,A")), /not a valid Excel workbook/],
  ["empty file", () => validateWorkbook(Buffer.alloc(0)), /not a valid Excel workbook/],
  ["PDF renamed to .xlsx", () => validateWorkbook(Buffer.from("%PDF-1.7\n...")), /not a valid Excel workbook/],
];

describe("validation matrix", () => {
  for (const [name, fn, expected] of cases) {
    test(name, () => {
      const r = fn();
      const msg = r.errors.map((e) => `${e.sheet}${e.row ? ` row ${e.row}` : ""}: ${e.message}`).join(" | ");
      if (expected) {
        assert.equal(r.ok, false, `should be rejected`);
        assert.match(msg, expected);
      } else {
        assert.equal(r.ok, true, msg);
      }
    });
  }
  test("errors name the exact sheet and row", () => {
    const r = run([C, set(C, CREATOR_HEADER, "creator_id", "C2"), set(set(C, CREATOR_HEADER, "creator_id", "C3"), CREATOR_HEADER, "email", "bad")], [I]);
    assert.deepEqual(r.errors.map((e) => [e.sheet, e.row, e.column]), [["Creators", 4, "email"]]);
  });
  test("every problem in a file is reported at once, not just the first", () => {
    const r = run([set(set(C, CREATOR_HEADER, "email", "bad"), CREATOR_HEADER, "max_fee", 1)], [set(set(I, INVITATION_HEADER, "post_deadline", "2001-01-01"), INVITATION_HEADER, "manager_email", "x")]);
    assert.ok(r.errors.length >= 4, String(r.errors.length));
  });
});
