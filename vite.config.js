import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  base: './',
  build: {
    rollupOptions: {
      input: ['index.html', 'panel.html'].map(file => fileURLToPath(new URL(file, import.meta.url))),
    },
  },
});
