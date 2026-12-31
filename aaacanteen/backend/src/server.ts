import 'dotenv/config';
import http from 'node:http';
import cookie from 'cookie-parser';
import { Server } from 'socket.io';
import { createApp } from './app.js';
import { setIo } from './realtime.js';
import { loadUser } from './middleware/auth.js';
import { eq } from 'drizzle-orm';
import { db, schema } from './db/index.js';
import { COOKIE, readSession } from './lib/session.js';
import { startReservationExpiryWorker } from './services/reservationExpiry.js';
import { validateTokenEncryptionKey } from './services/collection.js';

validateTokenEncryptionKey();

const app = createApp();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: process.env.CLIENT_ORIGIN || 'http://localhost:5173', credentials: true } });
// Sockets are authenticated with the same session cookie; rooms are granted only for canteens the user may access.
io.use(async (socket, next) => {
  const raw = socket.handshake.headers.cookie ?? '';
  const token = raw.split(';').map((c) => c.trim()).find((c) => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
  const uid = readSession(token && decodeURIComponent(token));
  const user = uid ? await loadUser(uid) : null;
  if (!user) return next(new Error('unauthenticated'));
  (socket.data as any).user = user; next();
});
io.on('connection', async (socket) => {
  const u = (socket.data as any).user;
  if (u.roles.includes('COLLEGE_ADMIN') && u.collegeId) for (const c of await db.select({ id: schema.canteens.id }).from(schema.canteens).where(eq(schema.canteens.collegeId, u.collegeId))) socket.join(`canteen:${c.id}`);
  socket.join(`user:${u.id}`);
  for (const [canteenId, p] of u.perms) if (p.canKitchen || p.canBill || p.canCollect) socket.join(`canteen:${canteenId}`);
});
setIo(io);
const port = Number(process.env.PORT || 4000);
server.listen(port, () => {
  console.log(`AAACanteen API on :${port}`);
  startReservationExpiryWorker();
});
