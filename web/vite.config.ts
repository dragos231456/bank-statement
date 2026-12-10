import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/**
 * The page may only talk to itself and the exchange-rate API: whatever happens, statement data can't leave
 * the browser. Written into the built page as a <meta> tag, so it holds on any host (Vercel, `npm start`)
 * without relying on the host's header settings. `wasm-unsafe-eval` is for SQLite (WebAssembly); there are
 * no inline scripts (the theme script is a file). Not in dev: React's refresh script there is inline.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self'",
  "connect-src 'self' https://api.frankfurter.dev",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

function securityMeta(): Plugin {
  return {
    name: 'security-meta',
    apply: 'build',
    transformIndexHtml: () => [
      // First in <head>, so it covers every script after it.
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CONTENT_SECURITY_POLICY }, injectTo: 'head-prepend' },
      { tag: 'meta', attrs: { name: 'referrer', content: 'no-referrer' }, injectTo: 'head-prepend' },
    ],
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), securityMeta()],
  // The static site goes to dist/ at the repository root: where Vercel looks for a Vite app by default.
  build: { target: 'es2022', outDir: '../dist', emptyOutDir: true },
  optimizeDeps: { exclude: ['@spend/core'] },
  server: { port: 5174 },
  preview: { port: 5180 },
});
