import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { UPLOADS_DIR } from "./config.mjs";

export const MAX_UPLOAD_BYTES = 3 * 1024 * 1024;

export const ALLOWED_UPLOAD_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
]);

const MIME_TO_EXT = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
};

const EXT_TO_MIME = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
};

export const SAFE_STORED_FILENAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|pdf)$/i;

export function normalizeUploadMime(rawMime) {
  return String(rawMime || "").split(";")[0].trim().toLowerCase();
}

export function matchesFileSignature(mime, data) {
  if (!Buffer.isBuffer(data) || data.length === 0) return false;
  if (mime === "image/jpeg") {
    return data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  }
  if (mime === "image/png") {
    return (
      data.length >= 8 &&
      data[0] === 0x89 &&
      data[1] === 0x50 &&
      data[2] === 0x4e &&
      data[3] === 0x47 &&
      data[4] === 0x0d &&
      data[5] === 0x0a &&
      data[6] === 0x1a &&
      data[7] === 0x0a
    );
  }
  if (mime === "image/webp") {
    return (
      data.length >= 12 &&
      data.subarray(0, 4).toString("ascii") === "RIFF" &&
      data.subarray(8, 12).toString("ascii") === "WEBP"
    );
  }
  if (mime === "application/pdf") {
    return data.length >= 5 && data.subarray(0, 5).toString("ascii") === "%PDF-";
  }
  return false;
}

export function saveUploadToDisk(mime, data) {
  const ext = MIME_TO_EXT[mime];
  if (!ext) throw Object.assign(new Error("Unsupported file type"), { status: 400 });
  mkdirSync(UPLOADS_DIR, { recursive: true, mode: 0o700 });
  const filename = `${randomUUID()}.${ext}`;
  const target = resolve(UPLOADS_DIR, filename);
  if (!target.startsWith(resolve(UPLOADS_DIR) + sep)) {
    throw Object.assign(new Error("Invalid upload path"), { status: 400 });
  }
  writeFileSync(target, data, { mode: 0o600 });
  return { filename, file_url: `/api/files/${filename}`, mime };
}

export function resolveSafeUpload(filename) {
  const clean = String(filename || "");
  if (!SAFE_STORED_FILENAME_RE.test(clean)) return null;
  const base = resolve(UPLOADS_DIR);
  const full = resolve(base, clean);
  if (!full.startsWith(base + sep)) return null;
  if (!existsSync(full)) return null;
  const mime = EXT_TO_MIME[extname(clean).toLowerCase()];
  if (!mime) return null;
  return { path: full, mime, filename: clean };
}
