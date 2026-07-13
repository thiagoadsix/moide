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
  //
  // A porta é fixa (5273) por padrão, mas `scripts/dev-instance.sh` a
  // sobrescreve via `MOIDE_PORT` para rodar várias worktrees lado a lado
  // sem colidir (o mesmo valor é injetado no `devUrl` do Tauri via --config).
  clearScreen: false,
  server: {
    port: Number(process.env.MOIDE_PORT) || 5273,
    strictPort: true,
  },
});
