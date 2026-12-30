import { appendFileSync, mkdirSync } from "node:fs";
import nodemailer from "nodemailer";
import { DATA_DIR, OTP_INBOX } from "./config.mjs";

export async function sendEmail(to, subject, html) {
  if (!process.env.SMTP_HOST) {
    mkdirSync(DATA_DIR, { recursive: true });
    appendFileSync(
      `${DATA_DIR}/mail-outbox.jsonl`,
      JSON.stringify({ to, subject, html }) + "\n",
      { mode: 0o600 }
    );
    return { local: true };
  }
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === "true",
    ...(process.env.SMTP_USER ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } } : {}),
  });
  return transport.sendMail({
    from: process.env.SMTP_FROM || "Flowsee <noreply@localhost>",
    to,
    subject,
    html,
  });
}

export async function deliverOtp(email, code) {
  console.log(`\n[local-auth] OTP for ${email}: ${code}\n`);
  const line = `${new Date().toISOString()}  OTP for ${email}: ${code}\n`;
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    appendFileSync(OTP_INBOX, line);
  } catch {
    /* console output is enough */
  }
  await sendEmail(
    email,
    "کد تایید ثبت‌نام - FlowSee Studio",
    `
    <div style="font-family: Tahoma, Arial, sans-serif; direction: rtl; text-align: right; max-width: 500px; margin: 0 auto; padding: 20px; border: 1px solid #ddd; border-radius: 8px;">
      <h2 style="color: #f97316;">استودیو فلوسی</h2>
      <p>کد تایید ثبت‌نام شما:</p>
      <div style="font-size: 32px; font-weight: bold; letter-spacing: 8px; color: #f97316; padding: 20px; background: #f5f5f5; border-radius: 8px; text-align: center;">
        ${code}
      </div>
      <p style="color: #666; font-size: 14px;">این کد ظرف ۱۰ دقیقه منقضی می‌شود.</p>
      <hr style="border: none; border-top: 1px solid #eee; margin: 20px 0;">
      <p style="color: #999; font-size: 12px;">اگر شما این درخواست را نداده‌اید، این ایمیل را نادیده بگیرید.</p>
    </div>
    `
  );
}

export async function deliverReset(email, token) {
  const resetUrl = `${process.env.STUDIO_PUBLIC_URL || "http://localhost:5173"}/reset-password?token=${token}`;
  console.log(`\n[local-auth] Password reset for ${email} -> ${resetUrl}\n`);
  const line = `${new Date().toISOString()}  Password reset link for ${email}: ${resetUrl}\n`;
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    appendFileSync(OTP_INBOX, line);
  } catch {
    /* console output is enough */
  }
  await sendEmail(
    email,
    "بازیابی رمز عبور - FlowSee Studio",
    `
    <div style="font-family: Tahoma, Arial, sans-serif; direction: rtl; text-align: right; max-width: 500px; margin: 0 auto; padding: 20px; border: 1px solid #ddd; border-radius: 8px;">
      <h2 style="color: #f97316;">استودیو فلوسی</h2>
      <p>برای بازیابی رمز عبور خود روی دکمه زیر کلیک کنید:</p>
      <a href="${resetUrl}" style="display: inline-block; background: #f97316; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; margin: 20px 0;">بازیابی رمز عبور</a>
      <p style="color: #666; font-size: 14px;">این لینک ظرف ۱ ساعت منقضی می‌شود.</p>
      <hr style="border: none; border-top: 1px solid #eee; margin: 20px 0;">
      <p style="color: #999; font-size: 12px;">اگر شما این درخواست را نداده‌اید، این ایمیل را نادیده بگیرید.</p>
    </div>
    `
  );
  return resetUrl;
}
