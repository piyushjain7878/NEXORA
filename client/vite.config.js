import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development the client calls the API through this proxy, so the browser only ever talks to
// one origin (no CORS round-trips, and cookies stay first-party). The target is the server's
// default PORT from server/.env.example.
const API_DEV_TARGET = 'http://localhost:4000';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: API_DEV_TARGET, changeOrigin: false },
    },
  },
  build: {
    sourcemap: false,
  },
});
