import test from "node:test";
import assert from "node:assert/strict";
import {
  ALLOWED_RECEIPT_MIMES,
  parseSafeReceiptDataUrl,
  parseSafeReceiptUrl,
  isAllowedReceiptMime,
  buildReceiptDownloadName,
} from "./receipts.js";

test("parseSafeReceiptDataUrl accepts only JPEG, PNG, WebP and PDF base64 data URLs", () => {
  const png = parseSafeReceiptDataUrl("data:image/png;base64,iVBORw0KGgo=");
  assert.ok(png);
  assert.equal(png.mime, "image/png");
  assert.equal(png.isImage, true);
  assert.equal(png.isPdf, false);
  assert.equal(png.extension, "png");
  assert.equal(png.requiresAuth, false);

  const jpg = parseSafeReceiptDataUrl("data:IMAGE/JPEG;base64,/9j/4AAQ");
  assert.ok(jpg);
  assert.equal(jpg.mime, "image/jpeg");
  assert.equal(jpg.extension, "jpg");

  const webp = parseSafeReceiptDataUrl("data:image/webp;base64,UklGR");
  assert.ok(webp);
  assert.equal(webp.mime, "image/webp");
  assert.equal(webp.extension, "webp");

  const pdf = parseSafeReceiptDataUrl("data:application/pdf;base64,JVBERi0xLjQ=");
  assert.ok(pdf);
  assert.equal(pdf.mime, "application/pdf");
  assert.equal(pdf.isImage, false);
  assert.equal(pdf.isPdf, true);
  assert.equal(pdf.extension, "pdf");
});

test("parseSafeReceiptDataUrl rejects SVG, HTML, JS, empty payloads and non-data URLs", () => {
  assert.equal(parseSafeReceiptDataUrl("data:image/svg+xml;base64,PHN2Zz4="), null);
  assert.equal(parseSafeReceiptDataUrl("data:text/html;base64,PHNjcmlwdD4="), null);
  assert.equal(parseSafeReceiptDataUrl("data:text/javascript;base64,YWxlcnQoMSk="), null);
  assert.equal(parseSafeReceiptDataUrl("javascript:alert(1)"), null);
  assert.equal(parseSafeReceiptDataUrl("https://evil.example/a.png"), null);
  assert.equal(parseSafeReceiptDataUrl("data:image/png;base64,"), null);
  assert.equal(parseSafeReceiptDataUrl(""), null);
  assert.equal(parseSafeReceiptDataUrl(null), null);
});

test("parseSafeReceiptUrl accepts disk-backed UUID /api/files URLs and legacy data URLs", () => {
  const fileImg = parseSafeReceiptUrl("/api/files/123e4567-e89b-12d3-a456-426614174000.png");
  assert.ok(fileImg);
  assert.equal(fileImg.source, "file");
  assert.equal(fileImg.requiresAuth, true);
  assert.equal(fileImg.mime, "image/png");
  assert.equal(fileImg.isImage, true);
  assert.equal(fileImg.extension, "png");

  const filePdf = parseSafeReceiptUrl("/api/files/123e4567-e89b-12d3-a456-426614174000.pdf");
  assert.ok(filePdf);
  assert.equal(filePdf.isPdf, true);
  assert.equal(filePdf.requiresAuth, true);

  const legacy = parseSafeReceiptUrl("data:image/png;base64,iVBORw0KGgo=");
  assert.ok(legacy);
  assert.equal(legacy.source, "data");
  assert.equal(legacy.requiresAuth, false);

  // Path traversal and unsafe extensions rejected
  assert.equal(parseSafeReceiptUrl("/api/files/../db.json"), null);
  assert.equal(parseSafeReceiptUrl("/api/files/123e4567-e89b-12d3-a456-426614174000.svg"), null);
  assert.equal(parseSafeReceiptUrl("/api/files/not-a-uuid.png"), null);
  assert.equal(parseSafeReceiptUrl("/api/files/123e4567-e89b-12d3-a456-426614174000.png?x=1"), null);
  assert.equal(parseSafeReceiptUrl("https://evil.example/api/files/123e4567-e89b-12d3-a456-426614174000.png"), null);
});

test("isAllowedReceiptMime normalizes parameters and checks allowlist", () => {
  for (const mime of ALLOWED_RECEIPT_MIMES) {
    assert.equal(isAllowedReceiptMime(mime), true);
  }
  assert.equal(isAllowedReceiptMime("image/png; charset=binary"), true);
  assert.equal(isAllowedReceiptMime("image/svg+xml"), false);
  assert.equal(isAllowedReceiptMime("text/html"), false);
  assert.equal(isAllowedReceiptMime("text/plain"), false);
});

test("buildReceiptDownloadName sanitizes filename and preserves extension", () => {
  assert.equal(buildReceiptDownloadName("رسید اینترنت / مهر", "pdf"), "رسید-اینترنت---مهر.pdf");
  assert.equal(buildReceiptDownloadName("", "png"), "receipt.png");
});
