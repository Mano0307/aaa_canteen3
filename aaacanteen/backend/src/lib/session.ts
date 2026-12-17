import jwt from 'jsonwebtoken';
import type { Response } from 'express';
const SECRET = process.env.JWT_SECRET || 'dev-secret';
if (process.env.NODE_ENV === 'production' && SECRET.length < 32) throw new Error('JWT_SECRET must be >= 32 chars');
export const COOKIE = 'aaac_session';
export const signSession = (userId: string) => jwt.sign({ sub: userId }, SECRET, { expiresIn: '7d' });
export const readSession = (token?: string): string | null => {
  if (!token) return null;
  try { return (jwt.verify(token, SECRET) as { sub: string }).sub; } catch { return null; }
};
export const setSessionCookie = (res: Response, userId: string) =>
  res.cookie(COOKIE, signSession(userId), { httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : process.env.NODE_ENV === 'production', maxAge: 7 * 864e5 });
export const clearSessionCookie = (res: Response) => res.clearCookie(COOKIE);
