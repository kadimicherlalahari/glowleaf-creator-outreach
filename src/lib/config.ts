// Central place for environment configuration. Server-only.
import "server-only";

const num = (v: string | undefined, d: number) => (v && !Number.isNaN(Number(v)) ? Number(v) : d);
/** Comma-separated values joined into one list, without blanks or repeats. */
const list = (...vs: string[]) => [...new Set(vs.join(",").split(",").map((s) => s.trim()).filter(Boolean))];

export const config = {
  appUrl: (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, ""),
  brand: "Glowleaf Skincare",
  currency: process.env.CURRENCY ?? "INR",
  timeZone: process.env.TIMEZONE ?? "Asia/Kolkata", // for dates in the report
  // Email
  emailMode: (process.env.EMAIL_MODE ?? "gmail") as "gmail" | "resend" | "log",
  resendApiKey: process.env.RESEND_API_KEY,
  emailFrom: process.env.EMAIL_FROM ?? "Glowleaf Skincare <onboarding@resend.dev>",
  replyTo: process.env.REPLY_TO_EMAIL, // Resend mode only: the Gmail inbox that the app reads
  maxSendAttempts: 5,
  // Pause between sends: Resend's default limit is 2 requests/s; Gmail allows a few sends a second per user.
  sendDelayMs: num(process.env.SEND_DELAY_MS, process.env.EMAIL_MODE === "resend" ? 600 : 300),
  // Gmail OAuth
  googleClientId: process.env.GOOGLE_CLIENT_ID,
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
  // AI: Gemini models first (each has its own quota), then Vercel AI Gateway models (other providers).
  geminiApiKey: process.env.GEMINI_API_KEY,
  geminiModel: process.env.GEMINI_MODEL ?? "gemini-3.8-flash",
  geminiModels: list(process.env.GEMINI_MODEL ?? "gemini-3.8-flash",
    process.env.GEMINI_FALLBACK_MODELS ?? "gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.5-flash"),
  // "off" disables the gateway. On Vercel it signs in automatically (OIDC); elsewhere set AI_GATEWAY_API_KEY.
  gatewayModels: process.env.AI_GATEWAY_MODELS === "off" ? [] :
    list(process.env.AI_GATEWAY_MODELS ?? "anthropic/claude-haiku-5.5,openai/gpt-4.1-mini"),
  aiTimeoutMs: num(process.env.AI_TIMEOUT_MS, 12_000), // per model attempt
  aiWaitMinutes: num(process.env.AI_WAIT_MINUTES, 5),   // wait this long for any model before using the rule-based reader
  // Timers (minutes; decimals allowed for testing)
  reminderAfterMin: num(process.env.REMINDER_AFTER_MINUTES, 30),
  noResponseAfterMin: num(process.env.NO_RESPONSE_AFTER_MINUTES, 45), // counted from the reminder
  reportAfterMin: num(process.env.REPORT_AFTER_MINUTES, 110), // must stay under 120
  // Security
  cronSecret: process.env.CRON_SECRET,
  allowTestInbound: process.env.ALLOW_TEST_INBOUND === "true",
};

export function money(n: number | null | undefined) {
  if (n == null) return "-";
  return `${config.currency} ${Number(n).toLocaleString("en-IN")}`;
}
