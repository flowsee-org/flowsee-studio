import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";

const VAULT_ENC_PREFIX = "enc:v1:";
const VAULT_HKDF_SALT = Buffer.from("flowsee-studio-vault-salt-v1", "utf8");
const VAULT_HKDF_INFO = Buffer.from("vault-value-aes-256-gcm-v1", "utf8");
export const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function randomId(prefix) {
  return `${prefix || "rec"}_${randomBytes(6).toString("hex")}`;
}

export function hashPassword(pw) {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(String(pw), salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(pw, stored) {
  if (!stored) return false;
  const [salt, hash] = String(stored).split(":");
  if (!salt || !hash) return false;
  const storedBuf = Buffer.from(hash, "hex");
  if (storedBuf.length !== 64) return false;
  const candidate = scryptSync(String(pw), salt, 64);
  return timingSafeEqual(candidate, storedBuf);
}

const b64url = (buf) => Buffer.from(buf).toString("base64url");

export function signToken(payload, secret) {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${sig}`;
}

export function verifyToken(token, secret) {
  if (!token) return null;
  const parts = String(token).split(".");
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expect = createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url");
  if (sig.length !== expect.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

export function issueToken(user, secret) {
  const now = Date.now();
  return signToken(
    { sub: user.id, email: user.email, iat: now, version: user.session_version || 0, exp: now + TOKEN_TTL_MS },
    secret
  );
}

export function createVaultCrypto(getFallbackSecret) {
  function getVaultKey() {
    const master = process.env.STUDIO_VAULT_KEY || getFallbackSecret();
    return Buffer.from(hkdfSync("sha256", Buffer.from(String(master), "utf8"), VAULT_HKDF_SALT, VAULT_HKDF_INFO, 32));
  }

  function isEncryptedVaultValue(value) {
    return typeof value === "string" && value.startsWith(VAULT_ENC_PREFIX);
  }

  function encryptVaultValue(plaintext) {
    if (plaintext === undefined || plaintext === null) return plaintext;
    const str = String(plaintext);
    if (str.length === 0) return "";
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", getVaultKey(), iv);
    const ciphertext = Buffer.concat([cipher.update(str, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${VAULT_ENC_PREFIX}${iv.toString("base64url")}:${tag.toString("base64url")}:${ciphertext.toString("base64url")}`;
  }

  function decryptVaultValue(stored) {
    if (stored === undefined || stored === null || stored === "") return "";
    const str = String(stored);
    // Backward-compatible read for legacy plaintext records written before encryption at rest.
    if (!isEncryptedVaultValue(str)) return str;
    const parts = str.slice(VAULT_ENC_PREFIX.length).split(":");
    if (parts.length !== 3) {
      throw Object.assign(new Error("Corrupted encrypted vault value"), { status: 500 });
    }
    const [ivB64, tagB64, ctB64] = parts;
    const iv = Buffer.from(ivB64, "base64url");
    const tag = Buffer.from(tagB64, "base64url");
    const ciphertext = Buffer.from(ctB64, "base64url");
    if (iv.length !== 12 || tag.length !== 16) {
      throw Object.assign(new Error("Corrupted encrypted vault value"), { status: 500 });
    }
    try {
      const decipher = createDecipheriv("aes-256-gcm", getVaultKey(), iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    } catch {
      throw Object.assign(new Error("Failed to decrypt vault value"), { status: 500 });
    }
  }

  function hasStoredVaultValue(rec) {
    return Boolean(rec && rec.value !== undefined && rec.value !== null && String(rec.value).length > 0);
  }

  function redactVaultRecord(rec) {
    if (!rec) return rec;
    const { value: _secret, ...rest } = rec;
    return { ...rest, has_value: hasStoredVaultValue(rec) };
  }

  function revealVaultRecord(rec) {
    if (!rec) return rec;
    const hasValue = hasStoredVaultValue(rec);
    return { ...rec, value: hasValue ? decryptVaultValue(rec.value) : "", has_value: hasValue };
  }

  return {
    getVaultKey,
    isEncryptedVaultValue,
    encryptVaultValue,
    decryptVaultValue,
    hasStoredVaultValue,
    redactVaultRecord,
    revealVaultRecord,
  };
}
