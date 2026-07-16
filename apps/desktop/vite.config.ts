import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// This config is loaded by Node's ESM loader, which can't resolve the raw-TS
// `@moide/protocol` package. So the two constants it needs are sourced without
// importing it: `dirName` from app.config.json (the app-name source of truth,
// same file the generated protocol constant derives from) and the daemon.json
// filename as a literal (mirrors DAEMON_INFO_FILE in @moide/protocol).
const DAEMON_INFO_FILE = 'daemon.json';
function appDirName(): string {
  try {
    const cfg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../app.config.json'), 'utf8'),
    ) as { dirName?: string };
    return cfg.dirName ?? 'moide';
  } catch {
    return 'moide';
  }
}

/**
 * Resolves the daemon's config dir the same way the daemon (config.ts) and the
 * Rust side (`dirs::config_dir()`) do — so the dev server reads the SAME
 * daemon.json the daemon just wrote. Kept in sync with agent-host/src/lib/config.ts.
 */
function daemonInfoPath(): string {
  const home = os.homedir();
  // Precedence mirrors agent-host config.ts: explicit instance name >
  // MOIDE_DEV flag (`<app>-dev`) > base app name.
  const dirName =
    process.env.MOIDE_DIR_NAME?.trim() ||
    (process.env.MOIDE_DEV?.trim() ? `${appDirName()}-dev` : appDirName());
  let base: string;
  if (process.platform === 'win32') {
    base = process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming');
  } else if (process.platform === 'darwin') {
    base = path.join(home, 'Library', 'Application Support');
  } else {
    base = process.env.XDG_CONFIG_HOME ?? path.join(home, '.config');
  }
  return path.join(base, dirName, DAEMON_INFO_FILE);
}

/**
 * Dev-only bridge for `pnpm dev:ui` (browser, no Tauri window): the Rust
 * `daemon_info` command doesn't exist in a plain browser, so the DaemonClient
 * fetches `/__daemon_info` instead. This middleware serves the daemon.json the
 * concurrently-started daemon writes on boot. Only runs in the Vite dev server
 * — never in a production bundle.
 */
function daemonInfoDevPlugin(): Plugin {
  return {
    name: 'moide-daemon-info-dev',
    configureServer(server) {
      server.middlewares.use('/__daemon_info', (_req, res) => {
        try {
          const raw = fs.readFileSync(daemonInfoPath(), 'utf8');
          res.setHeader('Content-Type', 'application/json');
          res.end(raw);
        } catch {
          // Daemon not up yet (or no daemon.json): the client retries.
          res.statusCode = 503;
          res.end('{}');
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), daemonInfoDevPlugin()],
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
