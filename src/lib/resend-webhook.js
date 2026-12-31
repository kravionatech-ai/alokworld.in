import crypto from "crypto";
import { connectDB } from "@/lib/db";
import EmailLog from "@/models/EmailLog";
import Contact from "@/models/Contact";
import { recordInboundEmail } from "@/lib/email";
import { sanitizeContent } from "@/lib/auth";

const SVIX_TIMESTAMP_TOLERANCE_SECONDS = 5 * 60; // 5 minutes
const MAX_PROCESSED_SVIX_IDS = 50;

/**
 * Verifies Resend / Svix HMAC-SHA256 webhook signature against raw request body.
 * Returns { ok: true, svixId, timestamp } or { ok: false, status, error }.
 */
export function verifyResendWebhookSignature(req, rawBody) {
  const secret = process.env.RESEND_WEBHOOK_SECRET?.trim();
  if (!secret) {
    return {
      ok: false,
      status: 503,
      error: "Webhook verification secret (RESEND_WEBHOOK_SECRET) is not configured",
    };
  }

  const svixId = req.headers.get("svix-id")?.trim();
  const svixTimestamp = req.headers.get("svix-timestamp")?.trim();
  const svixSignature = req.headers.get("svix-signature")?.trim();

  if (!svixId || !svixTimestamp || !svixSignature) {
    return { ok: false, status: 401, error: "Missing Svix signature headers" };
  }

  if (!/^\d+$/.test(svixTimestamp)) {
    return { ok: false, status: 401, error: "Invalid Svix timestamp format" };
  }

  const timestampSeconds = Number.parseInt(svixTimestamp, 10);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(timestampSeconds) || Math.abs(nowSeconds - timestampSeconds) > SVIX_TIMESTAMP_TOLERANCE_SECONDS) {
    return { ok: false, status: 401, error: "Svix timestamp outside 5-minute tolerance window" };
  }

  const secretBytes = secret.startsWith("whsec_")
    ? Buffer.from(secret.slice(6), "base64")
    : Buffer.from(secret, "utf8");

  if (!secretBytes || secretBytes.length === 0) {
    return { ok: false, status: 503, error: "Invalid webhook secret configuration" };
  }

  const signedContent = `${svixId}.${svixTimestamp}.${rawBody}`;
  const expectedSigBase64 = crypto
    .createHmac("sha256", secretBytes)
    .update(signedContent, "utf8")
    .digest("base64");
  const expectedBuf = Buffer.from(expectedSigBase64, "base64");

  const signatureEntries = svixSignature.split(/\s+/).filter(Boolean);
  for (const entry of signatureEntries) {
    const commaIdx = entry.indexOf(",");
    if (commaIdx <= 0) continue;
    const version = entry.slice(0, commaIdx);
    const sigPart = entry.slice(commaIdx + 1);
    if (version !== "v1" || !sigPart) continue;

    try {
      const candidateBuf = Buffer.from(sigPart, "base64");
      if (candidateBuf.length === expectedBuf.length && crypto.timingSafeEqual(candidateBuf, expectedBuf)) {
        return { ok: true, svixId, timestamp: timestampSeconds };
      }
    } catch {
      // Continue checking remaining signatures
    }
  }

  return { ok: false, status: 401, error: "Invalid Svix webhook signature" };
}

function getCaseInsensitiveHeader(headersObj, headerName) {
  if (!headersObj || typeof headersObj !== "object") return "";
  const target = headerName.toLowerCase();
  for (const [key, value] of Object.entries(headersObj)) {
    if (key.toLowerCase() === target && value !== undefined && value !== null) {
      return String(value).trim();
    }
  }
  return "";
}

function extractEmailAddress(rawFrom) {
  if (!rawFrom || typeof rawFrom !== "string") return "";
  const angleMatch = rawFrom.match(/<([^>]+)>/);
  const candidate = (angleMatch ? angleMatch[1] : rawFrom).trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate) ? candidate : "";
}

function extractMessageIdCandidates(headerValue) {
  if (!headerValue || typeof headerValue !== "string") return [];
  const tokens = headerValue.split(/\s+/).filter(Boolean);
  const candidates = new Set();
  for (const token of tokens) {
    const stripped = token.replace(/^<|>$/g, "").trim();
    if (!stripped) continue;
    candidates.add(stripped);
    const atIndex = stripped.indexOf("@");
    if (atIndex > 0) {
      candidates.add(stripped.slice(0, atIndex));
    }
  }
  return Array.from(candidates);
}

async function resolveLinkedContactId({ inReplyTo, references, senderEmail }) {
  const idCandidates = [
    ...extractMessageIdCandidates(inReplyTo),
    ...extractMessageIdCandidates(references),
  ];

  if (idCandidates.length > 0) {
    const linkedLog = await EmailLog.findOne({
      providerMessageId: { $in: idCandidates },
      contactInquiryId: { $ne: null },
    })
      .select("contactInquiryId")
      .lean();
    if (linkedLog?.contactInquiryId) {
      return linkedLog.contactInquiryId;
    }

    const linkedContact = await Contact.findOne({
      $or: [
        { notificationMessageId: { $in: idCandidates } },
        { confirmationMessageId: { $in: idCandidates } },
        { "replies.messageId": { $in: idCandidates } },
      ],
    })
      .select("_id")
      .lean();
    if (linkedContact?._id) {
      return linkedContact._id;
    }
  }

  if (senderEmail) {
    const senderContact = await Contact.findOne({ email: senderEmail })
      .sort({ createdAt: -1 })
      .select("_id")
      .lean();
    if (senderContact?._id) {
      return senderContact._id;
    }
  }

  return null;
}

/**
 * Syncs Contact.notificationStatus, Contact.confirmationStatus, and Contact.replies[].status
 * matching providerMessageId without downgrading terminal delivery states.
 */
async function syncLinkedContactDeliveryStatus(emailId, nextStatus, errorMessage = "") {
  if (!emailId || !nextStatus) return;

  const allowedNotificationPredecessors =
    nextStatus === "sent"
      ? ["pending", "delivery_delayed"]
      : nextStatus === "delivery_delayed"
      ? ["pending", "sent"]
      : nextStatus === "delivered"
      ? ["pending", "sent", "delivery_delayed", "failed"]
      : nextStatus === "failed"
      ? ["pending", "sent", "delivery_delayed"]
      : nextStatus === "bounced"
      ? ["pending", "sent", "delivery_delayed", "delivered", "failed"]
      : ["pending", "sent", "delivery_delayed", "delivered", "failed", "bounced"];

  const allowedConfirmationPredecessors =
    nextStatus === "sent"
      ? ["not_applicable", "pending", "delivery_delayed"]
      : nextStatus === "delivery_delayed"
      ? ["not_applicable", "pending", "sent"]
      : nextStatus === "delivered"
      ? ["not_applicable", "pending", "sent", "delivery_delayed", "failed"]
      : nextStatus === "failed"
      ? ["not_applicable", "pending", "sent", "delivery_delayed"]
      : nextStatus === "bounced"
      ? ["not_applicable", "pending", "sent", "delivery_delayed", "delivered", "failed"]
      : ["not_applicable", "pending", "sent", "delivery_delayed", "delivered", "failed", "bounced"];

  const notifUpdate = { $set: { notificationStatus: nextStatus } };
  if (errorMessage) {
    notifUpdate.$set.lastError = errorMessage;
  } else if (nextStatus === "delivered") {
    notifUpdate.$set.lastError = "";
  }

  await Promise.all([
    Contact.updateMany(
      {
        notificationMessageId: emailId,
        notificationStatus: { $in: allowedNotificationPredecessors },
      },
      notifUpdate
    ),
    Contact.updateMany(
      {
        confirmationMessageId: emailId,
        confirmationStatus: { $in: allowedConfirmationPredecessors },
      },
      { $set: { confirmationStatus: nextStatus } }
    ),
    Contact.updateMany(
      { "replies.messageId": emailId },
      { $set: { "replies.$[elem].status": nextStatus } },
      { arrayFilters: [{ "elem.messageId": emailId }] }
    ),
  ]);
}

/**
 * Handles Resend outbound delivery & engagement webhook events idempotently.
 */
export async function handleResendOutboundEvent(event, svixId = "") {
  const eventType = event?.type;
  const emailId = event?.data?.email_id || event?.data?.id;

  if (!eventType || !emailId) {
    return { status: 400, body: { error: "Missing event type or email_id" } };
  }

  const conn = await connectDB();
  if (!conn) {
    return { status: 503, body: { error: "Database offline" } };
  }

  const log = await EmailLog.findOne({ providerMessageId: emailId });
  const eventTime = event.created_at ? new Date(event.created_at) : new Date();
  const idempotencyKey = svixId || `${eventType}:${event.created_at || ""}:${emailId}`;

  if (log) {
    const processed = Array.isArray(log.metadata?.processedWebhookIds)
      ? log.metadata.processedWebhookIds
      : [];

    if (processed.includes(idempotencyKey)) {
      return {
        status: 200,
        body: { success: true, duplicate: true, updatedStatus: log.status },
      };
    }

    let nextContactStatus = null;
    let contactError = "";

    switch (eventType) {
      case "email.sent":
        if (["pending", "processing", "delivery_delayed"].includes(log.status)) {
          log.status = "sent";
        }
        nextContactStatus = "sent";
        break;

      case "email.delivery_delayed":
        if (["pending", "processing", "sent"].includes(log.status)) {
          log.status = "delivery_delayed";
        }
        log.errorMessage = event.data?.reason || "Temporary delivery delay";
        nextContactStatus = "delivery_delayed";
        contactError = log.errorMessage;
        break;

      case "email.delivered":
        if (!["bounced", "complained"].includes(log.status)) {
          log.status = "delivered";
          log.deliveredAt = log.deliveredAt || eventTime;
          if (log.errorMessage === "Temporary delivery delay") {
            log.errorMessage = "";
          }
        }
        nextContactStatus = "delivered";
        break;

      case "email.bounced":
        log.status = "bounced";
        log.bouncedAt = log.bouncedAt || eventTime;
        log.errorMessage =
          event.data?.bounce?.message ||
          event.data?.bounce?.subType ||
          event.data?.bounce_type ||
          "Recipient mailbox bounced";
        nextContactStatus = "bounced";
        contactError = log.errorMessage;
        break;

      case "email.complained":
        log.status = "complained";
        log.errorMessage = "Recipient registered a spam complaint";
        nextContactStatus = "complained";
        contactError = log.errorMessage;
        break;

      case "email.failed":
        if (log.status !== "delivered") {
          log.status = "failed";
        }
        log.errorMessage =
          event.data?.failed?.reason ||
          event.data?.reason ||
          "Email delivery failed";
        nextContactStatus = "failed";
        contactError = log.errorMessage;
        break;

      case "email.opened":
        log.metadata = {
          ...(log.metadata || {}),
          firstOpenedAt: log.metadata?.firstOpenedAt || eventTime,
          lastOpenedAt: eventTime,
          openCount: (Number(log.metadata?.openCount) || 0) + 1,
        };
        break;

      case "email.clicked":
        log.metadata = {
          ...(log.metadata || {}),
          firstClickedAt: log.metadata?.firstClickedAt || eventTime,
          lastClickedAt: eventTime,
          clickCount: (Number(log.metadata?.clickCount) || 0) + 1,
          lastClickedUrl: event.data?.click?.link ? String(event.data.click.link) : log.metadata?.lastClickedUrl || "",
        };
        break;

      default:
        return { status: 200, body: { received: true, ignoredEvent: eventType } };
    }

    const updatedProcessed = [...processed, idempotencyKey].slice(-MAX_PROCESSED_SVIX_IDS);
    log.metadata = {
      ...(log.metadata || {}),
      lastWebhookEvent: eventType,
      lastWebhookAt: eventTime,
      processedWebhookIds: updatedProcessed,
    };
    log.markModified("metadata");
    await log.save();

    if (nextContactStatus) {
      await syncLinkedContactDeliveryStatus(emailId, nextContactStatus, contactError);
    }

    return {
      status: 200,
      body: { success: true, updatedStatus: log.status },
    };
  }

  // Even if EmailLog record wasn't present, still sync any matching Contact record
  const contactStatusMap = {
    "email.sent": "sent",
    "email.delivery_delayed": "delivery_delayed",
    "email.delivered": "delivered",
    "email.bounced": "bounced",
    "email.complained": "complained",
    "email.failed": "failed",
  };
  if (contactStatusMap[eventType]) {
    await syncLinkedContactDeliveryStatus(
      emailId,
      contactStatusMap[eventType],
      event.data?.bounce?.message || event.data?.failed?.reason || ""
    );
  }

  return { status: 200, body: { received: true, matched: false } };
}

/**
 * Handles Resend inbound `email.received` webhook events.
 * Fetches full inbound content via Resend Receiving API, sanitizes HTML,
 * deduplicates by providerMessageId, auto-links Contact, and stores safe metadata only.
 */
export async function handleResendInboundEvent(event, svixId = "") {
  const emailId = event?.data?.email_id;
  if (!emailId || typeof emailId !== "string") {
    return { status: 400, body: { error: "Missing email_id in email.received payload" } };
  }

  const conn = await connectDB();
  if (!conn) {
    return { status: 503, body: { error: "Database offline" } };
  }

  const existing = await EmailLog.findOne({
    direction: "inbound",
    providerMessageId: emailId,
  })
    .select("_id")
    .lean();

  if (existing) {
    return {
      status: 200,
      body: { success: true, duplicate: true, messageId: existing._id, status: "received" },
    };
  }

  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    return { status: 503, body: { error: "RESEND_API_KEY is not configured" } };
  }

  const receivingRes = await fetch(
    `https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
    }
  );

  if (!receivingRes.ok) {
    console.error(`Resend receiving fetch failed for ${emailId}: HTTP ${receivingRes.status}`);
    return { status: 502, body: { error: "Failed to retrieve inbound email from Resend" } };
  }

  const receivedPayload = await receivingRes.json();
  const received = receivedPayload?.data || receivedPayload;

  const from = String(received?.from || event.data?.from || "").trim();
  const toRaw = Array.isArray(received?.to)
    ? received.to
    : Array.isArray(event.data?.to)
    ? event.data.to
    : [];
  const to = toRaw.map((addr) => String(addr || "").trim()).filter(Boolean);
  const subject = String(received?.subject || event.data?.subject || "(No Subject)").trim();
  const textBody = typeof received?.text === "string" ? received.text : "";
  const rawHtml = typeof received?.html === "string" ? received.html : "";
  const cleanHtml = rawHtml ? sanitizeContent(rawHtml) : "";

  const emailHeaders = received?.headers && typeof received.headers === "object" ? received.headers : {};
  const inReplyTo = getCaseInsensitiveHeader(emailHeaders, "in-reply-to");
  const references = getCaseInsensitiveHeader(emailHeaders, "references");
  const messageIdHeader =
    received?.message_id ||
    event.data?.message_id ||
    getCaseInsensitiveHeader(emailHeaders, "message-id");

  const senderEmail = extractEmailAddress(from);
  const contactInquiryId = await resolveLinkedContactId({
    inReplyTo,
    references,
    senderEmail,
  });

  const rawAttachments = Array.isArray(received?.attachments)
    ? received.attachments
    : Array.isArray(event.data?.attachments)
    ? event.data.attachments
    : [];

  const attachments = rawAttachments.map((att) => ({
    filename: String(att?.filename || "attachment"),
    contentType: String(att?.content_type || att?.contentType || "application/octet-stream"),
    size: Number(att?.size) || 0,
    url: typeof att?.download_url === "string" ? att.download_url : "",
  }));

  // Double-check deduplication right before insert
  const duplicateCheck = await EmailLog.findOne({
    direction: "inbound",
    providerMessageId: emailId,
  })
    .select("_id")
    .lean();

  if (duplicateCheck) {
    return {
      status: 200,
      body: { success: true, duplicate: true, messageId: duplicateCheck._id, status: "received" },
    };
  }

  const safeMetadata = {
    source: "resend_inbound",
    svixId: svixId || "",
    receivedAt: received?.created_at || event.created_at || new Date().toISOString(),
    senderEmail,
    messageIdHeader: String(messageIdHeader || ""),
    inReplyTo,
    references,
  };

  const log = await recordInboundEmail({
    from,
    to,
    subject,
    textBody,
    htmlBody: cleanHtml,
    providerMessageId: emailId,
    attachments,
    contactInquiryId,
    metadata: safeMetadata,
  });

  return {
    status: 200,
    body: {
      success: true,
      messageId: log._id,
      linkedContactId: contactInquiryId || null,
      status: "received",
    },
  };
}
