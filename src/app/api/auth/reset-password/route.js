import { NextResponse } from "next/server";
import crypto from "crypto";
import bcrypt from "bcryptjs";
import { connectDB } from "@/lib/db";
import Admin from "@/models/Admin";
import { checkRateLimit } from "@/lib/rate-limit";
import { recordAudit } from "@/lib/audit";

const MIN_PASSWORD_LENGTH = 10;

export async function POST(req) {
  try {
    const ip =
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      req.headers.get("x-real-ip") ||
      "127.0.0.1";

    const ipLimit = checkRateLimit(`reset_pw_ip_${ip}`, 10, 15 * 60 * 1000);
    if (!ipLimit.allowed) {
      return NextResponse.json(
        { error: `Too many reset attempts. Please try again in ${ipLimit.retryAfter} seconds.` },
        { status: 429, headers: { "Retry-After": String(ipLimit.retryAfter) } }
      );
    }

    let body = {};
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid request payload" }, { status: 400 });
    }

    const rawToken = typeof body?.token === "string" ? body.token.trim() : "";
    const password = typeof body?.password === "string" ? body.password : "";

    if (!rawToken) {
      return NextResponse.json({ error: "Reset token is required." }, { status: 400 });
    }

    if (password.length < MIN_PASSWORD_LENGTH || password.length > 128) {
      return NextResponse.json(
        { error: `Password must be between ${MIN_PASSWORD_LENGTH} and 128 characters long.` },
        { status: 400 }
      );
    }

    const conn = await connectDB();
    if (!conn) {
      return NextResponse.json(
        { error: "Database service unavailable. Please try again later." },
        { status: 503 }
      );
    }

    const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
    const admin = await Admin.findOne({
      resetTokenHash: tokenHash,
      resetTokenExpiresAt: { $gt: new Date() },
    });

    if (!admin) {
      return NextResponse.json(
        { error: "Invalid or expired password reset token." },
        { status: 400 }
      );
    }

    const hashedPassword = await bcrypt.hash(password, 12);
    admin.password = hashedPassword;
    admin.resetTokenHash = null;
    admin.resetTokenExpiresAt = null;
    admin.tokenVersion = (typeof admin.tokenVersion === "number" ? admin.tokenVersion : 0) + 1;
    admin.passwordChangedAt = new Date();
    admin.failedLoginAttempts = 0;
    admin.lockUntil = null;
    await admin.save();

    await recordAudit({
      req,
      admin,
      action: "ADMIN_PASSWORD_RESET",
      targetEntity: "Admin",
      targetId: admin._id,
      details: `Password reset completed for ${admin.email}; sessions invalidated (tokenVersion=${admin.tokenVersion}).`,
    });

    const res = NextResponse.json({
      success: true,
      message: "Password has been reset successfully. Please sign in with your new password.",
    });

    res.cookies.set("admin_token", "", {
      httpOnly: true,
      sameSite: "lax",
      maxAge: 0,
      path: "/",
    });

    return res;
  } catch (error) {
    console.error("POST /api/auth/reset-password error:", error.message);
    return NextResponse.json(
      { error: "Failed to reset password" },
      { status: 500 }
    );
  }
}
