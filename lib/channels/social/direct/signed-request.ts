/**
 * Verificação de `signed_request` da Meta (HMAC-SHA256 + base64url + timingSafeEqual).
 *
 * Usado nos callbacks obrigatórios de App Review:
 *   - Deauthorize Callback URL
 *   - Data Deletion Request Callback URL
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export interface MetaSignedRequestPayload {
  readonly algorithm?: string;
  readonly issued_at?: number;
  readonly expires?: number;
  readonly user_id?: string;
  readonly [key: string]: unknown;
}

function decodeBase64Url(input: string): Buffer {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + "=".repeat(padLen), "base64");
}

export function parseMetaSignedRequest<T extends MetaSignedRequestPayload = MetaSignedRequestPayload>(
  signedRequest: string | null | undefined,
  appSecret: string | null | undefined,
): T | null {
  if (!signedRequest || !appSecret) return null;
  const trimmed = signedRequest.trim();
  const secret = appSecret.trim();
  if (!trimmed || !secret) return null;

  const parts = trimmed.split(".");
  if (parts.length !== 2) return null;
  const [encodedSig, encodedPayload] = parts;
  if (!encodedSig || !encodedPayload) return null;

  let sigBuf: Buffer;
  try {
    sigBuf = decodeBase64Url(encodedSig);
  } catch {
    return null;
  }

  const expectedBuf = createHmac("sha256", secret).update(encodedPayload, "utf8").digest();
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeBase64Url(encodedPayload).toString("utf8"));
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }

  const obj = parsed as MetaSignedRequestPayload;
  if (obj.algorithm && obj.algorithm.toUpperCase() !== "HMAC-SHA256") {
    return null;
  }

  return obj as T;
}

export async function extractSignedRequestFromBody(req: Request): Promise<string | null> {
  const contentType = (req.headers.get("content-type") ?? "").toLowerCase();
  const raw = await req.text().catch(() => "");
  if (!raw.trim()) return null;

  if (contentType.includes("application/json")) {
    try {
      const json = JSON.parse(raw) as { signed_request?: unknown };
      return typeof json.signed_request === "string" ? json.signed_request : null;
    } catch {
      return null;
    }
  }

  const params = new URLSearchParams(raw);
  const direct = params.get("signed_request");
  if (direct) return direct;

  if (contentType.includes("multipart/form-data")) {
    const match = raw.match(/name="signed_request"\r?\n\r?\n([^\r\n]+)/);
    return match?.[1]?.trim() ?? null;
  }

  return null;
}
