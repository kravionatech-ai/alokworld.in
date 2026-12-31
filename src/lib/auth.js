import jwt from "jsonwebtoken";
import { connectDB } from "./db.js";
import Admin from "../models/Admin.js";
import { sanitizeRichText, escapeHtml } from "./richText.js";

function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || typeof secret !== "string" || secret.trim().length === 0) {
    return null;
  }
  return secret;
}

export function isJwtConfigured() {
  return Boolean(getJwtSecret());
}

export function signAdminToken(admin) {
  const secret = getJwtSecret();
  if (!secret) {
    throw new Error("JWT_SECRET environment variable is required to sign admin tokens.");
  }

  return jwt.sign(
    {
      id: admin._id ? admin._id.toString() : admin.id,
      email: admin.email,
      role: admin.role,
      name: admin.name,
      tokenVersion: typeof admin.tokenVersion === "number" ? admin.tokenVersion : 0,
    },
    secret,
    { expiresIn: "7d" }
  );
}

/**
 * Extracts admin authentication token strictly from httpOnly cookie (admin_token).
 */
export function getAdminTokenFromRequest(req) {
  if (!req) return null;

  // 1. NextRequest cookies
  try {
    const cookieVal = req.cookies?.get?.("admin_token")?.value;
    if (cookieVal) return cookieVal;
  } catch {}

  // 2. Raw Cookie header string
  try {
    const rawCookie = req.headers?.get?.("cookie") || "";
    const match = rawCookie.match(/(?:^|;\s*)admin_token=([^;]+)/);
    if (match && match[1]) {
      return decodeURIComponent(match[1]);
    }
  } catch {}

  return null;
}

/**
 * Synchronously verifies JWT signature and expiry without DB lookup.
 * Fails closed when JWT_SECRET is missing.
 */
export function verifyAdminJwt(tokenOrReq) {
  const secret = getJwtSecret();
  if (!secret) {
    if (process.env.NODE_ENV === "production") {
      console.error("[Auth] JWT_SECRET is missing in production; failing closed.");
    }
    return null;
  }

  if (!tokenOrReq) return null;
  let token = tokenOrReq;
  if (typeof tokenOrReq === "object") {
    token = getAdminTokenFromRequest(tokenOrReq);
  }
  if (!token || typeof token !== "string") return null;

  try {
    return jwt.verify(token, secret, { algorithms: ["HS256"] });
  } catch {
    return null;
  }
}

/**
 * Verifies admin token signature, expiry, and DB tokenVersion.
 * Immediately rejects deleted admins and sessions invalidated by password reset.
 */
export async function verifyAdminToken(tokenOrReq) {
  const decoded = verifyAdminJwt(tokenOrReq);
  if (!decoded || !decoded.id) return null;

  try {
    const conn = await connectDB();
    if (!conn) return null;

    const admin = await Admin.findById(decoded.id)
      .select("_id email name role tokenVersion passwordChangedAt")
      .lean();

    if (!admin) return null;

    const dbVersion = typeof admin.tokenVersion === "number" ? admin.tokenVersion : 0;
    const tokenVersion = typeof decoded.tokenVersion === "number" ? decoded.tokenVersion : 0;
    if (dbVersion !== tokenVersion) {
      return null;
    }

    return {
      id: admin._id.toString(),
      email: admin.email,
      name: admin.name,
      role: admin.role,
      tokenVersion: dbVersion,
    };
  } catch (err) {
    console.error("[Auth] Failed to verify admin session against DB:", err.message);
    return null;
  }
}

/**
 * Helper to authenticate and retrieve verified admin session directly from request.
 */
export async function getAdminFromRequest(req) {
  return verifyAdminToken(req);
}

export function sanitizeContent(html) {
  return sanitizeRichText(html);
}

export { escapeHtml };
