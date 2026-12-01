// Generates sample workbooks in test-data/: one valid file and several invalid ones.
import * as XLSX from "xlsx";
import * as fs from "node:fs";
XLSX.set_fs(fs);

fs.mkdirSync("test-data", { recursive: true });
const future = (days) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);

const creators = [
  ["creator_id", "name", "email", "niche", "standard_fee", "max_fee"],
  ["CR-001", "Aisha Rao", "aisha@example.com", "Skincare", 12000, 15000],
  ["CR-002", "Ben Thomas", "ben@example.com", "Wellness", 8000, 10000],
  ["CR-003", "Chitra Iyer", "chitra@example.com", "Beauty", 20000, 26000],
  ["CR-004", "Dev Malhotra", "dev@example.com", "Lifestyle", 5000, 6000],
  ["CR-005", "Esha Kapoor", "esha@example.com", "Skincare", 15000, 18000],
  ["CR-006", "Farhan Ali", "farhan@example.com", "Fitness", 9000, 9000],
];
const invitations = [
  ["invite_id", "creator_id", "campaign", "deliverables", "post_deadline", "manager_email"],
  ["INV-001", "CR-001", "Winter Glow Serum", "1 Instagram Reel + 2 Stories", future(14), "manager@example.com"],
  ["INV-002", "CR-002", "Winter Glow Serum", "1 Instagram Reel", future(14), "manager@example.com"],
  ["INV-003", "CR-003", "Hydra Night Cream", "1 YouTube integration (60s)", future(21), "manager@example.com"],
  ["INV-004", "CR-004", "Hydra Night Cream", "3 Instagram Stories", future(10), "manager@example.com"],
  ["INV-005", "CR-005", "Winter Glow Serum", "1 Reel + 1 static post", future(14), "manager@example.com"],
  ["INV-006", "CR-006", "Hydra Night Cream", "1 Instagram Reel", future(10), "manager@example.com"],
];

function write(name, c, i, extra) {
  const wb = XLSX.utils.book_new();
  if (c) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(c), "Creators");
  if (i) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(i), "Invitations");
  if (extra) extra(wb);
  XLSX.writeFile(wb, `test-data/${name}.xlsx`);
  console.log(`test-data/${name}.xlsx`);
}
const clone = (a) => a.map((r) => [...r]);

write("valid", creators, invitations);

// Every row-level problem in one file
const c2 = clone(creators), i2 = clone(invitations);
c2[2][2] = "ben-at-example";          // bad email
c2[3][5] = 15000;                     // max_fee < standard_fee (20000)
c2[4][4] = "five thousand";           // fee not a number
c2[5][1] = "";                        // empty name
c2[6][0] = "CR-001";                  // duplicate creator id
i2[2][0] = "INV-001";                 // duplicate invite id
i2[3][1] = "CR-999";                  // unknown creator
i2[4][4] = "31/02/2027";              // impossible date
i2[5][5] = "manager@";                // bad manager email
i2[6][3] = "";                        // empty deliverables
write("invalid-rows", c2, i2);

write("invalid-missing-sheet", creators, null);
write("invalid-missing-column", creators.map((r) => r.filter((_, k) => k !== 5)), invitations);
