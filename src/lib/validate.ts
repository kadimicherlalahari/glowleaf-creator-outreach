// Parses and validates the uploaded workbook with SheetJS. Pure (no DB) so it is easy to test.
import * as XLSX from "xlsx";

export const CREATOR_COLUMNS = ["creator_id", "name", "email", "niche", "standard_fee", "max_fee"] as const;
export const INVITATION_COLUMNS = ["invite_id", "creator_id", "campaign", "deliverables", "post_deadline", "manager_email"] as const;

export type ValidationError = { sheet: string; row?: number; column?: string; message: string };

export type CreatorRow = {
  creator_id: string; name: string; email: string; niche: string; standard_fee: number; max_fee: number;
};
export type InvitationRow = {
  invite_id: string; creator_id: string; campaign: string; deliverables: string;
  post_deadline: string; // YYYY-MM-DD
  manager_email: string;
};

export type ValidationResult = {
  ok: boolean;
  errors: ValidationError[];
  creators: CreatorRow[];
  invitations: InvitationRow[];
  managerEmails: string[]; // valid manager emails found, used to request corrections
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/;

export const isEmail = (s: string) => EMAIL_RE.test(s.trim());

/** Mailbox identity for matching: Gmail ignores dots and "+tags", so a+x@gmail.com is a@gmail.com. */
export function mailboxKey(email: string) {
  const [local = "", domain = ""] = email.trim().toLowerCase().split("@");
  if (domain === "gmail.com" || domain === "googlemail.com") return `${local.split("+")[0].replace(/\./g, "")}@gmail.com`;
  return `${local}@${domain}`;
}

type RawRow = { row: number; values: Record<string, unknown> };

function readSheet(
  wb: XLSX.WorkBook,
  name: string,
  position: number,
  columns: readonly string[],
  errors: ValidationError[],
): RawRow[] | null {
  const norm = (s: string) => s.trim().toLowerCase();
  let sheetName = wb.SheetNames.find((n) => norm(n) === norm(name));
  // Fall back to the sheet's position (Sheet 1 / Sheet 2) if it was not renamed.
  if (!sheetName && wb.SheetNames[position] && !wb.SheetNames.some((n) => ["creators", "invitations"].includes(norm(n)))) {
    sheetName = wb.SheetNames[position];
  }
  if (!sheetName) {
    errors.push({ sheet: name, message: `Sheet "${name}" is missing.` });
    return null;
  }
  const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sheetName], { header: 1, raw: true, defval: null, blankrows: true });
  const header = (rows[0] ?? []).map((h) => (h == null ? "" : norm(String(h))));
  const missing = columns.filter((c) => !header.includes(c));
  if (missing.length) {
    errors.push({ sheet: name, row: 1, message: `Missing required column(s): ${missing.join(", ")}.` });
    return null;
  }
  const out: RawRow[] = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i] ?? [];
    if (r.every((v) => v == null || String(v).trim() === "")) continue; // skip blank rows
    const values: Record<string, unknown> = {};
    for (const c of columns) values[c] = r[header.indexOf(c)];
    out.push({ row: i + 1, values });
  }
  if (!out.length) errors.push({ sheet: name, message: `Sheet "${name}" has no data rows.` });
  return out;
}

const text = (v: unknown) => (v == null ? "" : String(v).trim());

function parseFee(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = text(v).replace(/[,\s]/g, "").replace(/^(₹|rs\.?|inr|\$)/i, "");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}

function validYmd(y: number, m: number, d: number) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return y >= 2000 && y <= 2100 && dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
const pad = (n: number) => String(n).padStart(2, "0");

/** Returns YYYY-MM-DD or null. Accepts Excel date cells, YYYY-MM-DD, and DD/MM/YYYY or DD-MM-YYYY. */
export function parseDate(v: unknown): string | null {
  if (typeof v === "number") {
    const p = XLSX.SSF.parse_date_code(v);
    if (!p || !validYmd(p.y, p.m, p.d)) return null;
    return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
  }
  const s = text(v);
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return validYmd(+m[1], +m[2], +m[3]) ? `${m[1]}-${pad(+m[2])}-${pad(+m[3])}` : null;
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (m) return validYmd(+m[3], +m[2], +m[1]) ? `${m[3]}-${pad(+m[2])}-${pad(+m[1])}` : null;
  return null;
}

/** Collects manager emails even from a broken Invitations sheet, so someone can be asked to fix the file. */
function harvestManagers(wb: XLSX.WorkBook, out: Set<string>) {
  for (const name of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, raw: true, defval: null });
    const col = (rows[0] ?? []).findIndex((h) => h != null && String(h).trim().toLowerCase() === "manager_email");
    if (col < 0) continue;
    for (const r of rows.slice(1)) {
      const v = text(r?.[col]).toLowerCase();
      if (v && isEmail(v)) out.add(v);
    }
  }
}

export function validateWorkbook(buffer: ArrayBuffer | Buffer, today = new Date()): ValidationResult {
  const errors: ValidationError[] = [];
  const creators: CreatorRow[] = [];
  const invitations: InvitationRow[] = [];
  const managerEmails = new Set<string>();

  // Real .xlsx files are zip archives ("PK"), old .xls files are OLE documents. Anything else is not Excel.
  const head = Buffer.from(buffer as ArrayBuffer).subarray(0, 4).toString("hex");
  const notExcel = { ok: false, errors: [{ sheet: "File", message: "The file is not a valid Excel workbook (.xlsx or .xls). Save it from Excel or Google Sheets and upload again." }], creators, invitations, managerEmails: [] };
  if (head !== "504b0304" && head !== "d0cf11e0") return notExcel;
  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(buffer, { type: "buffer", cellDates: false });
  } catch {
    return notExcel;
  }
  harvestManagers(wb, managerEmails);

  const cRows = readSheet(wb, "Creators", 0, CREATOR_COLUMNS, errors);
  const iRows = readSheet(wb, "Invitations", 1, INVITATION_COLUMNS, errors);

  // ---- Creators
  const creatorIds = new Set<string>();
  for (const { row, values } of cRows ?? []) {
    const e = (column: string, message: string) => errors.push({ sheet: "Creators", row, column, message });
    let rowOk = true;
    for (const c of CREATOR_COLUMNS) if (!text(values[c])) { e(c, `${c} is empty.`); rowOk = false; }

    const id = text(values.creator_id);
    if (id && !ID_RE.test(id)) { e("creator_id", `creator_id "${id}" is invalid (letters, numbers, - and _ only).`); rowOk = false; }
    if (id && creatorIds.has(id)) { e("creator_id", `creator_id "${id}" is duplicated.`); rowOk = false; }
    if (id) creatorIds.add(id);

    const email = text(values.email);
    if (email && !isEmail(email)) { e("email", `email "${email}" is not a valid email address.`); rowOk = false; }

    const std = text(values.standard_fee) ? parseFee(values.standard_fee) : null;
    const max = text(values.max_fee) ? parseFee(values.max_fee) : null;
    if (text(values.standard_fee) && (std == null || std <= 0)) { e("standard_fee", `standard_fee "${text(values.standard_fee)}" must be a positive number.`); rowOk = false; }
    if (text(values.max_fee) && (max == null || max <= 0)) { e("max_fee", `max_fee "${text(values.max_fee)}" must be a positive number.`); rowOk = false; }
    if (std != null && max != null && std > 0 && max > 0 && max < std) { e("max_fee", `max_fee (${max}) must be greater than or equal to standard_fee (${std}).`); rowOk = false; }

    if (rowOk) creators.push({ creator_id: id, name: text(values.name), email: email.toLowerCase(), niche: text(values.niche), standard_fee: std!, max_fee: max! });
  }

  // ---- Invitations
  const inviteIds = new Set<string>();
  const todayYmd = today.toISOString().slice(0, 10);
  for (const { row, values } of iRows ?? []) {
    const e = (column: string, message: string) => errors.push({ sheet: "Invitations", row, column, message });
    let rowOk = true;
    for (const c of INVITATION_COLUMNS) if (!text(values[c])) { e(c, `${c} is empty.`); rowOk = false; }

    const inv = text(values.invite_id);
    if (inv && !ID_RE.test(inv)) { e("invite_id", `invite_id "${inv}" is invalid (letters, numbers, - and _ only).`); rowOk = false; }
    if (inv && inviteIds.has(inv)) { e("invite_id", `invite_id "${inv}" is duplicated.`); rowOk = false; }
    if (inv) inviteIds.add(inv);

    const cid = text(values.creator_id);
    if (cid && cRows && !creatorIds.has(cid)) { e("creator_id", `creator_id "${cid}" does not exist in the Creators sheet.`); rowOk = false; }

    const mgr = text(values.manager_email);
    if (mgr && !isEmail(mgr)) { e("manager_email", `manager_email "${mgr}" is not a valid email address.`); rowOk = false; }
    else if (mgr) managerEmails.add(mgr.toLowerCase());

    let deadline: string | null = null;
    if (text(values.post_deadline)) {
      deadline = parseDate(values.post_deadline);
      if (!deadline) { e("post_deadline", `post_deadline "${text(values.post_deadline)}" is not a valid date (use YYYY-MM-DD or DD/MM/YYYY).`); rowOk = false; }
      else if (deadline < todayYmd) { e("post_deadline", `post_deadline ${deadline} is in the past.`); rowOk = false; }
    }

    if (rowOk) invitations.push({
      invite_id: inv, creator_id: cid, campaign: text(values.campaign), deliverables: text(values.deliverables),
      post_deadline: deadline!, manager_email: mgr.toLowerCase(),
    });
  }

  return { ok: errors.length === 0, errors, creators, invitations, managerEmails: [...managerEmails] };
}
