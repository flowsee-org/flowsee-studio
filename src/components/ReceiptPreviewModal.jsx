import { useEffect } from "react";
import { Download, FileText, ShieldAlert, X } from "chatcn-icons/duotone";
import { Button } from "@/components/ui/button";
import { buildReceiptDownloadName, parseSafeReceiptDataUrl } from "@/lib/receipts";

export default function ReceiptPreviewModal({ receiptUrl, title = "رسید", onClose }) {
  const parsed = parseSafeReceiptDataUrl(receiptUrl);
  const downloadName = buildReceiptDownloadName(title, parsed?.extension || "bin");

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === "Escape") onClose?.();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`پیش‌نمایش رسید ${title}`}
    >
      <div
        dir="rtl"
        className="flex max-h-[90dvh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-overlay"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <FileText className="h-5 w-5 shrink-0 text-primary" />
            <div className="min-w-0">
              <h2 className="truncate text-sm font-bold text-foreground sm:text-base">
                پیش‌نمایش رسید
              </h2>
              {title && (
                <p className="truncate text-xs text-muted-foreground">{title}</p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {parsed && (
              <Button asChild size="sm" variant="outline">
                <a href={parsed.url} download={downloadName}>
                  <Download className="h-4 w-4" />
                  <span>دانلود</span>
                </a>
              </Button>
            )}
            <Button
              type="button"
              size="icon"
              variant="ghost"
              onClick={onClose}
              aria-label="بستن پیش‌نمایش رسید"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-auto bg-muted/30 p-4 sm:p-5">
          {!parsed ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-8 text-center">
              <ShieldAlert className="h-8 w-8 text-destructive" />
              <p className="text-sm font-medium text-destructive">
                فرمت این فایل پشتیبانی نمی‌شود یا معتبر نیست.
              </p>
              <p className="text-xs text-muted-foreground">
                فقط فایل‌های JPEG، PNG، WebP و PDF قابل نمایش هستند.
              </p>
            </div>
          ) : parsed.isImage ? (
            <div className="flex items-center justify-center">
              <img
                src={parsed.url}
                alt={`تصویر رسید ${title}`}
                className="max-h-[68dvh] w-auto max-w-full rounded-xl border border-border bg-background object-contain shadow-sm"
              />
            </div>
          ) : (
            <div className="space-y-3">
              <object
                data={parsed.url}
                type="application/pdf"
                aria-label={`فایل PDF رسید ${title}`}
                className="h-[65dvh] w-full rounded-xl border border-border bg-background"
              >
                <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border bg-card p-8 text-center">
                  <FileText className="h-10 w-10 text-muted-foreground" />
                  <p className="text-sm text-muted-foreground">
                    مرورگر شما پیش‌نمایش مستقیم PDF را نمایش نمی‌دهد.
                  </p>
                  <Button asChild size="sm">
                    <a href={parsed.url} download={downloadName}>
                      <Download className="h-4 w-4" />
                      <span>دانلود فایل PDF</span>
                    </a>
                  </Button>
                </div>
              </object>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
