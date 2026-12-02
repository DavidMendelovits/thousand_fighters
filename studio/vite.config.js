import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The page is static: it talks to the API under /api, or runs builds in a Web Worker when there is none.
export default defineConfig({
  plugins: [react()],
  worker: { format: 'es' },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 900 },
  server: {
    port: 5173,
    proxy: { '/api': { target: `http://localhost:${process.env.PORT ?? 8787}`, changeOrigin: true } },
  },
})
