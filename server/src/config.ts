import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '../..');
export const WEB_DIST = path.join(ROOT, 'web', 'dist');
export const HOST = '127.0.0.1';
export const PORT = Number(process.env.PORT ?? 5180);

