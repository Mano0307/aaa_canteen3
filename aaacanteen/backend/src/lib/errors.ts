export class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}
export const bad = (m: string, code?: string) => new HttpError(400, m, code);
export const unauthorized = (m = 'Login required', code = 'UNAUTHENTICATED') => new HttpError(401, m, code);
export const forbidden = (m = 'You do not have permission', code = 'FORBIDDEN') => new HttpError(403, m, code);
export const notFound = (m = 'Not found') => new HttpError(404, m, 'NOT_FOUND');
export const conflict = (m: string, code = 'CONFLICT') => new HttpError(409, m, code);
