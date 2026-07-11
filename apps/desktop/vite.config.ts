import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  // Recomendações do Tauri: não limpar a tela (logs do Rust ficam visíveis)
  // e porta fixa — precisa bater com `build.devUrl` no tauri.conf.json.
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
  },
});
