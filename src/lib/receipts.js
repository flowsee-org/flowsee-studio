/**
 * Shared receipt validation and safe preview helpers.
 * Strictly allows only JPEG, PNG, WebP images and PDF documents.
 */

export const MAX_RECEIPT_BYTES = 3 * 1024 * 1024;

export const ALLOWED_RECEIPT_MIMES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
];

export const RECEIPT_ACCEPT_ATTR =
  "image/jpeg,image/png,image/webp,application/pdf,.jpg,.jpeg,.png,.webp,.pdf";

const MIME_EXTENSIONS = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
};

const SAFE_DATA_URL_RE =
  /^data:(image\/jpeg|image\/png|image\/webp|application\/pdf);base64,([A-Za-z0-9+/=\s]+)$/i;

export function parseSafeReceiptDataUrl(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const match = SAFE_DATA_URL_RE.exec(trimmed);
  if (!match) return null;
  const mime = match[1].toLowerCase();
  if (!ALLOWED_RECEIPT_MIMES.includes(mime)) return null;
  const payload = match[2].replace(/\s+/g, "");
  if (!payload) return null;
  return {
    url: `data:${mime};base64,${payload}`,
    mime,
    isImage: mime.startsWith("image/"),
    isPdf: mime === "application/pdf",
    extension: MIME_EXTENSIONS[mime] || "bin",
  };
}

export function isAllowedReceiptMime(mime) {
  const normalized = String(mime || "").split(";")[0].trim().toLowerCase();
  return ALLOWED_RECEIPT_MIMES.includes(normalized);
}

export function buildReceiptDownloadName(title = "receipt", extension = "bin") {
  const cleanTitle = String(title || "receipt")
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "-")
    .slice(0, 60) || "receipt";
  const cleanExt = String(extension || "bin").replace(/[^a-z0-9]/gi, "").toLowerCase() || "bin";
  return `${cleanTitle}.${cleanExt}`;
}
