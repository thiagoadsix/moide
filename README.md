# moIDE

IDE desktop multi-OS para agentes de terminal — **Claude Code primeiro**, extensível a outros (Codex, Gemini CLI, Aider...). Tauri 2 + React no desktop, um daemon Node/TS (`agent-host`) segurando as sessões PTY, e uma costura pronta para tmux.

> **Marca própria, por política da Anthropic:** produtos de terceiros não podem se apresentar como "Claude"/"Claude Code" nem oferecer login de assinatura claude.ai; a autenticação de usuários deve ser via API key (BYOK). Se for renomear de novo no futuro, veja "Renomeando o app" abaixo.

## Arquitetura em 30 segundos

```
┌─ apps/desktop ────────────────────────────────┐
│  Tauri 2 (Rust mínimo: janela + daemon_info)  │
│  React + xterm.js  ── WebSocket ──┐           │
└───────────────────────────────────┼───────────┘
                                    ▼ 127.0.0.1 + token (daemon.json)
┌─ packages/agent-host (daemon Node/TS) ────────┐
│  SessionManager ─ ring buffer p/ replay       │
│  SessionBackendDriver:                        │
│    • pty  ✅ (@lydell/node-pty, ConPTY no Win)│
│    • tmux ✅ (Unix/WSL, tmux ≥ 3.2: sobrevive │
│      a crash do daemon + attach externo)      │
└─ packages/adapters ───────────────────────────┘
   claude-code (detect/launch) · shell · <seu agente aqui>
```

O daemon é desacoplado da janela: fechar a UI **não** mata as sessões (elas vivem enquanto o daemon viver — em qualquer SO). No modo dev, o daemon sobe junto com o `tauri dev`; em produção ele vira sidecar/serviço (fase 3).

## Pré-requisitos

- **Node.js ≥ 20** e **pnpm ≥ 9** (`npm i -g pnpm`)
- **Rust estável** + dependências de sistema do Tauri 2 por SO: siga https://v2.tauri.app/start/prerequisites/ (Linux: `libwebkit2gtk-4.1-dev` etc.; Windows: VS Build Tools C++ + WebView2; macOS: Xcode CLT)
- **Claude Code** (opcional — sem ele o adapter aparece indisponível e o adapter Shell continua funcionando): https://code.claude.com/docs

Não precisa de toolchain C++ para o node-pty: usamos `@lydell/node-pty`, que traz binários pré-compilados para linux/win/mac (x64 e arm64).

## Rodando

```bash
pnpm install
pnpm tauri dev     # sobe daemon + vite + janela Tauri
```

Na janela: informe o diretório do projeto, clique em **Criar sessão · Claude Code** (ou Shell) e o terminal abre no painel. Feche e reabra a janela: a sessão continua lá (replay do scrollback no reattach).

Comandos úteis:

```bash
pnpm typecheck                                   # tsc em todos os pacotes
pnpm daemon                                      # só o daemon (headless)
pnpm --filter @moide/agent-host smoke    # smoke test do daemon via WS
pnpm build                                       # tauri build (bundle por SO)
```

## Como funciona a sessão

1. UI chama o comando Rust `daemon_info` → lê `daemon.json` (porta + token) do diretório de config do SO (`~/.config/moide`, `~/Library/Application Support/moide` ou `%APPDATA%\moide`).
2. UI abre WebSocket em `127.0.0.1:<porta>?token=...` (o daemon nunca escuta na rede; token com permissão 600).
3. `session.create` → adapter resolve o binário (`which/where` + fallbacks do instalador nativo) → `SessionBackendDriver.spawn` cria o PTY.
4. Saída flui por `session.output`; `session.attach` devolve até ~200 KB de scrollback (`session.replay`).

O protocolo inteiro está tipado com zod em `packages/protocol` — UI e daemon validam cada frame.

## Adicionando um novo agente

Crie um arquivo em `packages/adapters/src/` implementando `AgentAdapter` (`detect()` + `launch()` + `authEnvVars`) e registre em `builtinAdapters`. No modo terminal é só isso — PTY, replay, UI e protocolo são genéricos.

## Roadmap

- **Fase 2 — TmuxBackend ✅**: sessões sobrevivem a crash/restart do daemon + attach por terminal externo (macOS/Linux/WSL-nativo). Implementado em `packages/agent-host/src/backends/tmux.ts` — roda um servidor tmux **privado** (socket `-L <APP_DIR_NAME>` + config própria via `-f`), então o `~/.tmux.conf` do usuário não interfere. Requer **tmux ≥ 3.2** (`new-session -e`); no macOS o tmux não vem de fábrica (`brew install tmux`). Auto-detectado no boot; caia para `pty` (e único no Windows). Desative com `backendPreference: 'pty'` nas configurações. Sobrevive a crash do daemon, **não** a logout/reboot (no Linux, cuidado com `KillUserProcesses` do systemd-logind — use `loginctl enable-linger`).
- **Fase 3 — BYOK + distribuição**: chave `ANTHROPIC_API_KEY` no keychain do SO (crate `keyring` via comando Tauri), tela "doctor" (checa claude/git/tmux/WSL), daemon como sidecar empacotado (atenção: node-pty é addon nativo — testar `bun build --compile`/Node SEA cedo; plano B é Node embarcado como resource), CI matrix com `tauri-action`.
- **Depois**: modo estruturado por adapter (Agent SDK / `--output-format stream-json`), git worktrees por sessão, múltiplos painéis.

## Renomeando o app

O nome vive em dois lugares, por motivos diferentes:

- **`app.config.json` (raiz)** — nome exibido (`displayName`, título da janela, marca na Sidebar), diretório de config no disco (`dirName`) e bundle identifier da Tauri (`bundleIdentifier`). Edite esse arquivo e pronto: `scripts/generate-app-config.mjs` propaga os valores para `packages/protocol` (TS, consumido por UI e daemon), para o Rust (`build.rs` gera as mesmas constantes em build-time) e para `tauri.conf.json`. Roda sozinho via hooks `pre*` no `package.json` raiz (`pnpm tauri dev`, `pnpm build` etc. já disparam); para forçar: `pnpm sync-app-config`.
- **Escopo npm (`@moide/*`) e nome do crate Rust (`moide` / `moide_lib`)** — são literais dentro de imports e do `Cargo.toml`, não algo seguro para reescrever a cada build. Para trocar: `node scripts/rename-scope.mjs <novo-nome>` seguido de `pnpm install`. É um codemod único e explícito — revise o diff antes de commitar.

Ícones em `apps/desktop/src-tauri/icons/` continuam manuais (são assets binários, fora do escopo dos scripts acima).

## Troubleshooting

- **"daemon offline" na UI** — o daemon caiu ou `daemon.json` ficou órfão de uma execução anterior. Apague o arquivo no diretório de config e rode de novo; a UI reconecta sozinha (retry de 800 ms).
- **Linux: erro de webkit ao compilar** — instale as libs do guia de pré-requisitos do Tauri (`libwebkit2gtk-4.1-dev`, `libappindicator3-dev`, ...).
- **Windows: "Claude Code" indisponível** — instale via PowerShell (`irm https://claude.ai/install.ps1 | iex`) e tenha o Git for Windows (o Claude Code usa o Git Bash na ferramenta Bash). Reabra o app depois.
- **A sessão interativa do claude reclama de TTY** — rode sempre pelo app (nosso PTY/ConPTY fornece TTY real); dentro de Git Bash puro o CLI dá "Raw mode is not supported".
