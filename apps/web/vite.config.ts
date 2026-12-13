import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  // Mesh's browser wallet bundle references the Node `global` alias in one dependency.
  // Map it to the browser global so wallet discovery can load in Chromium browsers.
  define: { global: 'globalThis' },
  plugins: [react(), tailwindcss()],
  server: {
    host: true,
    port: 5173,
    strictPort: true,
    proxy: {
      // The browser calls /api/...; Vite forwards it to the Express API without the /api prefix.
      '/api': {
        target: process.env.INVOICE_API_UPSTREAM ?? 'http://localhost:4000',
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
})
