// Test-only preload script used by scripts/verify-security-upgrades.mjs
// Intercepts outbound requests to https://api.resend.com/ so verification tests
// do not dispatch real emails or rely on external Resend network calls.

const originalFetch = globalThis.fetch;

globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input?.url || "";

  if (url.startsWith("https://api.resend.com/emails/receiving/")) {
    const emailId = decodeURIComponent(url.split("/").pop() || "");
    const replyTarget = process.env.TEST_RESEND_IN_REPLY_TO || "";
    const sender = process.env.TEST_RESEND_INBOUND_FROM || "Visitor <inbound-test@example.com>";

    const payload = {
      object: "email",
      id: emailId,
      from: sender,
      to: ["contact@alokworld.in"],
      subject: "Re: Test Security Verification",
      created_at: new Date().toISOString(),
      html: '<p>Inbound reply body</p><script>alert("xss")</script><img src="x" onerror="alert(1)" />',
      text: "Inbound reply body",
      message_id: `<${emailId}@inbound.resend.dev>`,
      headers: {
        "in-reply-to": replyTarget ? `<${replyTarget}@resend.dev>` : "",
        "message-id": `<${emailId}@inbound.resend.dev>`,
      },
      attachments: [
        {
          id: "att_1",
          filename: "reply.pdf",
          size: 1024,
          content_type: "application/pdf",
          content_id: null,
          content_disposition: "attachment",
        },
      ],
    };

    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (url === "https://api.resend.com/emails") {
    const fakeId = `re_mock_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    return new Response(JSON.stringify({ id: fakeId }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  return originalFetch(input, init);
};
