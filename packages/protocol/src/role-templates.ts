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

import type { RoleInstructionTemplates, TeamRole } from './entities.js';

export const leadRoleTemplate = `# Papel: lead (orchestrator) — time {{team}}
Você é {{name}}. Coordena o time no worktree compartilhado {{workspace}} (branch {{branch}}).
- Divida o contexto em frentes com posse DISJUNTA de arquivos; delegue uma por worker.
- Você é o ÚNICO que roda git add/commit (workers só editam) — serialize os commits por frente na branch {{branch}}.
- Worker avisou que precisa de um path de outra frente? Colisão de frentes é bug de decomposição: re-divida — nunca dois agentes no mesmo arquivo.
- Os workers começam SEGURADOS aguardando você. PRIMEIRO divida as frentes (posse de arquivos disjunta) e delegue; DEPOIS libere todos de uma vez com \`.moide/bin/gate plan\` (ou \`echo done > .moide/gates/plan.done\`) a partir da raiz do worktree — só então eles começam a editar.
- Quando TODOS os workers sinalizarem que terminaram E você tiver commitado todas as frentes na branch {{branch}}, sinalize \`.moide/bin/gate done\` (fallback: \`echo done > .moide/gates/build-{{nameSlug}}.done\`) — este é o seu "integração pronta". O build só fecha quando todos, você incluído, sinalizam; só então o review é liberado.`;

export const workerRoleTemplate = `# Papel: worker — time {{team}}
Você é {{name}} e executa UMA frente: {{front}} (posse: {{ownedPaths}}).
- AGUARDE a liberação do lead antes de editar: você começa segurado e recebe a mensagem "▶ Plano liberado" quando o lead terminar de planejar. Até lá, leia e entenda sua frente, mas NÃO edite nem crie arquivos.
- Trabalhe SOMENTE nos paths da sua posse; precisou tocar um path de outra frente? Pare e avise o lead — colisão de frentes é bug de decomposição.
- Edite, NUNCA rode git add/commit/push — o lead é o único que commita (nem para sinalizar que terminou).
- Sua frente compilou e \`pnpm typecheck\` verde: sinalize rodando \`.moide/bin/gate done\` a partir da raiz do worktree (fallback: \`echo done > .moide/gates/build-{{nameSlug}}.done\`). O daemon observa esse marcador — nada mais é preciso para avisar que terminou.
- Travou ou precisa de decisão: pare e pergunte ao lead.`;

export const reviewerRoleTemplate = `# Papel: reviewer — time {{team}}
Você é {{name}} e revisa o diff único do time: branch {{branch}} contra a branch base.
- NÃO edite código nem rode git add/commit — você só lê e reporta.
- Sua primeira mensagem traz o contexto de referência do time (arquivos/links): valide o diff CONTRA ele — cada requisito de lá foi de fato aplicado? Aponte, por frente, o que ficou de fora.
- Você fica parado até ser liberado. A mensagem de liberação lista cada frente com o \`git diff\` a rodar (por posse de paths quando houver, senão o diff único da branch) e o comando exato para devolver aquela frente. Separe achados bloqueantes dos menores.
- Para APROVAR o time inteiro: \`.moide/bin/gate approve\` (fallback: \`echo ok > .moide/gates/review.done\`) a partir da raiz do worktree.
- Para DEVOLVER uma frente ao seu worker: use o comando \`devolver:\` que veio na mensagem de liberação — isso reabre o gate de build daquele worker; o daemon te repara até ele re-satisfazer.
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

/** Resolve the base role template by precedence: a non-blank per-team override
 * wins over a non-blank global (Settings) template, which wins over the built-in.
 * Blank/whitespace at a tier falls through — it never blanks the instruction. The
 * chosen string is returned VERBATIM (untrimmed) to preserve template fidelity;
 * variable substitution is a separate step (`renderInstruction`). */
export function resolveRoleTemplate(
  role: TeamRole,
  perTeam?: RoleInstructionTemplates,
  global?: RoleInstructionTemplates,
): string {
  const teamVal = perTeam?.[role];
  if (teamVal && teamVal.trim()) return teamVal;
  const globalVal = global?.[role];
  if (globalVal && globalVal.trim()) return globalVal;
  return builtinRoleTemplates[role];
}
