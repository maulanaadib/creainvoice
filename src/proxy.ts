// src/proxy.ts
// Route protection (feature 01 spec item 5; simplified to single-company in
// change 13b). Next.js 16 renamed the middleware.ts convention to proxy.ts —
// same contract, see
// node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/proxy.md.
//
// This is the REDIRECT layer (login gate + force-change-password). It is not
// the only guard: layouts re-check the session and the service layer re-checks
// authorization, because a compromised process must not mean a bypass.

import { NextResponse, type NextRequest } from "next/server";
import { auth } from "@/server/auth";
import { logger } from "@/server/logger";

// Public pages: auth routes + the legal pages (feature 11C — /privacy and
// /terms must be reachable WITHOUT a session, per security-standards
// "halaman publik minimal rute /privacy dan /terms").
const PUBLIC_PATHS = ["/login", "/forgot-password", "/privacy", "/terms"];

function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const { pathname, search } = request.nextUrl;

  // The internal print route authenticates with its own signed token
  // (feature 06) and is excluded before any session logic runs.
  if (pathname.startsWith("/print")) return NextResponse.next();

  let session: Awaited<ReturnType<typeof auth.api.getSession>> = null;
  try {
    session = await auth.api.getSession({ headers: request.headers });
  } catch (error) {
    // Fail closed: no readable session → treat as unauthenticated.
    logger.error(
      { module: "proxy", err: error instanceof Error ? error.message : String(error) },
      "gagal membaca sesi — mengarahkan ke login",
    );
    session = null;
  }

  // Legal pages (/privacy, /terms) are reachable by everyone — signed-in or
  // anonymous (they link from the cookie banner on every page). The AUTH
  // pages (/login, /forgot-password) are NOT: signed-in users get redirected
  // away from them.
  if (pathname === "/privacy" || pathname === "/terms") {
    return NextResponse.next();
  }

  const loginUrl = new URL("/login", request.url);
  loginUrl.searchParams.set("next", `${pathname}${search}`);

  if (!session) {
    if (isPublicPath(pathname)) return NextResponse.next();
    return NextResponse.redirect(loginUrl);
  }

  const mustChange = session.user.mustChangePassword === true;

  // Signed-in users are kept off the AUTH pages (/login, /forgot-password)
  // and routed to the force-change or dashboard.
  if (
    pathname === "/login" ||
    pathname.startsWith("/login/") ||
    pathname === "/forgot-password" ||
    pathname.startsWith("/forgot-password/")
  ) {
    return NextResponse.redirect(
      new URL(mustChange ? "/change-password" : "/dashboard", request.url),
    );
  }

  // /change-password requires a session (handled above) and is reachable both
  // while mustChangePassword is set and for voluntary changes.
  if (pathname.startsWith("/change-password")) {
    return NextResponse.next();
  }

  // Force password change before anything else — dashboard and everything.
  if (mustChange) {
    return NextResponse.redirect(new URL("/change-password", request.url));
  }

  return NextResponse.next();
}

export const config = {
  // Excludes: API routes (their own 401s), static assets, health endpoint,
  // and the internal print route (feature 06) — it authenticates with a
  // signed short-lived token in its own handler, and redirecting the
  // pdf-service fetch to /login would hand it a 200 login page instead of a
  // renderable document.
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|health|robots.txt|print).*)"],
};
