import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import EmailLog from "@/models/EmailLog";
import Contact from "@/models/Contact";
import { recordInboundEmail } from "@/lib/email";
import { sanitizeContent } from "@/lib/auth";
import {
  verifyResendWebhookSignature,
  handleResendInboundEvent,
} from "@/lib/resend-webhook";

export async function POST(req) {
  try {
    const rawBody = await req.text();
    const verification = verifyResendWebhookSignature(req, rawBody);
    if (!verification.ok) {
      return NextResponse.json(
        { error: verification.error },
        { status: verification.status }
      );
    }

    let data = null;
    try {
      data = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
    }

    // Standard Resend email.received webhook payload
    if (data?.type === "email.received") {
      const result = await handleResendInboundEvent(data, verification.svixId);
      return NextResponse.json(result.body, { status: result.status });
    }

    // Direct signed JSON inbound email payload fallback
    const from = String(data?.from || data?.sender || "").trim();
    const to = Array.isArray(data?.to)
      ? data.to.map((addr) => String(addr || "").trim()).filter(Boolean)
      : [String(data?.to || data?.recipient || "").trim()].filter(Boolean);
    const subject = String(data?.subject || "").trim();
    const textBody = String(data?.text || data?.textBody || "");
    const htmlBody = String(data?.html || data?.htmlBody || "");
    const providerMessageId = String(data?.email_id || data?.message_id || data?.id || "").trim();

    if (!from && !subject && !textBody && !htmlBody) {
      return NextResponse.json({ error: "Empty email payload received" }, { status: 400 });
    }

    const conn = await connectDB();
    if (!conn) {
      return NextResponse.json({ error: "Database offline" }, { status: 503 });
    }

    if (providerMessageId) {
      const existing = await EmailLog.findOne({
        direction: "inbound",
        providerMessageId,
      })
        .select("_id")
        .lean();
      if (existing) {
        return NextResponse.json({
          success: true,
          duplicate: true,
          messageId: existing._id,
          status: "received",
        });
      }
    }

    const attachments = Array.isArray(data?.attachments)
      ? data.attachments.map((a) => ({
          filename: String(a?.filename || a?.name || "attachment"),
          contentType: String(a?.contentType || a?.content_type || a?.type || "application/octet-stream"),
          size: Number(a?.size) || 0,
          url: typeof a?.url === "string" ? a.url : typeof a?.download_url === "string" ? a.download_url : "",
        }))
      : [];

    const angleMatch = from.match(/<([^>]+)>/);
    const senderEmail = (angleMatch ? angleMatch[1] : from).trim().toLowerCase();
    let contactInquiryId = null;
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(senderEmail)) {
      const matchedContact = await Contact.findOne({ email: senderEmail })
        .sort({ createdAt: -1 })
        .select("_id")
        .lean();
      contactInquiryId = matchedContact?._id || null;
    }

    const cleanHtml = htmlBody ? sanitizeContent(htmlBody) : "";

    const log = await recordInboundEmail({
      from,
      to,
      subject: subject || "(No Subject)",
      textBody,
      htmlBody: cleanHtml,
      providerMessageId,
      attachments,
      contactInquiryId,
      metadata: {
        source: "signed_inbound_json",
        svixId: verification.svixId,
        receivedAt: new Date().toISOString(),
        senderEmail,
      },
    });

    return NextResponse.json({
      success: true,
      messageId: log._id,
      linkedContactId: contactInquiryId,
      status: "received",
    });
  } catch (err) {
    console.error("Inbound email webhook error:", err.message);
    return NextResponse.json({ error: "Failed to process incoming email" }, { status: 500 });
  }
}
