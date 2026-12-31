import { NextResponse } from "next/server";
import {
  verifyResendWebhookSignature,
  handleResendOutboundEvent,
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

    let event = null;
    try {
      event = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
    }

    if (event?.type === "email.received") {
      const inboundResult = await handleResendInboundEvent(event, verification.svixId);
      return NextResponse.json(inboundResult.body, { status: inboundResult.status });
    }

    const result = await handleResendOutboundEvent(event, verification.svixId);
    return NextResponse.json(result.body, { status: result.status });
  } catch (err) {
    console.error("Resend webhook processing error:", err.message);
    return NextResponse.json({ error: "Webhook processing failed" }, { status: 500 });
  }
}
