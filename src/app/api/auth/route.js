import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import Admin from "@/models/Admin";
import { signAdminToken, getAdminFromRequest, getAdminTokenFromRequest, isJwtConfigured } from "@/lib/auth";
import { checkRateLimit, resetRateLimit } from "@/lib/rate-limit";
import { recordAudit } from "@/lib/audit";
import bcrypt from "bcryptjs";

const MAX_FAILED_LOGINS = 5;
const LOCK_DURATION_MS = 15 * 60 * 1000;

function isConfiguredEnvValue(val) {
  if (!val || typeof val !== "string") return false;
  const trimmed = val.trim();
  return trimmed.length > 0 && !trimmed.startsWith("<") && !trimmed.endsWith(">");
}

function getCookieSecurityFlag(req) {
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const isHttps =
    forwardedProto === "https" ||
    req.url?.startsWith("https:") ||
    req.nextUrl?.protocol === "https:";
  const host = req.headers.get("host") || "";
  const isLocal = host.startsWith("localhost") || host.startsWith("127.0.0.1");
  return isHttps || (process.env.NODE_ENV === "production" && !isLocal);
}

// Seed initial admin only if database has none and explicit env credentials are configured
async function ensureAdminExists() {
  const count = await Admin.countDocuments();
  if (count === 0) {
    const envEmail = process.env.INITIAL_ADMIN_EMAIL;
    const envPass = process.env.INITIAL_ADMIN_PASSWORD;
    if (isConfiguredEnvValue(envEmail) && isConfiguredEnvValue(envPass)) {
      const hashedPassword = await bcrypt.hash(envPass, 12);
      await Admin.create({
        email: envEmail.trim().toLowerCase(),
        password: hashedPassword,
        name: "Directory Super Admin",
        role: "superadmin",
        tokenVersion: 0,
      });
    }
  }
}

export async function POST(req) {
  try {
    if (!isJwtConfigured()) {
      console.error("[Auth] JWT_SECRET is not configured.");
      return NextResponse.json(
        { error: "Authentication service unavailable" },
        { status: 503 }
      );
    }

    const ip =
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      req.headers.get("x-real-ip") ||
      "127.0.0.1";

    const body = await req.json();
    const email = typeof body?.email === "string" ? body.email.toLowerCase().trim() : "";
    const password = typeof body?.password === "string" ? body.password : "";

    if (!email || !password) {
      return NextResponse.json(
        { error: "Email and password are required" },
        { status: 400 }
      );
    }

    // Rate Limiting check: max 10 attempts per 15 minutes per IP
    const rateLimit = checkRateLimit(`login_${ip}`, 10, 15 * 60 * 1000);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: `Too many login attempts. Please wait ${rateLimit.retryAfter} seconds before trying again.` },
        { status: 429, headers: { "Retry-After": String(rateLimit.retryAfter) } }
      );
    }

    const conn = await connectDB();
    if (!conn) {
      return NextResponse.json(
        { error: "Database service unavailable. Please try again later." },
        { status: 503 }
      );
    }

    await ensureAdminExists();
    const admin = await Admin.findOne({ email });
    if (!admin) {
      return NextResponse.json(
        { error: "Invalid administrative credentials" },
        { status: 401 }
      );
    }

    if (admin.lockUntil && admin.lockUntil > new Date()) {
      const retryAfter = Math.max(1, Math.ceil((admin.lockUntil.getTime() - Date.now()) / 1000));
      return NextResponse.json(
        { error: `Account temporarily locked due to failed attempts. Try again in ${retryAfter} seconds.` },
        { status: 429, headers: { "Retry-After": String(retryAfter) } }
      );
    }

    const isMatch = await bcrypt.compare(password, admin.password);
    if (!isMatch) {
      const attempts = (admin.failedLoginAttempts || 0) + 1;
      admin.failedLoginAttempts = attempts;
      if (attempts >= MAX_FAILED_LOGINS) {
        admin.lockUntil = new Date(Date.now() + LOCK_DURATION_MS);
      }
      await admin.save();

      return NextResponse.json(
        { error: "Invalid administrative credentials" },
        { status: 401 }
      );
    }

    // Clear lockouts and reset rate limit on successful authentication
    if (admin.failedLoginAttempts > 0 || admin.lockUntil) {
      admin.failedLoginAttempts = 0;
      admin.lockUntil = null;
      await admin.save();
    }
    resetRateLimit(`login_${ip}`);

    const token = signAdminToken(admin);

    await recordAudit({
      req,
      admin,
      action: "ADMIN_LOGIN",
      targetEntity: "AdminSession",
      targetId: admin._id,
      details: `Administrator ${admin.email} (${admin.role}) logged in successfully.`,
    });

    const isSecureCookie = getCookieSecurityFlag(req);

    const res = NextResponse.json({
      success: true,
      admin: { email: admin.email, name: admin.name, role: admin.role },
    });

    res.cookies.set("admin_token", token, {
      httpOnly: true,
      secure: isSecureCookie,
      sameSite: "lax",
      maxAge: 7 * 24 * 60 * 60,
      path: "/",
    });

    return res;
  } catch (error) {
    console.error("Auth login error:", error.message);
    return NextResponse.json({ error: "Authentication failed" }, { status: 500 });
  }
}

export async function GET(req) {
  try {
    const admin = await getAdminFromRequest(req);
    if (!admin) {
      const res = NextResponse.json({ authenticated: false }, { status: 401 });
      if (getAdminTokenFromRequest(req)) {
        res.cookies.set("admin_token", "", {
          httpOnly: true,
          secure: getCookieSecurityFlag(req),
          sameSite: "lax",
          maxAge: 0,
          path: "/",
        });
      }
      return res;
    }

    return NextResponse.json({ authenticated: true, user: admin });
  } catch (err) {
    console.error("Auth check error:", err.message);
    return NextResponse.json({ authenticated: false }, { status: 500 });
  }
}

export async function DELETE(req) {
  const admin = await getAdminFromRequest(req);
  if (admin) {
    await recordAudit({
      req,
      admin,
      action: "ADMIN_LOGOUT",
      targetEntity: "AdminSession",
      targetId: admin.id || "",
      details: `Administrator ${admin.email} logged out.`,
    });
  }

  const res = NextResponse.json({ success: true, message: "Logged out successfully" });
  res.cookies.set("admin_token", "", {
    httpOnly: true,
    secure: getCookieSecurityFlag(req),
    sameSite: "lax",
    maxAge: 0,
    path: "/",
  });
  return res;
}
