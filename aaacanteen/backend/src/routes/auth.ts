 import { Router } from 'express';
import { z } from 'zod';
import argon2 from 'argon2';
import { and, eq, sql } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { bad, forbidden, unauthorized, conflict, HttpError } from '../lib/errors.js';
import { clearSessionCookie, setSessionCookie } from '../lib/session.js';
import { requireAuth } from '../middleware/auth.js';
import { generateOtp, hashOtp, sendVerificationOtpEmail } from '../lib/email.js';

const { users, colleges, roles, userRoles, collegeThemes, loginAttempts, emailOtps } = schema;
export const authRouter = Router();

const password = z.string().min(8, 'Min 8 characters').regex(/[A-Za-z]/, 'Needs a letter').regex(/\d/, 'Needs a digit');

// Sign-up needs only name, college email, password and confirmation.
const registerSchema = z.object({
  accountType: z.enum(['STUDENT', 'FACULTY', 'STAFF']),
  fullName: z.string().trim().min(2).max(100),
  email: z.string().trim().toLowerCase().email(),
  collegeId: z.string().uuid(),
  password,
  confirmPassword: z.string(),
});

// Students and faculty are active straight away. Staff wait for the college admin.
// Admin roles can never be self-selected.
authRouter.post('/register', async (req, res) => {
  const b = registerSchema.parse(req.body);
  if (b.password !== b.confirmPassword) throw bad('Passwords do not match');
  const [college] = await db.select().from(colleges).where(eq(colleges.id, b.collegeId));
  if (!college || !college.isActive) throw bad('College not available');
  const domain = (college.emailDomain ?? 'aaacet.ac.in').toLowerCase();
  if (!b.email.endsWith('@' + domain)) throw bad(`Use your college email (@${domain})`, 'EMAIL_DOMAIN');

  const active = b.accountType !== 'STAFF';
  const internalRole = b.accountType === 'FACULTY' ? 'TEACHER' : b.accountType === 'STUDENT' ? 'STUDENT' : null;
  const hash = await argon2.hash(b.password);
  try {
    const user = await db.transaction(async (tx) => {
      const [u] = await tx.insert(users).values({
        collegeId: college.id,
        fullName: b.fullName,
        email: b.email,
        passwordHash: hash,
        status: active ? 'ACTIVE' : 'PENDING',
        requestedRole: internalRole ?? 'FOOD_COUNTER',
        approvedAt: active ? new Date() : null,
      }).returning();
      if (internalRole) {
        const [r] = await tx.select().from(roles).where(eq(roles.code, internalRole));
        await tx.insert(userRoles).values({ userId: u.id, roleId: r.id });
      }
      return u;
    });
    res.status(201).json({
      id: user.id,
      status: user.status,
      message: active
        ? 'Account created.'
        : 'Staff account created. The college admin must approve it before you can log in.',
    });
  } catch (e: any) {
    if (e?.cause?.code === '23505' || e?.code === '23505') throw conflict('This email is already registered', 'DUPLICATE');
    throw e;
  }
});

authRouter.post('/verify-email', async (req, res) => {
  const { email, otp } = z.object({
    email: z.string().trim().toLowerCase().email(),
    otp: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit OTP'),
  }).parse(req.body);
  const [u] = await db.select().from(users).where(eq(users.email, email));
  if (!u) throw bad('Invalid email or OTP', 'INVALID_OTP');
  if (u.status === 'DEACTIVATED' || u.status === 'REJECTED') throw forbidden('Account is not active', 'ACCOUNT_INACTIVE');
  if (u.status === 'ACTIVE' && u.emailVerifiedAt) {
    return void res.json({ ok: true, message: 'Email already verified. You can log in now.' });
  }
  const [record] = await db.select().from(emailOtps)
    .where(and(eq(emailOtps.userId, u.id), eq(emailOtps.otpHash, hashOtp(otp)), sql`${emailOtps.usedAt} is null`))
    .orderBy(sql`${emailOtps.createdAt} desc`)
    .limit(1);
  if (!record || record.expiresAt.getTime() < Date.now()) {
    throw bad('Invalid or expired OTP', 'INVALID_OTP');
  }
  await db.transaction(async (tx) => {
    await tx.update(emailOtps).set({ usedAt: new Date() }).where(eq(emailOtps.id, record.id));
    await tx.update(users).set({
      status: 'ACTIVE',
      emailVerifiedAt: new Date(),
      approvedAt: new Date(),
    }).where(and(eq(users.id, u.id), eq(users.status, 'PENDING')));
    const [r] = await tx.select().from(roles).where(eq(roles.code, 'TEACHER'));
    if (r) await tx.insert(userRoles).values({ userId: u.id, roleId: r.id }).onConflictDoNothing();
  });
  res.json({ ok: true, message: 'Email verified. Your Faculty account is now active and you can log in.' });
});

authRouter.post('/resend-otp', async (req, res) => {
  const { email } = z.object({ email: z.string().trim().toLowerCase().email() }).parse(req.body);
  const [u] = await db.select().from(users).where(eq(users.email, email));
  if (!u || u.status !== 'PENDING' || u.requestedRole !== 'TEACHER') {
    return void res.json({ ok: true, message: 'If a pending Faculty account exists, a new OTP has been sent.' });
  }
  const otp = generateOtp();
  await db.insert(emailOtps).values({
    userId: u.id,
    email: u.email,
    otpHash: hashOtp(otp),
    expiresAt: new Date(Date.now() + 10 * 60e3),
  });
  await sendVerificationOtpEmail(u.email, u.fullName, otp);
  res.json({ ok: true, message: 'A new verification OTP has been sent to your college email.' });
});

// Login limit kept in PostgreSQL: per email+IP, LOGIN_LIMIT failures per 15 minutes.
const LIMIT = Number(process.env.LOGIN_LIMIT || 10);
const DUMMY = await argon2.hash('dummy-password-for-timing');
const WINDOW_MS = 15 * 60e3;

authRouter.post('/login', async (req, res) => {
  const { email, password: pw } = z.object({
    email: z.string().trim().toLowerCase().email(),
    password: z.string().min(1),
  }).parse(req.body);
  const key = `${email}|${req.ip}`;
  const [att] = await db.select().from(loginAttempts).where(eq(loginAttempts.key, key));
  if (att && Date.now() - att.windowStart.getTime() < WINDOW_MS && att.count >= LIMIT) {
    throw new HttpError(429, 'Too many attempts. Try later.', 'RATE_LIMITED');
  }
  const [u] = await db.select().from(users).where(eq(users.email, email));
  const ok = await argon2.verify(u?.passwordHash ?? DUMMY, pw).catch(() => false);
  if (!u || !ok) {
    await db.insert(loginAttempts).values({ key, count: 1, windowStart: new Date() }).onConflictDoUpdate({
      target: loginAttempts.key,
      set: {
        count: sql`case when ${loginAttempts.windowStart} < now() - interval '15 minutes' then 1 else ${loginAttempts.count} + 1 end`,
        windowStart: sql`case when ${loginAttempts.windowStart} < now() - interval '15 minutes' then now() else ${loginAttempts.windowStart} end`,
      },
    });
    throw unauthorized('Invalid email or password', 'BAD_CREDENTIALS');
  }
  await db.delete(loginAttempts).where(eq(loginAttempts.key, key));
  if (u.status === 'PENDING') {
    if (u.requestedRole === 'TEACHER' && !u.emailVerifiedAt) {
      throw forbidden('Please verify your email with the OTP before logging in', 'EMAIL_NOT_VERIFIED');
    }
    throw forbidden('Your account is waiting for admin approval', 'ACCOUNT_PENDING');
  }
  if (u.status !== 'ACTIVE') throw forbidden('Account is not active', 'ACCOUNT_INACTIVE');
  await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, u.id));
  setSessionCookie(res, u.id);
  res.json(await profile(u.id));
});

authRouter.post('/logout', (_req, res) => { clearSessionCookie(res); res.json({ ok: true }); });
authRouter.get('/me', requireAuth, async (req, res) => res.json(await profile(req.user!.id)));
authRouter.put('/me', requireAuth, async (req, res) => {
  const b = z.object({
    fullName: z.string().trim().min(2).max(100).optional(),
    phone: z.string().trim().regex(/^[+\d][\d\s-]{7,14}$/).optional(),
    section: z.string().max(5).optional(),
  }).parse(req.body);
  await db.update(users).set(b).where(eq(users.id, req.user!.id));
  res.json(await profile(req.user!.id));
});

export async function profile(userId: string) {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  const rr = await db.select({ code: roles.code }).from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId)).where(eq(userRoles.userId, userId));
  const perms = await db.select().from(schema.staffCanteenPermissions).where(eq(schema.staffCanteenPermissions.userId, userId));
  const [college] = u.collegeId ? await db.select().from(colleges).where(eq(colleges.id, u.collegeId)) : [];
  const [theme] = u.collegeId ? await db.select().from(collegeThemes).where(eq(collegeThemes.collegeId, u.collegeId)) : [];
  const { passwordHash, ...safe } = u;
  return { ...safe, roles: rr.map((r) => r.code), canteenPermissions: perms, college, theme };
}