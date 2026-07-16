import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, GitMerge, ShieldAlert } from 'lucide-react';
import type { GateInfo, GateKind, TeamInfo } from '@moide/protocol';
import { cn } from '../../lib/utils';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';

/** Known `team.merge.result` reason codes → pt-BR copy. An unrecognized reason
 * (a passthrough git message from the daemon) is surfaced verbatim. */
const MERGE_REASONS: Record<string, string> = {
  review_not_satisfied: 'A revisão ainda não foi aprovada.',
  member_working: 'Um membro ainda está trabalhando — aguarde ou interrompa.',
  worktree_dirty: 'O worktree tem alterações não commitadas.',
  base_unreachable: 'A branch base não foi encontrada.',
  team_not_found: 'Time não encontrado.',
  git_unavailable: 'git não está disponível.',
  workspace_not_found: 'Workspace não encontrado.',
};

/** Map a `team.merge.result` reason to display copy, falling back to the raw
 * string for passthrough git errors the daemon forwards untranslated. */
function mergeReasonText(reason: string | undefined): string {
  if (reason === undefined || reason === '') return 'Não foi possível mesclar.';
  return MERGE_REASONS[reason] ?? reason;
}

/** pt-BR label for a gate kind, used in the "Forçar" escape-hatch copy. */
const GATE_KIND_LABEL: Record<GateKind, string> = {
  plan: 'plano',
  build: 'build',
  review: 'revisão',
  merge: 'merge',
};

/** How long a pending "Forçar" confirmation stays armed before resetting. */
const FORCE_CONFIRM_MS = 4000;

interface DoneBandProps {
  team: TeamInfo;
  gates: GateInfo[];
  /** `team.merge` round trip — resolves `{ok:true}` on a landed branch, or
   * `{ok:false, reason}` (a known code or passthrough git message) when
   * blocked. The band stays actionable after a block so the user can retry. */
  onMerge: () => Promise<{ ok: boolean; reason?: string }>;
  /** `team.gate.force` fire-and-forget — overrides a stuck safety gate. No
   * client-side gate mutation happens here; the daemon owns the state. */
  onForceOpen: (kind: GateKind) => void;
}

/**
 * The "team is done" action band: shown once the `review` gate is satisfied,
 * it summarizes the landing (branch → base, member count) and offers the
 * merge action plus a force-open escape hatch for any stuck gate.
 *
 * Presentational only — every action is a callback prop (mirroring
 * TeamRoster's `onBroadcast`); T15 wires the real daemon send + pending map.
 */
export function DoneBand({ team, gates, onMerge, onForceOpen }: DoneBandProps) {
  const reviewGate = gates.find((g) => g.kind === 'review');
  const reviewSatisfied = reviewGate?.state === 'satisfied';
  const stuckGates = gates.filter((g) => g.stuck);
  const alreadyMerged = team.status === 'merged';

  const [merging, setMerging] = useState(false);
  const [merged, setMerged] = useState(alreadyMerged);
  const [reason, setReason] = useState<string | null>(null);

  /** Which gate's "Forçar" is armed (awaiting the confirming second click). */
  const [confirmForceKind, setConfirmForceKind] = useState<GateKind | null>(null);
  const forceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (forceTimer.current) clearTimeout(forceTimer.current);
    },
    [],
  );

  const submitMerge = async () => {
    if (merging || merged) return;
    setMerging(true);
    setReason(null);
    const result = await onMerge();
    setMerging(false);
    if (result.ok) {
      setMerged(true);
      return;
    }
    // Blocked: surface the reason and stay actionable (retryable).
    setReason(mergeReasonText(result.reason));
  };

  const clickForce = (kind: GateKind) => {
    if (confirmForceKind === kind) {
      // Second (confirming) click — fire and disarm.
      if (forceTimer.current) clearTimeout(forceTimer.current);
      setConfirmForceKind(null);
      onForceOpen(kind);
      return;
    }
    // First click — arm the confirmation, auto-disarm after a beat.
    setConfirmForceKind(kind);
    if (forceTimer.current) clearTimeout(forceTimer.current);
    forceTimer.current = setTimeout(() => setConfirmForceKind(null), FORCE_CONFIRM_MS);
  };

  // Nothing to show until review lands or a gate is stuck (the force hatch).
  if (!reviewSatisfied && !merged && stuckGates.length === 0) return null;

  const memberCount = team.members.length;
  const frontCount = new Set(
    team.members.map((m) => m.front).filter((f): f is string => f !== undefined && f !== ''),
  ).size;

  return (
    <section className="mx-4 mt-3 flex flex-none flex-col gap-2 rounded-md border border-border bg-card px-3 py-2.5">
      <div className="flex min-w-0 items-center gap-2">
        {merged ? (
          <CheckCircle2 size={14} className="flex-none text-foreground" aria-hidden />
        ) : (
          <GitMerge size={14} className="flex-none text-muted-foreground" aria-hidden />
        )}
        <strong className="flex-none text-[12.5px] font-semibold text-foreground">
          {merged ? 'Time mesclado' : 'Time pronto'}
        </strong>
        <Badge
          variant="outline"
          className="h-4 flex-none rounded-full px-1.5 font-mono text-[9.5px] text-muted-foreground"
        >
          {memberCount === 1 ? '1 membro' : `${memberCount} membros`}
          {frontCount > 0 ? ` · ${frontCount === 1 ? '1 frente' : `${frontCount} frentes`}` : ''}
        </Badge>
        <span
          className="ml-auto min-w-0 truncate font-mono text-[10.5px] text-muted-foreground"
          title={`${team.branch} → ${team.baseBranch}`}
        >
          {team.branch} → {team.baseBranch}
        </span>
      </div>

      {/* TODO diffstat: etapa 5 ownedPaths + a git-stat message */}

      {!merged ? (
        <div className="flex min-w-0 items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="flex-none cursor-pointer"
            disabled={merging || !reviewSatisfied}
            title={!reviewSatisfied ? 'Aguardando aprovação da revisão' : undefined}
            onClick={() => void submitMerge()}
          >
            <GitMerge size={12} aria-hidden />
            {merging ? 'Mesclando…' : 'Mesclar'}
          </Button>
          {!reviewSatisfied ? (
            <span className="min-w-0 truncate text-[10.5px] text-muted-foreground">
              Aguardando revisão.
            </span>
          ) : reason !== null ? (
            <span className="min-w-0 truncate text-[10.5px] text-destructive" title={reason}>
              {reason}
            </span>
          ) : null}
        </div>
      ) : (
        <p className="m-0 text-[10.5px] text-muted-foreground">
          A branch foi mesclada em {team.baseBranch}.
        </p>
      )}

      {/* Force-open escape hatch — one unobtrusive control per stuck gate, with
          an inline two-step confirm since it overrides a safety gate. */}
      {!merged && stuckGates.length > 0 ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <ShieldAlert size={12} className="flex-none text-muted-foreground" aria-hidden />
          {stuckGates.map((gate) => (
            <Button
              key={gate.kind}
              type="button"
              size="xs"
              variant="ghost"
              className={cn(
                'flex-none cursor-pointer',
                confirmForceKind === gate.kind ? 'text-destructive' : 'text-muted-foreground',
              )}
              onClick={() => clickForce(gate.kind)}
            >
              {confirmForceKind === gate.kind
                ? `Confirmar ${GATE_KIND_LABEL[gate.kind]}?`
                : `Forçar ${GATE_KIND_LABEL[gate.kind]}`}
            </Button>
          ))}
        </div>
      ) : null}
    </section>
  );
}
