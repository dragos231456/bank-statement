import fs from 'node:fs';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The security headers Vercel sends (vercel.json), also on `npm start` (vite preview), so the app is tried
// locally under the same rules: the page may only talk to itself and the exchange-rate API.
// Only preview needs them, and Vercel's build sees its own rewritten vercel.json (without `headers`), so a
// missing file or section must never fail the build.
function previewHeaders(): Record<string, string> {
  try {
    const vercel = JSON.parse(fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')) as { headers?: { headers?: { key: string; value: string }[] }[] };
    return Object.fromEntries((vercel.headers?.[0]?.headers ?? []).map((h) => [h.key, h.value]));
  } catch {
    return {};
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { target: 'es2022' },
  optimizeDeps: { exclude: ['@spend/core'] },
  server: { port: 5174 },
  preview: { port: 5180, headers: previewHeaders() },
});
