import { createHash, createHmac, timingSafeEqual } from "node:crypto";

// headers: Node's req.headers. rawBody: the exact bytes received, before parsing JSON.
export function webhookIsValid(headers, rawBody) {
  const key = process.env.VLOGME_API_KEY;
  if (!key || !Buffer.isBuffer(rawBody) || !headers || typeof headers !== "object") return false;
  const values = name => Object.entries(headers).filter(([header]) => header.toLowerCase() === name).map(([, value]) => value);
  const timestamps = values("x-vlogme-timestamp");
  const signatures = values("x-vlogme-signature");
  if (timestamps.length !== 1 || signatures.length !== 1) return false;
  const [timestamp] = timestamps;
  const [received] = signatures;
  if (typeof timestamp !== "string" || !/^[0-9]{1,12}$/.test(timestamp)) return false;
  if (typeof received !== "string" || !/^v1=[0-9a-f]{64}$/.test(received)) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const signingKey = createHash("sha256").update(key).digest();
  const expected = "v1=" + createHmac("sha256", signingKey).update(timestamp + ".").update(rawBody).digest("hex");
  return timingSafeEqual(Buffer.from(received), Buffer.from(expected));
}

// After verification, parse the body and store its event id durably.
// Acknowledge duplicates without handling the same event again.
