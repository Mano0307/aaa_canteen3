import crypto from 'node:crypto';
import { HttpError, bad, conflict } from '../lib/errors.js';

const RAZORPAY_API_BASE = 'https://api.razorpay.com/v1';
const RAZORPAY_TIMEOUT_MS = 10_000;

function isTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: string }).name;
  return name === 'TimeoutError' || name === 'AbortError';
}

export interface RazorpayConfig {
  keyId: string;
  keySecret: string;
}

export interface RazorpayOrderResponse {
  id: string;
  amount: number;
  currency: string;
  receipt?: string;
  status: string;
}

export interface RazorpayPaymentResponse {
  id: string;
  order_id: string | null;
  amount: number;
  currency: string;
  status: string;
  method?: string;
  error_code?: string | null;
  error_description?: string | null;
}

/**
 * Loads Razorpay API credentials from environment variables and enforces Test Mode only.
 */
export function getRazorpayConfig(): RazorpayConfig {
  const keyId = process.env.RAZORPAY_KEY_ID?.trim();
  const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
  if (!keyId || !keySecret) {
    throw new HttpError(503, 'Razorpay is not configured', 'RAZORPAY_NOT_CONFIGURED');
  }
  if (!keyId.startsWith('rzp_test_')) {
    throw bad('Only Razorpay Test Mode keys (rzp_test_*) are allowed', 'LIVE_KEY_FORBIDDEN');
  }
  return { keyId, keySecret };
}

/**
 * Returns Razorpay webhook signing secret or null when unconfigured.
 */
export function getRazorpayWebhookSecret(): string | null {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim();
  return secret || null;
}

/**
 * Converts a non-negative INR decimal amount (up to 2 decimal places) to integer paise.
 */
export function toPaise(amount: string | number): number {
  const raw = typeof amount === 'number' ? amount.toFixed(2) : amount.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) {
    throw bad('Invalid payment amount format', 'INVALID_AMOUNT');
  }
  const [rupees, frac = ''] = raw.split('.');
  const paise = Number(rupees) * 100 + Number(frac.padEnd(2, '0'));
  if (!Number.isSafeInteger(paise) || paise <= 0) {
    throw bad('Payment amount must be greater than zero', 'INVALID_AMOUNT');
  }
  return paise;
}

function authHeader(cfg: RazorpayConfig): string {
  return `Basic ${Buffer.from(`${cfg.keyId}:${cfg.keySecret}`).toString('base64')}`;
}

function timingSafeHexEqual(expectedHex: string, receivedHex: string): boolean {
  if (!/^[a-f0-9]+$/i.test(receivedHex) || receivedHex.length !== expectedHex.length) {
    return false;
  }
  return crypto.timingSafeEqual(
    Buffer.from(expectedHex.toLowerCase(), 'utf8'),
    Buffer.from(receivedHex.toLowerCase(), 'utf8'),
  );
}

/**
 * Verifies Razorpay Checkout signature: HMAC-SHA256("<order_id>|<payment_id>", keySecret).
 */
export function verifyRazorpayPaymentSignature(
  razorpayOrderId: string,
  razorpayPaymentId: string,
  signature: string,
  keySecret: string,
): boolean {
  const expected = crypto
    .createHmac('sha256', keySecret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest('hex');
  return timingSafeHexEqual(expected, signature.trim());
}

/**
 * Verifies Razorpay webhook signature: HMAC-SHA256(rawBody, webhookSecret).
 */
export function verifyRazorpayWebhookSignature(
  rawBody: Buffer,
  signature: string,
  webhookSecret: string,
): boolean {
  const expected = crypto
    .createHmac('sha256', webhookSecret)
    .update(rawBody)
    .digest('hex');
  return timingSafeHexEqual(expected, signature.trim());
}

/**
 * Creates a Razorpay order via the official REST API (Test Mode keys enforced).
 */
export async function createRazorpayOrder(params: {
  amountPaise: number;
  receipt: string;
  notes?: Record<string, string>;
}): Promise<RazorpayOrderResponse> {
  const cfg = getRazorpayConfig();
  if (!Number.isSafeInteger(params.amountPaise) || params.amountPaise <= 0) {
    throw bad('Amount in paise must be a positive integer', 'INVALID_AMOUNT');
  }

  let res: Response;
  try {
    res = await fetch(`${RAZORPAY_API_BASE}/orders`, {
      method: 'POST',
      headers: {
        Authorization: authHeader(cfg),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: params.amountPaise,
        currency: 'INR',
        receipt: params.receipt.slice(0, 40),
        notes: params.notes,
      }),
      signal: AbortSignal.timeout(RAZORPAY_TIMEOUT_MS),
    });
  } catch (err) {
    if (isTimeoutError(err)) {
      throw new HttpError(504, 'Razorpay API request timed out', 'RAZORPAY_TIMEOUT');
    }
    throw new HttpError(502, 'Unable to reach Razorpay API', 'RAZORPAY_UNAVAILABLE');
  }

  if (!res.ok) {
    throw new HttpError(502, 'Failed to create Razorpay order', 'RAZORPAY_ORDER_FAILED');
  }

  let data: Partial<RazorpayOrderResponse>;
  try {
    data = (await res.json()) as Partial<RazorpayOrderResponse>;
  } catch {
    throw new HttpError(502, 'Invalid Razorpay order response', 'RAZORPAY_INVALID_RESPONSE');
  }
  if (
    typeof data.id !== 'string' ||
    !data.id.startsWith('order_') ||
    data.amount !== params.amountPaise ||
    data.currency !== 'INR'
  ) {
    throw conflict('Invalid Razorpay order response', 'RAZORPAY_INVALID_RESPONSE');
  }

  return data as RazorpayOrderResponse;
}

/**
 * Fetches a Razorpay payment from the official REST API to verify authoritative status and amount.
 */
export async function fetchRazorpayPayment(paymentId: string): Promise<RazorpayPaymentResponse> {
  const cfg = getRazorpayConfig();
  if (!/^pay_[A-Za-z0-9]+$/.test(paymentId)) {
    throw bad('Invalid Razorpay payment ID', 'INVALID_PAYMENT_ID');
  }

  let res: Response;
  try {
    res = await fetch(`${RAZORPAY_API_BASE}/payments/${encodeURIComponent(paymentId)}`, {
      method: 'GET',
      headers: {
        Authorization: authHeader(cfg),
      },
      signal: AbortSignal.timeout(RAZORPAY_TIMEOUT_MS),
    });
  } catch (err) {
    if (isTimeoutError(err)) {
      throw new HttpError(504, 'Razorpay API request timed out', 'RAZORPAY_TIMEOUT');
    }
    throw new HttpError(502, 'Unable to reach Razorpay API', 'RAZORPAY_UNAVAILABLE');
  }

  if (res.status === 404) {
    throw bad('Razorpay payment not found', 'PAYMENT_NOT_FOUND');
  }
  if (!res.ok) {
    throw new HttpError(502, 'Failed to verify payment with Razorpay', 'RAZORPAY_FETCH_FAILED');
  }

  let data: Partial<RazorpayPaymentResponse>;
  try {
    data = (await res.json()) as Partial<RazorpayPaymentResponse>;
  } catch {
    throw new HttpError(502, 'Invalid Razorpay payment response', 'RAZORPAY_INVALID_RESPONSE');
  }
  if (
    typeof data.id !== 'string' ||
    typeof data.amount !== 'number' ||
    typeof data.currency !== 'string' ||
    typeof data.status !== 'string'
  ) {
    throw conflict('Invalid Razorpay payment response', 'RAZORPAY_INVALID_RESPONSE');
  }

  return data as RazorpayPaymentResponse;
}
