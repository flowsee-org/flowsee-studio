/**
 * Shared receipt validation and safe preview helpers.
 * Strictly allows only JPEG, PNG, WebP images and PDF documents,
 * whether stored as disk-backed /api/files/<uuid>.<ext> URLs or legacy base64 data URLs.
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

const EXT_MIMES = {
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  pdf: "application/pdf",
};

const SAFE_DATA_URL_RE =
  /^data:(image\/jpeg|image\/png|image\/webp|application\/pdf);base64,([A-Za-z0-9+/=\s]+)$/i;

const SAFE_FILE_URL_RE =
  /^\/api\/files\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|pdf))$/i;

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
    source: "data",
    requiresAuth: false,
    url: `data:${mime};base64,${payload}`,
    mime,
    isImage: mime.startsWith("image/"),
    isPdf: mime === "application/pdf",
    extension: MIME_EXTENSIONS[mime] || "bin",
  };
}

export function parseSafeReceiptUrl(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const fileMatch = SAFE_FILE_URL_RE.exec(trimmed);
  if (fileMatch) {
    const filename = fileMatch[1];
    const extension = fileMatch[2].toLowerCase();
    const mime = EXT_MIMES[extension];
    if (!mime || !ALLOWED_RECEIPT_MIMES.includes(mime)) return null;
    return {
      source: "file",
      requiresAuth: true,
      url: `/api/files/${filename}`,
      filename,
      mime,
      isImage: mime.startsWith("image/"),
      isPdf: mime === "application/pdf",
      extension,
    };
  }

  return parseSafeReceiptDataUrl(trimmed);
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
