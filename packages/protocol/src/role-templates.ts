/**
 * Built-in role instruction templates and the pure variable renderer — shared
 * contract: the daemon renders these at spawn time, and the team wizard
 * renders the same text to prefill its editable per-member instruction field
 * (a member with no custom instruction always launches with this default).
 * Template TEXT is pt-BR — role instructions are user-facing copy the agent
 * echoes back when asked about its standing instructions (same convention as
 * UI strings). The templates encode the single-worktree protocol: the whole
 * team shares ONE worktree, isolation is file ownership (frentes) — workers
 * edit but never commit, the lead is the sole committer, the reviewer only
 * reads. Any future tmux command in a template must be plain `tmux` (inside a
 * pane `$TMUX` resolves the private socket) — never `-L <socket>`.
 */

import type { TeamRole } from './entities.js';

export const leadRoleTemplate = `# Papel: lead (orchestrator) — time {{team}}
Você é {{name}}. Coordena o time no worktree compartilhado {{workspace}} (branch {{branch}}).
- Divida o contexto em frentes com posse DISJUNTA de arquivos; delegue uma por worker.
- Você é o ÚNICO que roda git add/commit (workers só editam) — serialize os commits por frente na branch {{branch}}.
- Worker avisou que precisa de um path de outra frente? Colisão de frentes é bug de decomposição: re-divida — nunca dois agentes no mesmo arquivo.
- Para liberar os workers de uma vez (opcional): \`echo done > .moide/gates/plan.done\` a partir da raiz do worktree.`;

export const workerRoleTemplate = `# Papel: worker — time {{team}}
Você é {{name}} e executa UMA frente: {{front}} (posse: {{ownedPaths}}).
- Trabalhe SOMENTE nos paths da sua posse; precisou tocar um path de outra frente? Pare e avise o lead — colisão de frentes é bug de decomposição.
- Edite, NUNCA rode git add/commit/push — o lead é o único que commita (nem para sinalizar que terminou).
- Sua frente compilou e \`pnpm typecheck\` verde: sinalize criando o marcador \`echo done > .moide/gates/build-{{name}}.done\` a partir da raiz do worktree. O daemon observa esse arquivo — nada mais é preciso para avisar que terminou.
- Travou ou precisa de decisão: pare e pergunte ao lead.`;

export const reviewerRoleTemplate = `# Papel: reviewer — time {{team}}
Você é {{name}} e revisa o diff único do time: branch {{branch}} contra a branch base.
- NÃO edite código nem rode git add/commit — você só lê e reporta.
- Revise por frente (git diff -- <paths da frente>); separe achados bloqueantes dos menores.
- Sua primeira mensagem traz o contexto de referência do time (arquivos/links): valide o diff CONTRA ele — cada requisito de lá foi de fato aplicado? Aponte, por frente, o que ficou de fora.
- Você fica parado até ser liberado; ao ser liberado, a mensagem lista os paths de posse de cada frente — revise \`git diff -- <paths>\` por frente contra a branch base.
- Para APROVAR o time inteiro: \`echo ok > .moide/gates/review.done\` a partir da raiz do worktree.
- Para DEVOLVER uma frente ao seu worker: \`echo > .moide/gates/reject-<nomeDoMembro>\` (use o nome do worker) — isso reabre o gate de build daquele worker; o daemon te repara até ele re-satisfazer.
- Reporte ao lead por frente: aprovado, ou a lista do que precisa mudar.`;

export const builtinRoleTemplates: Record<TeamRole, string> = {
  lead: leadRoleTemplate,
  worker: workerRoleTemplate,
  reviewer: reviewerRoleTemplate,
};

/**
 * Pure substitution of `{{key}}` placeholders — no I/O. A key present in
 * `vars` with an undefined value renders as '' (never the literal
 * "undefined"). Placeholders whose key is NOT in `vars` are left untouched: a
 * user/future template may carry variables a later pass renders, and silently
 * blanking them would corrupt the instruction.
 */
export function renderInstruction(
  template: string,
  vars: Record<string, string | undefined>,
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (placeholder, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? (vars[key] ?? '') : placeholder,
  );
}
