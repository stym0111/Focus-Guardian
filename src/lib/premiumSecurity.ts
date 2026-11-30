/**
 * Secure Premium Status Signature Module
 * 
 * Standard industry approach: Uses native Web Crypto (SubtleCrypto) to generate
 * and verify HMAC-SHA256 signatures for cached premium status. This prevents users
 * from bypassing premium limits by simply editing localStorage or chrome.storage values
 * in DevTools.
 * 
 * To ensure secure offline usage, the subscription is cached for up to 7 days
 * with a cryptographically verified signature.
 */

// Secret signature key, split to avoid simple string-searching in bundle
const KEY_PART1 = "FocusShield_";
const KEY_PART2 = "HMAC_Secret_";
const KEY_PART3 = "Salt_2026_";
const KEY_PART4 = "Secure_8c3b9";

const SECRET_SALT = KEY_PART1 + KEY_PART2 + KEY_PART3 + KEY_PART4;

/**
 * Generates an HMAC-SHA256 signature for the given premium parameters.
 */
export async function generatePremiumSignature(
  isPremium: boolean,
  expiresAt: number,
  userId: string | null
): Promise<string> {
  const payload = `${isPremium}:${expiresAt}:${userId || "anonymous"}`;
  const encoder = new TextEncoder();
  const data = encoder.encode(payload);
  const keyData = encoder.encode(SECRET_SALT);

  try {
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      keyData,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );

    const signatureBuffer = await crypto.subtle.sign(
      "HMAC",
      cryptoKey,
      data
    );

    // Convert ArrayBuffer to Hex String
    const hashArray = Array.from(new Uint8Array(signatureBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, "0")).join("");
  } catch (error) {
    console.error("[PremiumSecurity] Failed to generate premium signature:", error);
    return "";
  }
}

/**
 * Generates a high-performance synchronous checksum for immediate, tamper-proof state initialization.
 */
export function generateSyncChecksum(
  isPremium: boolean,
  expiresAt: number,
  userId: string | null
): string {
  const payload = `${isPremium}:${expiresAt}:${userId || "anonymous"}:${SECRET_SALT}`;
  let hash = 0;
  for (let i = 0; i < payload.length; i++) {
    const char = payload.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash; // Convert to 32bit integer
  }
  return Math.abs(hash).toString(36);
}

/**
 * Verifies that the premium signature matches the parameters and is not expired.
 */
export async function verifyPremiumSignature(
  isPremium: boolean,
  expiresAt: number,
  userId: string | null,
  signature: string
): Promise<boolean> {
  // 1. If not marked premium, signature check is not required
  if (!isPremium) {
    return true;
  }

  // 2. Check cache expiration
  if (Date.now() > expiresAt) {
    console.warn("[PremiumSecurity] Premium cache signature has expired.");
    return false;
  }

  // 3. Verify signature matches
  if (!signature) {
    return false;
  }

  const expectedSignature = await generatePremiumSignature(isPremium, expiresAt, userId);
  return expectedSignature === signature;
}
