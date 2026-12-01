// Builds .xlsx files in memory for tests and the test kit.
import * as XLSX from "xlsx";

export const CREATOR_HEADER = ["creator_id", "name", "email", "niche", "standard_fee", "max_fee"];
export const INVITATION_HEADER = ["invite_id", "creator_id", "campaign", "deliverables", "post_deadline", "manager_email"];

/** sheets: { Creators: [[...header], [...row]], Invitations: [...] } */
export function workbook(sheets) {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
}

export const futureDate = (days = 30) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

/** A valid workbook from simple creator/invitation objects. */
export function validWorkbook(creators, invitations) {
  return workbook({
    Creators: [CREATOR_HEADER, ...creators.map((c) => CREATOR_HEADER.map((h) => c[h]))],
    Invitations: [INVITATION_HEADER, ...invitations.map((i) => INVITATION_HEADER.map((h) => i[h]))],
  });
}
