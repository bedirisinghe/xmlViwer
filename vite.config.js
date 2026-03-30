import { defineConfig } from 'vite';
import monacoEditorPlugin from 'vite-plugin-monaco-editor';

export default defineConfig({
  root: 'src',
  base: './',
  define: {
    global: 'globalThis',
  },
  resolve: {
    alias: {
      stream: 'stream-browserify',
      buffer: 'buffer',
    },
  },
  optimizeDeps: {
    include: ['stream-browserify', 'buffer', 'sax'],
  },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
  },
  plugins: [
    monacoEditorPlugin({
      languageWorkers: ['editorWorkerService', 'html'],
    }),
  ],
});
