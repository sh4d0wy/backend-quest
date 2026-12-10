import { getSessionCookie } from "better-auth/cookies";
import { type NextRequest, NextResponse } from "next/server";

// UX redirect only: the cookie is not validated here; the API's 401 is the real check (D35).
export function proxy(request: NextRequest) {
  const signedIn = getSessionCookie(request) !== null;
  const onLogin = request.nextUrl.pathname === "/login";
  if (!signedIn && !onLogin) return NextResponse.redirect(new URL("/login", request.url));
  if (signedIn && onLogin) return NextResponse.redirect(new URL("/dashboard", request.url));
  return NextResponse.next();
}

export const config = {
  // Skip API routes, Next internals and any path with a file extension (favicon, images, content assets).
  matcher: ["/((?!api|_next/static|_next/image|.*\\.[\\w]+$).*)"],
};
