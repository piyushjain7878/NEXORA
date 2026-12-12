import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development (and `vite preview` of the production build) the client calls the API through
// this proxy, so the browser only ever talks to one origin (no CORS round-trips, and cookies stay
// first-party). The target defaults to the server's PORT from server/.env.example; set
// NEXORA_API_TARGET to point a second local stack elsewhere (e.g. the browser check).
const API_DEV_TARGET = process.env.NEXORA_API_TARGET ?? 'http://localhost:4000';
const proxy = { '/api': { target: API_DEV_TARGET, changeOrigin: false } };

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    proxy,
  },
  preview: {
    port: 4173,
    strictPort: true,
    proxy,
  },
  build: {
    sourcemap: false,
  },
});
