import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { visualizer } from 'rollup-plugin-visualizer';
import path from 'path';

// This branch is a review artifact. Never promote it to a shared environment.
if (process.env.VERCEL_ENV === 'production' ||
    (process.env.VERCEL_GIT_COMMIT_REF && process.env.VERCEL_GIT_COMMIT_REF !== 'staging-review')) {
  throw new Error('Review builds are restricted to staging-review previews.');
}
const enableSourcemap = false;

export default defineConfig({
  envPrefix: 'ALLTECH_REVIEW_PUBLIC_',
  define: {
    'import.meta.env.VITE_DEMO_MODE': JSON.stringify('true'),
    'import.meta.env.VITE_APP_ENV': JSON.stringify('staging'),
  },
  plugins: [
    react(),
    visualizer({
      filename: 'stats.html',
      gzipSize: true,
      brotliSize: true,
      template: 'treemap',
      emitFile: true
    })
  ],
  server: {
    host: '0.0.0.0',
    port: 5000,
    strictPort: true,
    allowedHosts: true,
    hmr: {
      clientPort: 443
    }
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src')
    }
  },
  base: '/',
  build: {
    sourcemap: enableSourcemap,
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html')
      },
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('recharts')) return 'vendor-recharts';
            if (id.includes('framer-motion')) return 'vendor-motion';
            return 'vendor';
          }
        }
      }
    }
  },
  optimizeDeps: {
    exclude: ['backup_*', 'AlltechMVP-Final']
  }
});
