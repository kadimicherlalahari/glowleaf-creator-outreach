// Optional password for the dashboard and its API (HTTP Basic auth; any user name, the password is
// DASHBOARD_PASSWORD). Off when DASHBOARD_PASSWORD is not set. The background endpoints under
// /api/cron are left open here because they check CRON_SECRET themselves.
import { NextResponse, type NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";

const same = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export function passwordOk(authorization: string | null, password: string) {
  const m = authorization?.match(/^Basic\s+(.+)$/i);
  if (!m) return false;
  const decoded = Buffer.from(m[1], "base64").toString("utf8");
  return same(decoded.slice(decoded.indexOf(":") + 1), password);
}

export function proxy(req: NextRequest) {
  const password = process.env.DASHBOARD_PASSWORD;
  if (!password || passwordOk(req.headers.get("authorization"), password)) return NextResponse.next();
  return new NextResponse("Password required.", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="Glowleaf Creator Outreach", charset="UTF-8"' },
  });
}

export const config = {
  matcher: ["/((?!api/cron|_next/static|_next/image|favicon.ico).*)"],
};
