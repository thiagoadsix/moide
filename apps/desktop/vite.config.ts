import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Recomendações do Tauri: não limpar a tela (logs do Rust ficam visíveis)
  // e porta fixa — precisa bater com `build.devUrl` no tauri.conf.json.
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
  },
});
