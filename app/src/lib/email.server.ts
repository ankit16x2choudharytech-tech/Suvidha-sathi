import { bindings } from "./bindings.server";

export type TransactionalEmail = {
  to: string;
  subject: string;
  html: string;
  text: string;
  purpose: string;
  attachments?: Array<{ name: string; contentBase64: string }>;
};

export type EmailSendResult = {
  provider: "resend" | "brevo";
  messageId: string | null;
};

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function recordDelivery(input: {
  recipientHash: string;
  purpose: string;
  provider: string;
  status: "sent" | "failed";
  messageId?: string | null;
  failureCode?: string | null;
}): Promise<void> {
  const { DB } = bindings();
  if (!DB) return;
  await DB.prepare(
    `INSERT INTO email_delivery_logs
      (id, recipient_hash, purpose, provider, status, provider_message_id, failure_code)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
  ).bind(
    crypto.randomUUID(),
    input.recipientHash,
    input.purpose.slice(0, 80),
    input.provider,
    input.status,
    input.messageId ?? null,
    input.failureCode ?? null,
  ).run();
}

/** Worker-compatible transactional email adapter. Provider endpoints are fixed, never user supplied. */
export async function sendTransactionalEmail(email: TransactionalEmail): Promise<EmailSendResult> {
  const env = bindings();
  const provider = env.EMAIL_PROVIDER?.toLowerCase();
  const apiKey = env.EMAIL_API_KEY;
  const from = env.EMAIL_FROM;
  const recipientHash = await sha256(normalizeEmail(email.to));

  if ((provider !== "resend" && provider !== "brevo") || !apiKey || !from) {
    await recordDelivery({ recipientHash, purpose: email.purpose, provider: provider ?? "unconfigured", status: "failed", failureCode: "EMAIL_NOT_CONFIGURED" });
    throw new Error("Transactional email is not configured. Configure EMAIL_PROVIDER, EMAIL_API_KEY and EMAIL_FROM.");
  }

  const endpoint = provider === "resend"
    ? "https://api.resend.com/emails"
    : "https://api.brevo.com/v3/smtp/email";
  const body = provider === "resend"
    ? { from, to: [normalizeEmail(email.to)], subject: email.subject, html: email.html, text: email.text, attachments: email.attachments?.map((attachment) => ({ filename: attachment.name, content: attachment.contentBase64 })) }
    : { sender: { email: from, name: "Suvidha Sathi" }, to: [{ email: normalizeEmail(email.to) }], subject: email.subject, htmlContent: email.html, textContent: email.text, attachment: email.attachments?.map((attachment) => ({ name: attachment.name, content: attachment.contentBase64 })) };

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: provider === "resend"
        ? { "content-type": "application/json", authorization: `Bearer ${apiKey}` }
        : { "content-type": "application/json", "api-key": apiKey },
      body: JSON.stringify(body),
    });
  } catch {
    await recordDelivery({ recipientHash, purpose: email.purpose, provider, status: "failed", failureCode: "PROVIDER_NETWORK_ERROR" });
    throw new Error("Email provider could not be reached. Please try again.");
  }

  if (!response.ok) {
    await recordDelivery({ recipientHash, purpose: email.purpose, provider, status: "failed", failureCode: `PROVIDER_HTTP_${response.status}` });
    throw new Error("Email delivery failed. Please try again later.");
  }

  let messageId: string | null = null;
  try {
    const result: unknown = await response.json();
    if (result && typeof result === "object") {
      const candidate = "id" in result ? result.id : "messageId" in result ? result.messageId : null;
      if (typeof candidate === "string") messageId = candidate.slice(0, 200);
    }
  } catch {
    // A successful provider response without a parseable message ID is still a successful send.
  }

  await recordDelivery({ recipientHash, purpose: email.purpose, provider, status: "sent", messageId });
  return { provider, messageId };
}

export async function sendOtpEmail(email: string, code: string, purpose: string): Promise<EmailSendResult> {
  const safeCode = code.replace(/[^0-9]/g, "").slice(0, 6);
  if (safeCode.length !== 6) throw new Error("Invalid one-time code.");
  return sendTransactionalEmail({
    to: email,
    purpose,
    subject: "Your Suvidha Sathi verification code",
    text: `Your Suvidha Sathi verification code is ${safeCode}. It expires in 5 minutes. If you did not request this code, you can ignore this email.`,
    html: `<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;color:#252a27"><h2>Verify your email</h2><p>Use this one-time code to continue:</p><p style="font-size:32px;font-weight:700;letter-spacing:8px">${safeCode}</p><p>This code expires in 5 minutes and can only be used once.</p><p>If you did not request this code, ignore this email.</p><p>— Suvidha Sathi</p></div>`,
  });
}

function escapeEmailHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character] ?? character);
}

export async function sendStaffInviteEmail(input: {
  to: string;
  code: string;
  businessName: string;
  branchName: string;
  roleName: string;
  invitedBy: string;
  activationUrl: string;
}): Promise<EmailSendResult> {
  const safeCode = input.code.replace(/[^0-9]/g, "").slice(0, 6);
  if (safeCode.length !== 6) throw new Error("Invalid invitation code.");
  const business = escapeEmailHtml(input.businessName);
  const branch = escapeEmailHtml(input.branchName);
  const role = escapeEmailHtml(input.roleName);
  const inviter = escapeEmailHtml(input.invitedBy);
  const url = escapeEmailHtml(input.activationUrl);
  return sendTransactionalEmail({
    to: input.to,
    purpose: "staff_invite",
    subject: `You are invited to join ${input.businessName.replace(/[\r\n]+/g, " ").slice(0, 120)} on Suvidha Sathi`,
    text: `${input.invitedBy} invited you to join ${input.businessName} (${input.branchName}) as ${input.roleName}. Your activation code is ${safeCode}. Open ${input.activationUrl} and enter the code within 24 hours. If you did not expect this invitation, ignore this email.`,
    html: `<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;color:#252a27"><h2>You have a team invitation</h2><p><strong>${inviter}</strong> invited you to join <strong>${business}</strong>.</p><p>Branch: ${branch}<br>Role: ${role}</p><p>Open the activation page:</p><p><a href="${url}" style="display:inline-block;padding:12px 18px;background:#193c32;color:#fff;text-decoration:none;border-radius:6px">Accept invitation</a></p><p>Or enter this six-digit code:</p><p style="font-size:32px;font-weight:700;letter-spacing:8px">${safeCode}</p><p>This invitation code expires in 24 hours and can be used only once.</p><p>If you did not expect this invitation, ignore this email.</p><p>— Suvidha Sathi</p></div>`,
  });
}
