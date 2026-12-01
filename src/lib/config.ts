// Central place for environment configuration. Server-only.
import "server-only";

const num = (v: string | undefined, d: number) => (v && !Number.isNaN(Number(v)) ? Number(v) : d);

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
  sendDelayMs: num(process.env.SEND_DELAY_MS, 600), // Resend default limit is 2 req/s
  // Gmail OAuth
  googleClientId: process.env.GOOGLE_CLIENT_ID,
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
  // Gemini
  geminiApiKey: process.env.GEMINI_API_KEY,
  geminiModel: process.env.GEMINI_MODEL ?? "gemini-3.8-flash",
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
