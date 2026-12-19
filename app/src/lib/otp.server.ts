import { bindings } from "./bindings.server";

export type OtpPurpose = "owner_registration" | "owner_login" | "staff_invite" | "customer_action";

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

async function challengeSignature(email: string, purpose: OtpPurpose, code: string, secret: string): Promise<Uint8Array> {
  const key = await hmacKey(secret);
  const message = `${purpose}:${normalizeEmail(email)}:${code}`;
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}

export function generateOtp(): string {
  const values = new Uint32Array(1);
  const ceiling = Math.floor(0x1_0000_0000 / 1_000_000) * 1_000_000;
  do crypto.getRandomValues(values); while (values[0]! >= ceiling);
  return String(values[0]! % 1_000_000).padStart(6, "0");
}

export async function hashOtp(email: string, purpose: OtpPurpose, code: string): Promise<string> {
  const secret = bindings().AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error("AUTH_SECRET must be configured with at least 32 characters.");
  return toHex(await challengeSignature(email, purpose, code, secret));
}

export async function verifyOtpHash(email: string, purpose: OtpPurpose, code: string, storedHex: string): Promise<boolean> {
  const secret = bindings().AUTH_SECRET;
  if (!secret || secret.length < 32 || !/^[a-f0-9]{64}$/i.test(storedHex)) return false;
  const key = await hmacKey(secret);
  const message = `${purpose}:${normalizeEmail(email)}:${code}`;
  const signature = new Uint8Array(storedHex.match(/.{2}/g)!.map((part) => Number.parseInt(part, 16)));
  return crypto.subtle.verify("HMAC", key, signature, new TextEncoder().encode(message));
}
