import crypto from 'node:crypto';
const TZ = process.env.APP_TZ || 'Asia/Kolkata';
/** Today's date (YYYY-MM-DD) in the canteen's timezone. */
export const todayStr = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);
const TOKEN_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no O/0/I/1/L
export const newTokenCode = () =>
  Array.from({ length: 6 }, () => TOKEN_ALPHABET[crypto.randomInt(TOKEN_ALPHABET.length)]).join('');
export const money = (n: number | string) => Number(n).toFixed(2);
export const num = (v: unknown) => Number(v);
