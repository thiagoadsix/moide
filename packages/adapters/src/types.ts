/**
 * Contrato de extensibilidade: cada agente de terminal (Claude Code, Codex,
 * Gemini CLI, Aider...) é um `AgentAdapter`. No modo terminal, adicionar um
 * agente novo é só declarar como detectá-lo e como lançá-lo — o resto
 * (PTY, tmux, streaming, UI) é genérico.
 */

export interface LaunchSpec {
  command: string;
  args: string[];
  /** Variáveis extras injetadas no ambiente da sessão (ex.: BYOK). */
  env?: Record<string, string>;
}

export interface AdapterDetection {
  available: boolean;
  version: string | null;
  binaryPath: string | null;
  /** Instrução curta para a UI quando `available === false`. */
  hint: string | null;
}

/** One config value an adapter's Settings UI section exposes. Carries no
 * display text on purpose — the UI derives every label/hint from a fixed
 * i18n key convention (`settings.adapter.<adapterId>.<field.key>.*`, see
 * `SettingsPanel.tsx`), so a new adapter needs zero frontend changes to get
 * a working (if untranslated) Settings section; someone can add copy for it
 * later purely in `translations.ts`. */
export interface SettingsFieldOption {
  value: string;
  /** The Settings UI requires an explicit confirm step before applying this
   * option (see Claude Code's `bypassPermissions`). */
  dangerous?: boolean;
}

export interface SettingsField {
  key: string;
  type: 'select' | 'text';
  /** Value used when Settings has no entry for this field yet. */
  default: string;
  /** Required for `type: 'select'`, unused for `type: 'text'`. */
  options?: SettingsFieldOption[];
}

export interface AgentAdapter {
  id: string;
  label: string;
  /**
   * Variáveis de ambiente de autenticação que este adapter reconhece.
   * Fase 3 (BYOK): a UI coleta a chave, o daemon guarda no keychain do SO
   * e injeta aqui na hora do launch. Nunca persistir em texto plano.
   */
  authEnvVars: string[];
  detect(): Promise<AdapterDetection>;
  /**
   * `launchOptions` carries this adapter's own `settingsFields` values,
   * keyed by field `key` (e.g. `{ permissionMode: 'acceptEdits' }`) — an
   * adapter that doesn't recognize a key just ignores it, so a stale value
   * left over from a previous version of `settingsFields` never breaks
   * anything. `extraArgs` is a universal raw-CLI-flags passthrough every
   * adapter gets regardless of its own declared fields.
   */
  launch(opts: {
    cwd: string;
    name?: string;
    launchOptions?: Record<string, string>;
    extraArgs?: string[];
    /** The daemon injects `MOIDE_SESSION_ID` + `MOIDE_STATUS_DIR` into the
     * session env regardless; this flag asks the adapter to also wire up
     * whatever *it* needs so the agent writes a usage snapshot to
     * `$MOIDE_STATUS_DIR/$MOIDE_SESSION_ID.json` (Claude Code does this via an
     * injected `statusLine`). Set from `AppSettings.contextIndicator.enabled`.
     * An adapter with no usage mechanism just ignores it. */
    captureUsage?: boolean;
    /** The rendered role instruction a team member launches with. Adapters
     * map it to their own mechanism (Claude Code appends it to the system
     * prompt via `--append-system-prompt`); an adapter with no such
     * mechanism just ignores it. */
    roleInstruction?: string;
  }): Promise<LaunchSpec>;
  /** Turns an adapter-native usage snapshot (whatever it wrote to its status
   * file) into the generic `SessionInfo.usage` bag the UI renders. Optional:
   * an adapter that produces no usage omits it. Return `null` for an
   * unparseable/partial snapshot so the daemon keeps the last good value. */
  parseUsage?(raw: unknown): Record<string, string | number> | null;
  /** Declares this adapter's own Settings UI, if any — omitted (or empty)
   * means no dedicated section beyond the universal "extra arguments"
   * field. The Settings screen renders one section per adapter purely from
   * this array, so adding a new adapter never requires touching
   * `SettingsPanel.tsx`, the protocol, or `SessionManager`. */
  settingsFields?: SettingsField[];
  /** Link to this adapter's own CLI reference — shown as a "Docs" link atop
   * its Settings section, if present. */
  docsUrl?: string;
  /** Whether this adapter's process manages its own terminal title via OSC
   * escape sequences (Claude Code's `-n`/`/rename`), so the daemon should
   * track those updates as the live session title. Omitted/false for a raw
   * shell: its login prompt (oh-my-zsh, starship, ...) emits its own OSC
   * title on every redraw, which would otherwise clobber the assigned
   * session name — see `SessionManager.register()`. */
  dynamicTitle?: boolean;
  /** Raw byte sequence the daemon writes to interrupt this agent
   * (provider-blind); absent falls back to the daemon default 0x03 (Ctrl-C).
   * Claude Code uses ESC (0x1b) to stop the current turn without killing the TUI. */
  interruptSequence?: string;
}

export class AdapterUnavailableError extends Error {
  constructor(
    public adapterId: string,
    message: string,
  ) {
    super(message);
    this.name = 'AdapterUnavailableError';
  }
}
