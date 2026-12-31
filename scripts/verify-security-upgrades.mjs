import fs from "fs";
import path from "path";
import crypto from "crypto";
import { spawn } from "child_process";
import { fileURLToPath, pathToFileURL } from "url";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

function loadDotEnv() {
  const envPath = path.join(ROOT_DIR, ".env");
  if (!fs.existsSync(envPath)) return {};
  const out = {};
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    out[key] = val;
  }
  return out;
}

const fileEnv = loadDotEnv();
const TEST_JWT_SECRET =
  process.env.JWT_SECRET ||
  fileEnv.JWT_SECRET ||
  "test_upgrade_jwt_secret_64_chars_0123456789abcdef0123456789abcdef";
const TEST_WEBHOOK_RAW_SECRET = crypto.randomBytes(32).toString("base64");
const TEST_WEBHOOK_SECRET = `whsec_${TEST_WEBHOOK_RAW_SECRET}`;
const TEST_MONGO_URI =
  process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/alokworld_security_test";

function assert(condition, label) {
  if (!condition) {
    throw new Error(`Assertion failed: ${label}`);
  }
  console.log(`✅ PASS: ${label}`);
}

function signSvixHeaders(rawBody, secret = TEST_WEBHOOK_SECRET, opts = {}) {
  const svixId = opts.svixId || `msg_${crypto.randomUUID()}`;
  const svixTimestamp = opts.svixTimestamp || String(Math.floor(Date.now() / 1000));
  const secretBytes = secret.startsWith("whsec_")
    ? Buffer.from(secret.slice(6), "base64")
    : Buffer.from(secret, "utf8");
  const signed = `${svixId}.${svixTimestamp}.${rawBody}`;
  const sig = crypto.createHmac("sha256", secretBytes).update(signed, "utf8").digest("base64");
  return {
    "svix-id": svixId,
    "svix-timestamp": svixTimestamp,
    "svix-signature": `v1,${sig}`,
    "Content-Type": "application/json",
  };
}

async function waitForServer(baseUrl, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/admin/login`);
      if (res.status === 200) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for server at ${baseUrl}`);
}

function startNextServer(port, envOverrides = {}) {
  const nextBin = path.join(ROOT_DIR, "node_modules", "next", "dist", "bin", "next");
  const preloadUrl = pathToFileURL(path.join(__dirname, "test-resend-mock-preload.mjs")).href;
  const existingNodeOpts = process.env.NODE_OPTIONS || "";
  const nodeOptions = `${existingNodeOpts} --import=${preloadUrl}`.trim();

  const child = spawn(process.execPath, [nextBin, "start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      ...fileEnv,
      NODE_ENV: "production",
      NODE_OPTIONS: nodeOptions,
      ...envOverrides,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let logs = "";
  child.stdout.on("data", (d) => {
    logs += d.toString();
  });
  child.stderr.on("data", (d) => {
    logs += d.toString();
  });

  return {
    child,
    getLogs: () => logs,
    stop: async () => {
      if (child.killed) return;
      child.kill("SIGTERM");
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {}
          resolve();
        }, 3000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}

async function runTests() {
  const runId = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const adminEmail = `test-admin-${runId}@example.com`;
  const deletedAdminEmail = `test-del-${runId}@example.com`;
  const contactEmail = `test-contact-${runId}@example.com`;
  const initialPassword = "InitialPass#2026";
  const newPassword = "UpdatedStrongPass#2026";
  const notifMsgId = `re_notif_${runId}`;
  const confMsgId = `re_conf_${runId}`;
  const inboundEmailId = `inb_${runId}`;
  const inboundAltId = `inb_alt_${runId}`;

  await mongoose.connect(TEST_MONGO_URI);
  const Admin = (await import("../src/models/Admin.js")).default;
  const EmailLog = (await import("../src/models/EmailLog.js")).default;
  const Contact = (await import("../src/models/Contact.js")).default;
  const AuditLog = (await import("../src/models/AuditLog.js")).default;
  const SiteSettings = (await import("../src/models/SiteSettings.js")).default;

  const createdIds = {
    admins: [],
    contacts: [],
    emailLogs: [],
  };

  let mainServer = null;
  let failClosedServer = null;

  try {
    // -------------------------------------------------------------------------
    // PART A: Fail-closed verification when secrets are missing in production
    // -------------------------------------------------------------------------
    console.log("\n=== 1. Testing Fail-Closed Behavior When Secrets Missing ===");
    failClosedServer = startNextServer(3098, {
      MONGODB_URI: TEST_MONGO_URI,
      MONGODB_ATLAS_URI: "",
      MONGODB_FALLBACK_URI: "",
      JWT_SECRET: "",
      RESEND_WEBHOOK_SECRET: "",
    });
    const failBase = "http://127.0.0.1:3098";
    await waitForServer(failBase);

    const oldFallbackJwt = jwt.sign(
      { id: "1", email: "admin@alokworld.in", role: "superadmin" },
      "default_alokworld_secure_secret_2026",
      { expiresIn: "1h" }
    );
    const oldFallbackProxyRes = await fetch(`${failBase}/admin`, {
      headers: { Cookie: `admin_token=${oldFallbackJwt}` },
      redirect: "manual",
    });
    assert(
      oldFallbackProxyRes.status === 307 &&
        oldFallbackProxyRes.headers.get("location")?.includes("/admin/login"),
      "Proxy rejects legacy hardcoded JWT fallback and fails closed when JWT_SECRET is unset"
    );

    const missingJwtLoginRes = await fetch(`${failBase}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: adminEmail, password: initialPassword }),
    });
    assert(missingJwtLoginRes.status === 503, "POST /api/auth fails closed (503) when JWT_SECRET is unset");

    const unsetWebhookRes = await fetch(`${failBase}/api/webhooks/resend`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "email.sent", data: { email_id: "x" } }),
    });
    assert(unsetWebhookRes.status === 503, "POST /api/webhooks/resend returns 503 when RESEND_WEBHOOK_SECRET is unset");

    const unsetInboundRes = await fetch(`${failBase}/api/webhooks/inbound-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "email.received", data: { email_id: "x" } }),
    });
    assert(unsetInboundRes.status === 503, "POST /api/webhooks/inbound-email returns 503 when RESEND_WEBHOOK_SECRET is unset");

    await failClosedServer.stop();
    failClosedServer = null;

    // -------------------------------------------------------------------------
    // PART B: Main Production Server Verification
    // -------------------------------------------------------------------------
    console.log("\n=== 2. Starting Hardened Production Server ===");
    mainServer = startNextServer(3099, {
      MONGODB_URI: TEST_MONGO_URI,
      MONGODB_ATLAS_URI: "",
      MONGODB_FALLBACK_URI: "",
      JWT_SECRET: TEST_JWT_SECRET,
      RESEND_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
      RESEND_API_KEY: "re_test_api_key",
      NEXT_PUBLIC_SITE_URL: "https://alokworld.in",
      TEST_RESEND_IN_REPLY_TO: notifMsgId,
      TEST_RESEND_INBOUND_FROM: `Test Visitor <${contactEmail}>`,
    });
    const baseUrl = "http://127.0.0.1:3099";
    await waitForServer(baseUrl);

    // Seed temporary test admins
    const hashedInit = await bcrypt.hash(initialPassword, 10);
    const testAdmin = await Admin.create({
      email: adminEmail,
      password: hashedInit,
      name: "Upgrade Test Admin",
      role: "superadmin",
      tokenVersion: 0,
    });
    createdIds.admins.push(testAdmin._id);

    const testDelAdmin = await Admin.create({
      email: deletedAdminEmail,
      password: hashedInit,
      name: "Deleted Test Admin",
      role: "editor",
      tokenVersion: 0,
    });
    createdIds.admins.push(testDelAdmin._id);

    // -------------------------------------------------------------------------
    // 3. src/proxy.js forged, expired, alg=none, and valid cookie checks
    // -------------------------------------------------------------------------
    console.log("\n=== 3. Testing src/proxy.js JWT Verification ===");
    const unauthProxyRes = await fetch(`${baseUrl}/admin`, { redirect: "manual" });
    assert(unauthProxyRes.status === 307, "Proxy redirects unauthenticated /admin to /admin/login");
    assert(
      Boolean(unauthProxyRes.headers.get("content-security-policy")),
      "Content-Security-Policy header is set on responses"
    );

    const forgedCookie =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpZCI6IjEyMyIsImVtYWlsIjoiYWRtaW5AYWxva3dvcmxkLmluIiwiZXhwIjo5OTk5OTk5OTk5fQ.forged_signature_value";
    const forgedProxyRes = await fetch(`${baseUrl}/admin/overview`, {
      headers: { Cookie: `admin_token=${forgedCookie}` },
      redirect: "manual",
    });
    assert(
      forgedProxyRes.status === 307 && forgedProxyRes.headers.get("location")?.includes("/admin/login"),
      "Proxy rejects forged JWT cookie on /admin/overview"
    );

    const expiredJwt = jwt.sign(
      { id: testAdmin._id.toString(), email: adminEmail, role: "superadmin", tokenVersion: 0 },
      TEST_JWT_SECRET,
      { expiresIn: -10 }
    );
    const expiredProxyRes = await fetch(`${baseUrl}/admin`, {
      headers: { Cookie: `admin_token=${expiredJwt}` },
      redirect: "manual",
    });
    assert(
      expiredProxyRes.status === 307 && expiredProxyRes.headers.get("location")?.includes("/admin/login"),
      "Proxy rejects expired JWT cookie on /admin"
    );

    const noneAlgJwt = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString("base64url")}.${Buffer.from(
      JSON.stringify({ id: "1", exp: Math.floor(Date.now() / 1000) + 3600 })
    ).toString("base64url")}.`;
    const noneAlgProxyRes = await fetch(`${baseUrl}/admin`, {
      headers: { Cookie: `admin_token=${noneAlgJwt}` },
      redirect: "manual",
    });
    assert(
      noneAlgProxyRes.status === 307 && noneAlgProxyRes.headers.get("location")?.includes("/admin/login"),
      "Proxy rejects alg=none JWT cookie"
    );

    const resetPageRes = await fetch(`${baseUrl}/admin/reset-password`);
    assert(resetPageRes.status === 200, "/admin/reset-password is publicly accessible (200)");

    // -------------------------------------------------------------------------
    // 4. Auth login, cookie hardening, lockout, forgot/reset password & tokenVersion
    // -------------------------------------------------------------------------
    console.log("\n=== 4. Testing Auth Cookie Hardening, Lockout & Password Reset Flow ===");
    const loginRes = await fetch(`${baseUrl}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "10.0.0.1" },
      body: JSON.stringify({ email: adminEmail, password: initialPassword }),
    });
    assert(loginRes.status === 200, "Admin login succeeds with valid credentials");
    const loginJson = await loginRes.json();
    assert(!("token" in loginJson), "POST /api/auth JSON response does NOT expose raw JWT token");
    const loginSetCookie = loginRes.headers.get("set-cookie") || "";
    const loginSetCookieLower = loginSetCookie.toLowerCase();
    assert(
      loginSetCookieLower.includes("httponly") && loginSetCookieLower.includes("samesite=lax"),
      "Set-Cookie enforces HttpOnly and SameSite=Lax"
    );
    const oldAdminCookie = loginSetCookie.split(";")[0];

    const validProxyRes = await fetch(`${baseUrl}/admin`, {
      headers: { Cookie: oldAdminCookie },
      redirect: "manual",
    });
    assert(validProxyRes.status === 200, "Proxy allows /admin with valid signed JWT cookie");

    const sessionCheckBefore = await fetch(`${baseUrl}/api/auth`, {
      headers: { Cookie: oldAdminCookie },
    });
    assert(sessionCheckBefore.status === 200, "GET /api/auth accepts valid session before reset");

    // Forgot password anti-enumeration check
    const unknownForgotRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "10.0.0.2" },
      body: JSON.stringify({ email: `nonexistent-${runId}@example.com` }),
    });
    assert(unknownForgotRes.status === 200, "Forgot password returns 200 for unknown email (anti-enumeration)");
    const unknownForgotJson = await unknownForgotRes.json();

    const realForgotRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "10.0.0.3" },
      body: JSON.stringify({ email: adminEmail }),
    });
    assert(realForgotRes.status === 200, "Forgot password returns 200 for existing admin");
    const realForgotJson = await realForgotRes.json();
    assert(
      unknownForgotJson.message === realForgotJson.message,
      "Forgot password response message is identical for existing and non-existing emails"
    );

    const resetEmailLog = await EmailLog.findOne({
      emailType: "password_reset",
      to: adminEmail,
    }).sort({ createdAt: -1 });
    assert(Boolean(resetEmailLog), "Password reset EmailLog created with emailType='password_reset'");
    createdIds.emailLogs.push(resetEmailLog._id);

    const tokenMatch = resetEmailLog.textBody.match(/token=([a-f0-9]{64})/i);
    assert(Boolean(tokenMatch && tokenMatch[1]), "Reset email contains 64-char hex reset token");
    const rawResetToken = tokenMatch[1];

    // Verify SHA-256 hash stored, not plaintext token
    const refreshedAdmin = await Admin.findById(testAdmin._id);
    const expectedHash = crypto.createHash("sha256").update(rawResetToken).digest("hex");
    assert(
      refreshedAdmin.resetTokenHash === expectedHash && refreshedAdmin.resetTokenHash !== rawResetToken,
      "Admin stores SHA-256 resetTokenHash instead of plaintext token"
    );

    // Test expired reset token rejection
    await Admin.findByIdAndUpdate(testAdmin._id, {
      $set: { resetTokenExpiresAt: new Date(Date.now() - 60_000) },
    });
    const expiredResetRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "10.0.0.4" },
      body: JSON.stringify({ token: rawResetToken, password: newPassword }),
    });
    assert(expiredResetRes.status === 400, "Expired reset token is rejected with 400");

    // Restore valid expiry and test weak password rejection (< 10 chars)
    await Admin.findByIdAndUpdate(testAdmin._id, {
      $set: { resetTokenExpiresAt: new Date(Date.now() + 10 * 60_000) },
    });
    const weakPwRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "10.0.0.5" },
      body: JSON.stringify({ token: rawResetToken, password: "short123" }),
    });
    assert(weakPwRes.status === 400, "Weak password (<10 chars) is rejected with 400");

    // Perform actual password reset
    const validResetRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "10.0.0.6" },
      body: JSON.stringify({ token: rawResetToken, password: newPassword }),
    });
    assert(validResetRes.status === 200, "Valid password reset succeeds with 200");

    const postResetAdmin = await Admin.findById(testAdmin._id).lean();
    assert(postResetAdmin.tokenVersion === 1, "tokenVersion incremented to 1 on password reset");
    assert(postResetAdmin.resetTokenHash === null, "resetTokenHash cleared after password reset");
    assert(Boolean(postResetAdmin.passwordChangedAt), "passwordChangedAt updated on password reset");

    // Verify old session cookie is immediately invalidated by tokenVersion check
    const staleAuthRes = await fetch(`${baseUrl}/api/auth`, {
      headers: { Cookie: oldAdminCookie },
    });
    assert(staleAuthRes.status === 401, "Old JWT cookie rejected (401) after tokenVersion increment");

    const staleStatsRes = await fetch(`${baseUrl}/api/admin/stats`, {
      headers: { Cookie: oldAdminCookie },
    });
    assert(staleStatsRes.status === 401, "Admin API guard rejects old JWT cookie (401) after reset");

    // Verify reset token cannot be reused
    const reuseResetRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "10.0.0.7" },
      body: JSON.stringify({ token: rawResetToken, password: "AnotherStrongPass#2026" }),
    });
    assert(reuseResetRes.status === 400, "Used reset token cannot be replayed (400)");

    // Login with new password
    const newLoginRes = await fetch(`${baseUrl}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "10.0.0.8" },
      body: JSON.stringify({ email: adminEmail, password: newPassword }),
    });
    assert(newLoginRes.status === 200, "Login succeeds with newly reset password");
    const newAdminCookie = (newLoginRes.headers.get("set-cookie") || "").split(";")[0];

    // Deleted admin immediate session revocation check
    const delLoginRes = await fetch(`${baseUrl}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "10.0.0.9" },
      body: JSON.stringify({ email: deletedAdminEmail, password: initialPassword }),
    });
    assert(delLoginRes.status === 200, "Temp second admin logs in");
    const delCookie = (delLoginRes.headers.get("set-cookie") || "").split(";")[0];

    await Admin.findByIdAndDelete(testDelAdmin._id);
    const deletedSessionRes = await fetch(`${baseUrl}/api/admin/stats`, {
      headers: { Cookie: delCookie },
    });
    assert(deletedSessionRes.status === 401, "Deleted admin session is immediately rejected with 401");

    // Account lockout check after 5 failed password attempts
    for (let i = 0; i < 5; i++) {
      const failAttempt = await fetch(`${baseUrl}/api/auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-For": `10.0.1.${i}` },
        body: JSON.stringify({ email: adminEmail, password: "WrongPassword#999" }),
      });
      assert(failAttempt.status === 401, `Failed login attempt ${i + 1}/5 returns 401`);
    }
    const lockedRes = await fetch(`${baseUrl}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "10.0.1.99" },
      body: JSON.stringify({ email: adminEmail, password: newPassword }),
    });
    assert(lockedRes.status === 429, "Account locked (429) after 5 failed login attempts");

    // -------------------------------------------------------------------------
    // 5. HTML Injection Escaping, Settings Allowlist, & Upload Hardening
    // -------------------------------------------------------------------------
    console.log("\n=== 5. Testing HTML Escaping, Settings Allowlist & Upload Security ===");
    const xssPayload = '<script>alert(1)</script><img src=x onerror="alert(2)">';
    const contactRes = await fetch(`${baseUrl}/api/contact`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "10.0.2.1" },
      body: JSON.stringify({
        name: `Test ${xssPayload}`,
        email: contactEmail,
        phone: `999<script>1</script>`,
        subject: `Subject ${xssPayload}`,
        message: "Hello verification check",
      }),
    });
    assert(contactRes.status === 200, "Contact form submission succeeds");
    const contactJson = await contactRes.json();
    const createdContactId = contactJson.inquiryId;
    createdIds.contacts.push(createdContactId);

    const contactEmails = await EmailLog.find({ contactInquiryId: createdContactId }).lean();
    assert(contactEmails.length >= 2, "Contact inquiry created notification/confirmation/inbound EmailLogs");
    for (const logItem of contactEmails) {
      createdIds.emailLogs.push(logItem._id);
      assert(
        !logItem.htmlBody.includes("<script>alert(1)</script>") &&
          !logItem.htmlBody.includes('<img src=x onerror="alert(2)">'),
        `HTML email template (${logItem.emailType}) escapes raw script/img tags`
      );
    }

    // Settings mass assignment protection
    const currentSettingsDoc = await SiteSettings.findOne().lean();
    const settingsRes = await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: newAdminCookie },
      body: JSON.stringify({
        siteName: currentSettingsDoc?.siteName || "alokworld.in",
        injectedEvilKey: "should_not_persist",
        $set: { hacked: true },
      }),
    });
    assert(settingsRes.status === 200, "PUT /api/settings succeeds with allowlisted fields");
    const updatedSettingsDoc = await SiteSettings.findOne().lean();
    assert(
      updatedSettingsDoc.injectedEvilKey === undefined && updatedSettingsDoc.hacked === undefined,
      "PUT /api/settings strips non-allowlisted / operator keys"
    );

    // Upload disallowed folder and spoofed magic bytes
    const badFolderForm = new FormData();
    badFolderForm.append("file", new Blob([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], { type: "image/png" }), "test.png");
    badFolderForm.append("folder", "../evil_folder");
    const badFolderRes = await fetch(`${baseUrl}/api/upload`, {
      method: "POST",
      headers: { Cookie: newAdminCookie },
      body: badFolderForm,
    });
    assert(badFolderRes.status === 400, "POST /api/upload rejects disallowed folder with 400");

    const spoofedPngForm = new FormData();
    spoofedPngForm.append("file", new Blob(["<html>not an image</html>"], { type: "image/png" }), "fake.png");
    spoofedPngForm.append("folder", "alokworld_uploads");
    const spoofedPngRes = await fetch(`${baseUrl}/api/upload`, {
      method: "POST",
      headers: { Cookie: newAdminCookie },
      body: spoofedPngForm,
    });
    assert(spoofedPngRes.status === 400, "POST /api/upload rejects spoofed PNG magic bytes with 400");

    // -------------------------------------------------------------------------
    // 6. Resend Outbound & Inbound Webhooks Verification
    // -------------------------------------------------------------------------
    console.log("\n=== 6. Testing Resend Outbound & Inbound Webhooks ===");
    const unauthWebhookRes = await fetch(`${baseUrl}/api/webhooks/resend`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "email.delivered", data: { email_id: notifMsgId } }),
    });
    assert(unauthWebhookRes.status === 401, "Unauthenticated POST /api/webhooks/resend rejected with 401");

    const unauthInboundRes = await fetch(`${baseUrl}/api/webhooks/inbound-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "email.received", data: { email_id: inboundEmailId } }),
    });
    assert(unauthInboundRes.status === 401, "Unauthenticated POST /api/webhooks/inbound-email rejected with 401");

    // Forged Svix signature & stale timestamp (>5 min)
    const staleBody = JSON.stringify({ type: "email.delivered", data: { email_id: notifMsgId } });
    const staleHeaders = signSvixHeaders(staleBody, TEST_WEBHOOK_SECRET, {
      svixTimestamp: String(Math.floor(Date.now() / 1000) - 600),
    });
    const staleRes = await fetch(`${baseUrl}/api/webhooks/resend`, {
      method: "POST",
      headers: staleHeaders,
      body: staleBody,
    });
    assert(staleRes.status === 401, "Expired Svix timestamp (>5 min) rejected with 401");

    const wrongSigHeaders = signSvixHeaders(staleBody, "whsec_" + Buffer.from("wrong_secret_key_bytes_1234567890").toString("base64"));
    const wrongSigRes = await fetch(`${baseUrl}/api/webhooks/resend`, {
      method: "POST",
      headers: wrongSigHeaders,
      body: staleBody,
    });
    assert(wrongSigRes.status === 401, "Invalid Svix signature rejected with 401");

    // Seed linked Contact + outbound EmailLogs for webhook lifecycle tests
    const webhookContact = await Contact.create({
      name: "Webhook Test Contact",
      email: contactEmail,
      phone: "9876543210",
      subject: "Webhook Sync Test",
      message: "Testing Resend webhook status sync",
      notificationStatus: "pending",
      notificationMessageId: notifMsgId,
      confirmationStatus: "pending",
      confirmationMessageId: confMsgId,
    });
    createdIds.contacts.push(webhookContact._id);

    const notifLog = await EmailLog.create({
      direction: "outbound",
      emailType: "contact_notification",
      from: "contact@alokworld.in",
      to: ["admin@alokworld.in"],
      subject: "Webhook Notification",
      providerMessageId: notifMsgId,
      status: "processing",
      contactInquiryId: webhookContact._id,
    });
    createdIds.emailLogs.push(notifLog._id);

    const confLog = await EmailLog.create({
      direction: "outbound",
      emailType: "visitor_confirmation",
      from: "contact@alokworld.in",
      to: [contactEmail],
      subject: "Webhook Confirmation",
      providerMessageId: confMsgId,
      status: "sent",
      contactInquiryId: webhookContact._id,
    });
    createdIds.emailLogs.push(confLog._id);

    // Trigger valid outbound sequence: sent -> delivery_delayed -> delivered -> out-of-order sent -> opened -> clicked
    const outboundEvents = [
      { type: "email.sent", data: { email_id: notifMsgId } },
      { type: "email.delivery_delayed", data: { email_id: notifMsgId, reason: "Greylisted" } },
      { type: "email.delivered", data: { email_id: notifMsgId } },
      { type: "email.sent", data: { email_id: notifMsgId } }, // out-of-order should NOT downgrade delivered
      { type: "email.opened", data: { email_id: notifMsgId } },
      { type: "email.clicked", data: { email_id: notifMsgId, click: { link: "https://alokworld.in/directory" } } },
    ];

    let openSvixHeaders = null;
    for (let i = 0; i < outboundEvents.length; i++) {
      const payloadStr = JSON.stringify({
        ...outboundEvents[i],
        created_at: new Date().toISOString(),
      });
      const hdrs = signSvixHeaders(payloadStr);
      if (outboundEvents[i].type === "email.opened") {
        openSvixHeaders = { hdrs, payloadStr };
      }
      const res = await fetch(`${baseUrl}/api/webhooks/resend`, {
        method: "POST",
        headers: hdrs,
        body: payloadStr,
      });
      assert(res.status === 200, `Outbound webhook ${outboundEvents[i].type} accepted (200)`);
    }

    // Replay identical email.opened svix-id to verify idempotency
    const replayOpenRes = await fetch(`${baseUrl}/api/webhooks/resend`, {
      method: "POST",
      headers: openSvixHeaders.hdrs,
      body: openSvixHeaders.payloadStr,
    });
    const replayOpenJson = await replayOpenRes.json();
    assert(replayOpenRes.status === 200 && replayOpenJson.duplicate === true, "Replayed Svix webhook event marked duplicate=true");

    const updatedNotifLog = await EmailLog.findById(notifLog._id).lean();
    assert(updatedNotifLog.status === "delivered", "EmailLog remains 'delivered' after out-of-order email.sent");
    assert(updatedNotifLog.metadata?.openCount === 1, "Idempotent openCount === 1 after replay");
    assert(updatedNotifLog.metadata?.clickCount === 1, "Click event recorded (clickCount === 1)");

    const syncedContactAfterDeliver = await Contact.findById(webhookContact._id).lean();
    assert(
      syncedContactAfterDeliver.notificationStatus === "delivered",
      "Contact.notificationStatus synced to 'delivered'"
    );

    // Test bounced / complained / failed on confirmation log
    for (const [evType, expectedStatus, extra] of [
      ["email.failed", "failed", { failed: { reason: "Mailbox full" } }],
      ["email.bounced", "bounced", { bounce: { message: "550 No such user", subType: "General", type: "Permanent" } }],
      ["email.complained", "complained", {}],
    ]) {
      const payloadStr = JSON.stringify({
        type: evType,
        created_at: new Date().toISOString(),
        data: { email_id: confMsgId, ...extra },
      });
      const res = await fetch(`${baseUrl}/api/webhooks/resend`, {
        method: "POST",
        headers: signSvixHeaders(payloadStr),
        body: payloadStr,
      });
      assert(res.status === 200, `Outbound webhook ${evType} accepted (200)`);
      const doc = await EmailLog.findById(confLog._id).lean();
      assert(doc.status === expectedStatus, `EmailLog updated to '${expectedStatus}'`);
      const cDoc = await Contact.findById(webhookContact._id).lean();
      assert(cDoc.confirmationStatus === expectedStatus, `Contact.confirmationStatus synced to '${expectedStatus}'`);
    }

    // Inbound Resend `email.received` webhook
    const inboundPayloadStr = JSON.stringify({
      type: "email.received",
      created_at: new Date().toISOString(),
      data: {
        email_id: inboundEmailId,
        from: `Test Visitor <${contactEmail}>`,
        to: ["contact@alokworld.in"],
        subject: "Re: Test Security Verification",
      },
    });
    const inboundHdrs = {
      ...signSvixHeaders(inboundPayloadStr),
      "x-secret-probe": "must-not-be-saved",
    };
    const inboundRes = await fetch(`${baseUrl}/api/webhooks/inbound-email`, {
      method: "POST",
      headers: inboundHdrs,
      body: inboundPayloadStr,
    });
    assert(inboundRes.status === 200, "Signed Resend email.received inbound webhook succeeds (200)");
    const inboundJson = await inboundRes.json();
    assert(Boolean(inboundJson.messageId), "Inbound webhook created EmailLog record");
    createdIds.emailLogs.push(inboundJson.messageId);

    const savedInbound = await EmailLog.findById(inboundJson.messageId).lean();
    assert(savedInbound.providerMessageId === inboundEmailId, "Inbound EmailLog records providerMessageId");
    assert(
      savedInbound.htmlBody.includes("<p>Inbound reply body</p>") &&
        !savedInbound.htmlBody.includes("<script>") &&
        !savedInbound.htmlBody.includes("onerror"),
      "Inbound HTML body is sanitized via sanitizeContent()"
    );
    assert(
      String(savedInbound.contactInquiryId) === String(webhookContact._id),
      "Inbound email auto-linked to matching Contact via In-Reply-To / sender"
    );
    assert(
      !savedInbound.metadata?.headers && !JSON.stringify(savedInbound.metadata).includes("must-not-be-saved"),
      "Inbound webhook never persists raw req.headers in metadata"
    );

    // Deduplication check for repeated inbound email.received
    const dupInboundRes = await fetch(`${baseUrl}/api/webhooks/inbound-email`, {
      method: "POST",
      headers: signSvixHeaders(inboundPayloadStr),
      body: inboundPayloadStr,
    });
    const dupInboundJson = await dupInboundRes.json();
    assert(dupInboundRes.status === 200 && dupInboundJson.duplicate === true, "Inbound webhook deduplicates by providerMessageId");

    // Also test email.received routed through /api/webhooks/resend
    const altInboundPayloadStr = JSON.stringify({
      type: "email.received",
      created_at: new Date().toISOString(),
      data: {
        email_id: inboundAltId,
        from: `Test Visitor <${contactEmail}>`,
        to: ["contact@alokworld.in"],
        subject: "Re: Unified Webhook Inbound",
      },
    });
    const altInboundRes = await fetch(`${baseUrl}/api/webhooks/resend`, {
      method: "POST",
      headers: signSvixHeaders(altInboundPayloadStr),
      body: altInboundPayloadStr,
    });
    assert(altInboundRes.status === 200, "Unified /api/webhooks/resend also handles email.received (200)");
    const altInboundJson = await altInboundRes.json();
    if (altInboundJson.messageId) createdIds.emailLogs.push(altInboundJson.messageId);

    console.log("\n🎉 ALL AUTOMATED SECURITY & WEBHOOK VERIFICATION TESTS PASSED!");
  } finally {
    if (failClosedServer) await failClosedServer.stop();
    if (mainServer) await mainServer.stop();

    try {
      await mongoose.connection.dropDatabase();
    } catch (cleanupErr) {
      console.warn("Cleanup notice:", cleanupErr.message);
    }

    await mongoose.disconnect();
  }
}

runTests().catch((err) => {
  console.error("\n❌ VERIFICATION FAILED:", err);
  process.exit(1);
});
