import { defineConfig } from 'vite';

// Relative base so the same build works locally and at /barrens-run/ on GitHub Pages.
export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    sourcemap: false,
    target: 'es2022',
    chunkSizeWarningLimit: 900,
  },
});
