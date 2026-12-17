import crypto from 'node:crypto';
import nodemailer from 'nodemailer';

const testOtpStore = new Map<string, string>();

export function generateOtp(): string {
  return String(crypto.randomInt(100000, 1000000));
}

export function hashOtp(otp: string): string {
  return crypto.createHash('sha256').update(otp).digest('hex');
}

export function getLastTestOtp(email: string): string | undefined {
  if (process.env.NODE_ENV !== 'test') return undefined;
  return testOtpStore.get(email.toLowerCase());
}

export function isEmailProviderConfigured(): boolean {
  return !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

export async function sendVerificationOtpEmail(to: string, fullName: string, otp: string): Promise<{ delivered: boolean; providerConfigured: boolean }> {
  const normalized = to.trim().toLowerCase();
  if (process.env.NODE_ENV === 'test') {
    testOtpStore.set(normalized, otp);
    return { delivered: true, providerConfigured: false };
  }

  const from = process.env.MAIL_FROM || 'AAACanteen <noreply@aaacet.ac.in>';
  if (!isEmailProviderConfigured()) {
    console.warn(`[email] SMTP not configured; verification OTP generated for ${normalized} (sender: ${from})`);
    return { delivered: false, providerConfigured: false };
  }

  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });

  await transporter.sendMail({
    from,
    to: normalized,
    subject: 'AAACanteen – Verify your Faculty email address',
    text: `Hello ${fullName},\n\nYour AAACanteen email verification code is: ${otp}\n\nThis code expires in 10 minutes.\n\nRegards,\nAAACanteen – AAA College of Engineering and Technology`,
  });

  return { delivered: true, providerConfigured: true };
}
