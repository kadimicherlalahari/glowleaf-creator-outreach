import { cookies } from "next/headers";
import { exchangeCode } from "@/lib/gmail";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const jar = await cookies();
  const expected = jar.get("oauth_state")?.value;
  jar.delete("oauth_state");
  const code = url.searchParams.get("code");
  if (!code || !expected || url.searchParams.get("state") !== expected) {
    return new Response("Invalid or expired Google sign-in. Please try connecting again.", { status: 400 });
  }
  try {
    await exchangeCode(code);
  } catch (err) {
    return new Response(`Could not connect Gmail: ${(err as Error).message}`, { status: 500 });
  }
  return Response.redirect(new URL("/?gmail=connected", url.origin));
}
