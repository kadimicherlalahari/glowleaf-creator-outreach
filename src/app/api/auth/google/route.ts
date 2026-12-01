import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { authUrl } from "@/lib/gmail";

export async function GET() {
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    return new Response("GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not configured.", { status: 500 });
  }
  const state = randomBytes(16).toString("hex");
  (await cookies()).set("oauth_state", state, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", maxAge: 600, path: "/" });
  return Response.redirect(authUrl(state));
}
