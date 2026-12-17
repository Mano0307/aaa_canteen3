import type { Server } from 'socket.io';
let io: Server | null = null;
export const setIo = (s: Server) => { io = s; };
export const emitToCanteen = (canteenId: string, event: string, payload: unknown) => { io?.to(`canteen:${canteenId}`).emit(event, payload); };
export const emitToUser = (userId: string, event: string, payload: unknown) => { io?.to(`user:${userId}`).emit(event, payload); };
