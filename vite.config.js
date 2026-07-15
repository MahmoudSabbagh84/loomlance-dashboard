import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 5173,
    open: false,
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ['react', 'react-dom', 'react-router-dom'],
          query: ['@tanstack/react-query'],
          supabase: ['@supabase/supabase-js'],
          dnd: ['@dnd-kit/core', '@dnd-kit/sortable', '@dnd-kit/utilities'],
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.js'],
    globals: true,
    // Unit/component tests live under src/. Playwright E2E specs (tests/e2e) run separately.
    include: ['src/**/*.{test,spec}.{js,jsx}', 'supabase/functions/**/*.{test,spec}.{ts,js}'],
    // Edge-function modules import supabase-js via Deno's `jsr:` specifier, which Node/Vitest
    // can't resolve. Map it to the installed npm package so those modules are unit-testable.
    alias: {
      'jsr:@supabase/supabase-js@2': '@supabase/supabase-js',
    },
  },
})
