// Gmail API over OAuth: sends every email from the connected account and reads creator replies.
import "server-only";
import { config } from "./config";
import { sql, getSetting, setSetting, logEvent } from "./db";
import { ingestInbound } from "./negotiation";
import { mailboxKey } from "./validate";

const SCOPES = ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.send"];
export const redirectUri = () => `${config.appUrl}/api/auth/google/callback`;

export function authUrl(state: string) {
  const p = new URLSearchParams({
    client_id: config.googleClientId ?? "",
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
}

type Token = { access_token: string; refresh_token?: string; expires_in?: number; scope?: string };

async function tokenRequest(params: Record<string, string>): Promise<Token> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: config.googleClientId ?? "", client_secret: config.googleClientSecret ?? "", ...params }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(`Google token error: ${j.error_description ?? j.error ?? res.status}`);
  return j;
}

export async function exchangeCode(code: string) {
  const t = await tokenRequest({ code, grant_type: "authorization_code", redirect_uri: redirectUri() });
  if (!t.refresh_token) throw new Error("Google did not return a refresh token. Remove the app's access in your Google account and connect again.");
  const missing = SCOPES.filter((s) => !(t.scope ?? "").split(" ").includes(s));
  if (missing.length) throw new Error("Please tick both Gmail permissions (read and send) on the Google screen and try again.");
  const profile = await gmailFetch(t.access_token, "profile");
  await setSetting("gmail_refresh_token", t.refresh_token);
  await setSetting("gmail_email", profile.emailAddress);
  cached = null;
  await logEvent(`Gmail connected: ${profile.emailAddress} (sending and reading replies).`);
  return profile.emailAddress as string;
}

let cached: { token: string; exp: number } | null = null;

/** Short-lived access token from the stored refresh token (cached until shortly before expiry). */
async function accessToken() {
  if (cached && cached.exp > Date.now() + 60_000) return cached.token;
  const refresh = await getSetting("gmail_refresh_token");
  if (!refresh) throw new Error("Gmail is not connected");
  const t = await tokenRequest({ refresh_token: refresh, grant_type: "refresh_token" });
  cached = { token: t.access_token, exp: Date.now() + (t.expires_in ?? 3600) * 1000 };
  return t.access_token;
}

/** Gmail's "slow down" / "sending limit reached" errors (sent as 403 or 429). */
export function isGmailLimit(message: string) {
  return /rateLimitExceeded|userRateLimitExceeded|dailyLimitExceeded|quotaExceeded|sending limit|rate limit|limit exceeded|RESOURCE_EXHAUSTED/i.test(message);
}

class GmailError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

async function gmailFetch(token: string, path: string, init?: RequestInit) {
  const res = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!res.ok) throw new GmailError(`Gmail API ${res.status}: ${(await res.text()).slice(0, 500)}`, res.status);
  return res.json();
}

/**
 * While the Google OAuth app is in "Testing" mode, Google revokes the connection 7 days after it was made.
 * connectedAt / expiresAt let the dashboard warn before that happens.
 */
export async function gmailStatus() {
  const [row] = await sql`select value, updated_at from settings where key = 'gmail_refresh_token'`;
  const connected = !!row?.value;
  const connectedAt = connected ? new Date(row.updated_at).toISOString() : null;
  const expiresAt = connectedAt ? new Date(new Date(connectedAt).getTime() + 7 * 24 * 3600_000).toISOString() : null;
  return { connected, email: await getSetting("gmail_email"), connectedAt, expiresAt };
}

// ---------------- Sending ----------------

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const b64url = (s: string) => b64(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const encodeHeader = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const clean = (s: string) => s.replace(/[\r\n]+/g, " ").trim(); // no header injection

export type GmailSend = {
  to: string; cc?: string[]; subject: string; body: string; html?: string | null;
  threadId?: string | null; inReplyTo?: string | null; references?: string[];
};

export type SendOutcome = { ok: true; id: string; threadId: string; messageId: string | null } | { ok: false; error: string; permanent: boolean };

export async function sendViaGmail(m: GmailSend): Promise<SendOutcome> {
  try {
    const token = await accessToken();
    const from = (await getSetting("gmail_email")) ?? "";
    const refs = [...new Set((m.references ?? []).filter(Boolean))];
    const headers = [
      `From: ${encodeHeader(config.brand)} <${from}>`,
      `To: ${clean(m.to)}`,
      ...(m.cc?.length ? [`Cc: ${m.cc.map(clean).join(", ")}`] : []),
      `Subject: ${encodeHeader(clean(m.subject))}`,
      ...(m.inReplyTo ? [`In-Reply-To: ${clean(m.inReplyTo)}`] : []),
      ...(refs.length ? [`References: ${refs.map(clean).join(" ")}`] : []),
      "MIME-Version: 1.0",
    ];
    const part = (type: string, content: string) =>
      `Content-Type: ${type}; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(content).replace(/(.{76})/g, "$1\r\n")}`;
    let raw: string;
    if (m.html) {
      // Plain text first (what text-only readers and scripts see), formatted HTML second.
      const boundary = `glowleaf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      raw = `${headers.join("\r\n")}\r\nContent-Type: multipart/alternative; boundary="${boundary}"\r\n\r\n` +
        `--${boundary}\r\n${part("text/plain", m.body)}\r\n--${boundary}\r\n${part("text/html", m.html)}\r\n--${boundary}--`;
    } else {
      raw = `${headers.join("\r\n")}\r\n${part("text/plain", m.body)}`;
    }
    const sent = await gmailFetch(token, "messages/send", {
      method: "POST",
      body: JSON.stringify({ raw: b64url(raw), ...(m.threadId ? { threadId: m.threadId } : {}) }),
    });
    // Read back the Message-ID Gmail assigned, so later emails can reference it (keeps the chain threaded).
    let messageId: string | null = null;
    try {
      const meta = await gmailFetch(token, `messages/${sent.id}?format=metadata&metadataHeaders=Message-ID`);
      messageId = meta.payload?.headers?.find((h: { name: string }) => h.name.toLowerCase() === "message-id")?.value ?? null;
    } catch { /* threading still works through threadId */ }
    return { ok: true, id: sent.id, threadId: sent.threadId, messageId };
  } catch (err) {
    const status = err instanceof GmailError ? err.status : 0;
    // 400/403/404 won't succeed on retry; 401 (token), 429 and 5xx might. Gmail also reports its
    // rate and sending limits as 403, and those do clear with time, so they are retried with backoff.
    const permanent = [400, 403, 404].includes(status) && !isGmailLimit((err as Error).message);
    return { ok: false, error: (err as Error).message, permanent };
  }
}

// ---------------- Reading ----------------

type Part = { mimeType?: string; body?: { data?: string }; parts?: Part[] };
const decode = (d: string) => Buffer.from(d.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");

function extractText(p: Part): string | null {
  if (p.mimeType === "text/plain" && p.body?.data) return decode(p.body.data);
  for (const c of p.parts ?? []) {
    const t = extractText(c);
    if (t) return t;
  }
  if (p.mimeType === "text/html" && p.body?.data) {
    return decode(p.body.data).replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n").replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
  }
  return null;
}

/** Checks the inbox for new mail from creators in running campaigns and stores it. */
export async function pollGmail() {
  if (!(await getSetting("gmail_refresh_token"))) return { checked: 0, stored: 0, skipped: "Gmail not connected" };
  const creators = await sql`
    select distinct c.email from creators c join batches b on b.id = c.batch_id where b.status = 'ACTIVE'`;
  if (!creators.length) return { checked: 0, stored: 0, skipped: "no active campaign" };

  let token: string;
  try {
    token = await accessToken();
  } catch (err) {
    await logEvent(`Gmail token refresh failed (reconnect Gmail): ${(err as Error).message}`, { level: "error" });
    return { checked: 0, stored: 0, skipped: "token error" };
  }

  // Only messages from creators' addresses; split into chunks to keep the search query short.
  // Search by mailbox: Gmail "+alias" replies come from the base address.
  const emails = [...new Set(creators.map((c) => mailboxKey(String(c.email))))];
  const ids: string[] = [];
  for (let i = 0; i < emails.length; i += 40) {
    const q = `in:inbox newer_than:3d {${emails.slice(i, i + 40).map((e) => `from:${e}`).join(" ")}}`;
    // Newest first. Keep paging while pages still contain unseen messages (busy runs get many replies a minute).
    let pageToken: string | undefined;
    for (let page = 0; page < 10; page++) {
      const list = await gmailFetch(token, `messages?${new URLSearchParams({ q, maxResults: "100", ...(pageToken ? { pageToken } : {}) })}`);
      const pageIds: string[] = (list.messages ?? []).map((m: { id: string }) => m.id);
      ids.push(...pageIds);
      if (!list.nextPageToken || !pageIds.length) break;
      const seen = await sql`select count(*)::int n from emails where gmail_message_id in ${sql(pageIds)}`;
      if (seen[0].n === pageIds.length) break; // everything older has been stored already
      pageToken = list.nextPageToken;
    }
  }
  if (!ids.length) return { checked: 0, stored: 0 };

  // Skip messages already stored (the same message is seen on every poll).
  const known = new Set((await sql`select gmail_message_id from emails where gmail_message_id in ${sql(ids)}`).map((r) => r.gmail_message_id));
  let stored = 0;
  const ownKey = mailboxKey((await getSetting("gmail_email")) ?? "");
  for (const id of ids.filter((i) => !known.has(i))) {
    const msg = await gmailFetch(token, `messages/${id}?format=full`);
    const header = (n: string) => msg.payload?.headers?.find((h: { name: string }) => h.name.toLowerCase() === n)?.value ?? "";
    const fromRaw = header("from");
    const from = (fromRaw.match(/<([^>]+)>/)?.[1] ?? fromRaw).trim();
    // Never treat the app's own emails (e.g. escalations sent to itself) as creator replies.
    if (mailboxKey(from) === ownKey) continue;
    const r = await ingestInbound({
      externalId: id,
      from,
      subject: header("subject"),
      body: extractText(msg.payload) ?? msg.snippet ?? "",
      messageId: header("message-id") || null,
      threadId: msg.threadId ?? null,
    });
    if (r === "stored") stored++;
  }
  await setSetting("gmail_last_poll", new Date().toISOString());
  return { checked: ids.length, stored };
}
