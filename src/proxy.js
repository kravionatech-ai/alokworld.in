import { NextResponse } from "next/server";
import { verifyJwtEdge } from "@/lib/jwt-edge";

const PUBLIC_ADMIN_PATHS = new Set(["/admin/login", "/admin/reset-password"]);

export async function proxy(request) {
  const { pathname } = request.nextUrl;

  // Protect all /admin routes except public login and password-reset pages
  if (pathname.startsWith("/admin") && !PUBLIC_ADMIN_PATHS.has(pathname)) {
    const token = request.cookies.get("admin_token")?.value;
    const secret = process.env.JWT_SECRET;
    const payload = token && secret ? await verifyJwtEdge(token, secret) : null;

    if (!payload) {
      const loginUrl = new URL("/admin/login", request.url);
      const response = NextResponse.redirect(loginUrl);
      if (token) {
        response.cookies.set("admin_token", "", {
          httpOnly: true,
          sameSite: "lax",
          maxAge: 0,
          path: "/",
        });
      }
      return response;
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/admin/:path*"],
};
