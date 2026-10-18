import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { installFiles } from './scripts/pwa/vite-plugin.ts'
import { securityHeaders } from './scripts/security/vite-plugin.ts'

export default defineConfig({
  // installFiles (Prompt 38): the web app manifest, Digital Asset Links and the service worker's build facts.
  // securityHeaders (Prompt 36): the CSP meta tag in every build, and the app's security headers on `vite preview`.
  plugins: [react(), tailwindcss(), installFiles(), securityHeaders()],
  // `npm run dev`: /api goes to the local API server (npm run server:dev), so the app and the API share one origin
  // and its cookies, as they do in production. API_PORT if the server isn't on 3000.
  server: {
    proxy: { '/api': { target: `http://localhost:${process.env.API_PORT ?? 3000}`, changeOrigin: false } },
  },
  // `vite preview` (a local production build, e.g. for a security scan) reaches the API the same way.
  preview: {
    proxy: { '/api': { target: `http://localhost:${process.env.API_PORT ?? 3000}`, changeOrigin: false } },
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@shared': fileURLToPath(new URL('./shared', import.meta.url)),
    },
  },
})
