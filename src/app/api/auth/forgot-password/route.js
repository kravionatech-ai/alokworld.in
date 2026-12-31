import { NextResponse } from "next/server";
import crypto from "crypto";
import { connectDB } from "@/lib/db";
import Admin from "@/models/Admin";
import { sendTransactionalEmail } from "@/lib/email";
import { escapeHtml } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rate-limit";
import { recordAudit } from "@/lib/audit";

const GENERIC_SUCCESS_MSG =
  "If an administrator account exists for that email address, a password reset link has been sent.";

export async function POST(req) {
  try {
    const ip =
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      req.headers.get("x-real-ip") ||
      "127.0.0.1";

    let body = {};
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid request payload" }, { status: 400 });
    }

    const cleanEmail = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!cleanEmail || !emailRegex.test(cleanEmail)) {
      return NextResponse.json({ error: "Please provide a valid email address." }, { status: 400 });
    }

    // Strict rate limit per IP and per email address
    const ipLimit = checkRateLimit(`forgot_pw_ip_${ip}`, 5, 15 * 60 * 1000);
    if (!ipLimit.allowed) {
      return NextResponse.json(
        { error: `Too many requests. Please try again in ${ipLimit.retryAfter} seconds.` },
        { status: 429, headers: { "Retry-After": String(ipLimit.retryAfter) } }
      );
    }

    const emailLimit = checkRateLimit(`forgot_pw_email_${cleanEmail}`, 3, 15 * 60 * 1000);
    if (!emailLimit.allowed) {
      return NextResponse.json(
        { error: `Too many reset requests for this account. Please try again in ${emailLimit.retryAfter} seconds.` },
        { status: 429, headers: { "Retry-After": String(emailLimit.retryAfter) } }
      );
    }

    const conn = await connectDB();
    if (!conn) {
      return NextResponse.json(
        { error: "Database service unavailable. Please try again later." },
        { status: 503 }
      );
    }

    const admin = await Admin.findOne({ email: cleanEmail });
    if (admin) {
      const rawToken = crypto.randomBytes(32).toString("hex");
      const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

      admin.resetTokenHash = tokenHash;
      admin.resetTokenExpiresAt = expiresAt;
      await admin.save();

      const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || "https://alokworld.in").replace(/\/+$/, "");
      const resetUrl = `${siteUrl}/admin/reset-password?token=${encodeURIComponent(rawToken)}`;
      const safeNameHtml = escapeHtml(admin.name || "Administrator");
      const safeUrlHtml = escapeHtml(resetUrl);

      await sendTransactionalEmail({
        to: admin.email,
        subject: "Admin Password Reset Request — alokworld.in",
        emailType: "password_reset",
        html: `
          <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #102F6B; max-width: 600px; margin: 0 auto; border: 1px solid #E9E2D8; border-radius: 8px; overflow: hidden;">
            <div style="background-color: #091D42; padding: 16px 20px; text-align: center; border-bottom: 3px solid #F26A21;">
              <h2 style="color: #FFFFFF; margin: 0; font-size: 18px;">alokworld.in Admin Control Center</h2>
              <p style="color: #CBD5E1; margin: 4px 0 0; font-size: 12px;">Password Reset Authorization</p>
            </div>
            <div style="padding: 24px; background-color: #FFFFFF;">
              <p style="margin-top: 0; font-size: 14px; color: #263449;">Hello <strong>${safeNameHtml}</strong>,</p>
              <p style="font-size: 13px; color: #55657E;">
                We received a request to reset your administrator password. Click the button below to choose a new password. This link expires in <strong>15 minutes</strong>.
              </p>
              <div style="text-align: center; margin: 24px 0;">
                <a href="${safeUrlHtml}" style="background-color: #F26A21; color: #FFFFFF; padding: 10px 22px; text-decoration: none; border-radius: 6px; font-size: 13px; font-weight: bold; display: inline-block;">
                  Reset Admin Password →
                </a>
              </div>
              <p style="font-size: 12px; color: #64748B; word-break: break-all;">
                If the button does not work, copy and paste this URL:<br />
                <a href="${safeUrlHtml}" style="color: #102F6B;">${safeUrlHtml}</a>
              </p>
              <p style="font-size: 12px; color: #64748B; margin-bottom: 0;">
                If you did not request a password reset, you can safely ignore this email.
              </p>
            </div>
          </div>
        `,
        text: `Hello ${admin.name || "Administrator"},\n\nReset your alokworld.in admin password within 15 minutes using this link:\n${resetUrl}\n\nIf you did not request this, please ignore this email.`,
      });

      await recordAudit({
        req,
        admin,
        action: "ADMIN_PASSWORD_RESET_REQUESTED",
        targetEntity: "Admin",
        targetId: admin._id,
        details: `Password reset token generated for ${admin.email}`,
      });
    }

    // Always return generic 200 to prevent account enumeration
    return NextResponse.json({
      success: true,
      message: GENERIC_SUCCESS_MSG,
    });
  } catch (error) {
    console.error("POST /api/auth/forgot-password error:", error.message);
    return NextResponse.json(
      { error: "Unable to process password reset request" },
      { status: 500 }
    );
  }
}
