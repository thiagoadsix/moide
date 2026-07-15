/**
 * Built-in role instruction templates (etapa 1 of tmux-orchestration) and the
 * pure variable renderer. Template TEXT is pt-BR — role instructions are
 * user-facing copy the agent echoes back when asked about its standing
 * instructions (same convention as UI strings). Content baseline is the
 * prototype's `ROLE_INSTR` (prototypes/mockups/tmux-agent-teams/0-journey.html),
 * minus the `wait-for` gate signaling — gates are etapa 4; completion/blockage
 * is reported to the lead in plain language instead. The templates encode the
 * single-worktree protocol (spec TEAM-03 AC4): the whole team shares ONE
 * worktree, isolation is file ownership (frentes) — workers edit but never
 * commit, the lead is the sole committer, the reviewer only reads.
 *
 * TEAM-03 AC5: any future tmux command in a template must be plain `tmux`
 * (inside a pane `$TMUX` resolves the private socket) — never `-L <socket>`.
 */

import type { TeamRole } from '@moide/protocol';

export const leadRoleTemplate = `# Papel: lead (orchestrator) — time {{team}}
Você é {{name}}. Coordena o time no worktree compartilhado {{workspace}} (branch {{branch}}).
- Divida o contexto em frentes com posse DISJUNTA de arquivos; delegue uma por worker.
- Você é o ÚNICO que roda git add/commit (workers só editam) — serialize os commits por frente na branch {{branch}}.
- Worker avisou que precisa de um path de outra frente? Colisão de frentes é bug de decomposição: re-divida — nunca dois agentes no mesmo arquivo.`;

export const workerRoleTemplate = `# Papel: worker — time {{team}}
Você é {{name}} e executa UMA frente: {{front}} (posse: {{ownedPaths}}).
- Trabalhe SOMENTE nos paths da sua posse; precisou tocar um path de outra frente? Pare e avise o lead — colisão de frentes é bug de decomposição.
- Edite, NUNCA rode git add/commit/push — o lead é o único que commita.
- Terminou + typecheck verde: avise o lead.
- Travou ou precisa de decisão: pare e pergunte ao lead.`;

export const reviewerRoleTemplate = `# Papel: reviewer — time {{team}}
Você é {{name}} e revisa o diff único do time: branch {{branch}} contra a branch base.
- NÃO edite código nem rode git add/commit — você só lê e reporta.
- Revise por frente (git diff -- <paths da frente>); separe achados bloqueantes dos menores.
- Reporte ao lead por frente: aprovado, ou a lista do que precisa mudar.`;

export const builtinRoleTemplates: Record<TeamRole, string> = {
  lead: leadRoleTemplate,
  worker: workerRoleTemplate,
  reviewer: reviewerRoleTemplate,
};

/**
 * Pure substitution of `{{key}}` placeholders — no I/O, trivially reusable by
 * the etapa-6 Settings template editor. A key present in `vars` with an
 * undefined value renders as '' (never the literal "undefined" — e.g. a
 * worker without a `front`). Placeholders whose key is NOT in `vars` are left
 * untouched: a user/future template may carry variables a later etapa renders
 * in a second pass, and silently blanking them would corrupt the instruction.
 */
export function renderInstruction(
  template: string,
  vars: Record<string, string | undefined>,
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (placeholder, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? (vars[key] ?? '') : placeholder,
  );
}
