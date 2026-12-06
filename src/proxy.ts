import { NextResponse, type NextRequest } from "next/server";

/** Pages behind sign-in. The session itself is checked by each page; this only skips a wasted render. */
export function proxy(request: NextRequest) {
  if (!request.cookies.has("sid")) return NextResponse.redirect(new URL("/login", request.url));
  return NextResponse.next();
}

export const config = { matcher: ["/app/:path*", "/admin/:path*", "/me/:path*"] };
