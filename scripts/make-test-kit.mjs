// Generates the Excel test kit in test-kit/. Run: node scripts/make-test-kit.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { workbook, validWorkbook, CREATOR_HEADER, INVITATION_HEADER, futureDate } from "../tests/helpers/workbook.mjs";
import { SCENARIOS, MANAGER_1, creatorEmail } from "../tests/helpers/scenarios.mjs";

const dir = new URL("../test-kit/", import.meta.url);
mkdirSync(dir, { recursive: true });
const save = (name, buf) => { writeFileSync(new URL(name, dir), buf); console.log("wrote test-kit/" + name); };
const D = futureDate(21);
const ce = (n) => `chalolahari+${n}@gmail.com`;

// 01: the live acceptance run (11 creators, 2 managers, 2 campaigns)
save("01-live-run.xlsx", validWorkbook(
  SCENARIOS.map((s, i) => ({ creator_id: `CR-${String(i + 1).padStart(3, "0")}`, name: s.name, email: creatorEmail(s), niche: "skincare", standard_fee: s.std, max_fee: s.max })),
  SCENARIOS.map((s, i) => ({ invite_id: s.id, creator_id: `CR-${String(i + 1).padStart(3, "0")}`, campaign: s.campaign, deliverables: "1 Instagram reel + 2 stories", post_deadline: D, manager_email: s.manager })),
));

const okCreator = (id, n) => [id, n, ce(n.toLowerCase()), "skincare", 10000, 12000];
const okInvite = (id, cid) => [id, cid, "Winter Glow Serum", "1 reel", D, MANAGER_1];

save("02-missing-invitations-sheet.xlsx", workbook({ Creators: [CREATOR_HEADER, okCreator("V-1", "Zara")], Notes: [["nothing here"]] }));
save("03-missing-columns.xlsx", workbook({
  Creators: [CREATOR_HEADER.filter((c) => c !== "max_fee" && c !== "email"), ["V-1", "Zara", "skincare", 10000]],
  Invitations: [INVITATION_HEADER.filter((c) => c !== "post_deadline"), ["VI-1", "V-1", "Glow", "1 reel", MANAGER_1]],
}));
save("04-empty-and-bad-values.xlsx", workbook({
  Creators: [CREATOR_HEADER,
    ["V-1", "", ce("a"), "skincare", 10000, 12000],               // empty name
    ["V-2", "Yuvi", "yuvi-at-gmail", "skincare", 10000, 12000],   // bad email
    ["V-3", "Xena", ce("x"), "skincare", "ten thousand", 12000],  // non-numeric fee
    ["V-4", "Wren", ce("w"), "skincare", -500, 12000],            // negative fee
    ["V-5", "Vik", ce("v"), "skincare", 15000, 9000]],            // max below standard
  Invitations: [INVITATION_HEADER, ...["V-1", "V-2", "V-3", "V-4", "V-5"].map((c, i) => okInvite(`VI-${i + 1}`, c)), ["VI-6", "V-1", "", "1 reel", D, MANAGER_1]],
}));
save("05-duplicates-and-unknown-creator.xlsx", workbook({
  Creators: [CREATOR_HEADER, okCreator("V-1", "Zara"), okCreator("V-1", "Zoe")],
  Invitations: [INVITATION_HEADER, okInvite("VI-1", "V-1"), okInvite("VI-1", "V-1"), okInvite("VI-2", "V-404")],
}));
save("06-bad-dates.xlsx", workbook({
  Creators: [CREATOR_HEADER, okCreator("V-1", "Zara")],
  Invitations: [INVITATION_HEADER,
    ["VI-1", "V-1", "Glow", "1 reel", "2024-01-10", MANAGER_1],   // in the past
    ["VI-2", "V-1", "Glow", "1 reel", "31/02/2030", MANAGER_1],   // impossible date
    ["VI-3", "V-1", "Glow", "1 reel", "next Friday", MANAGER_1]], // text
}));
save("07-not-really-excel.xlsx", Buffer.from("This is a text file renamed to .xlsx\n"));
save("08-empty-sheets.xlsx", workbook({ Creators: [CREATOR_HEADER], Invitations: [INVITATION_HEADER] }));
save("09-bad-manager-email.xlsx", workbook({
  Creators: [CREATOR_HEADER, okCreator("V-1", "Zara")],
  Invitations: [INVITATION_HEADER, ["VI-1", "V-1", "Glow", "1 reel", D, "manager-at-glowleaf"]],
}));
// 10: valid but unusual formats: unnamed sheets (Sheet1/Sheet2), rupee symbols and commas, DD/MM/YYYY, blank rows
const [y, m, d] = D.split("-");
save("10-valid-unusual-formats.xlsx", workbook({
  Sheet1: [CREATOR_HEADER, ["EF-C1", "Uma", ce("uma"), "skincare", "₹9,000", "Rs. 11,000"], [], ["EF-C2", "Om", ce("om"), "haircare", "7,500", "INR 8,500"]],
  Sheet2: [INVITATION_HEADER, ["EF-001", "EF-C1", "Spring Bloom Mist", "2 stories", `${d}/${m}/${y}`, MANAGER_1], [], ["EF-002", "EF-C2", "Spring Bloom Mist", "1 reel", D, MANAGER_1]],
}));
