import { Fragment } from 'react';
import { Check, CircleDot, TriangleAlert } from 'lucide-react';
import type {
  GateInfo,
  GateKind,
  GateMemberState,
  SessionInfo,
  TeamMemberInfo,
} from '@moide/protocol';
import { slugBranch } from '@moide/protocol';
import { cn } from '../../lib/utils';

/** The four checkpoints, always rendered in lifecycle order. */
const GATE_ORDER: readonly GateKind[] = ['plan', 'build', 'review', 'merge'];

/** pt-BR pill labels for each checkpoint. */
const GATE_LABEL: Record<GateKind, string> = {
  plan: 'plano',
  build: 'build',
  review: 'revisão',
  merge: 'merge',
};

/** Per-slot chip tone. Grayscale-only per DESIGN.md — status reads through
 * lightness, never hue; `failed` is the one exception and reuses
 * `--destructive` (the app's single non-neutral color, error-only). */
const SLOT_TONE: Record<GateMemberState, string> = {
  waiting: 'border-border text-muted-foreground',
  satisfied: 'border-border text-foreground',
  failed: 'border-destructive/40 text-destructive',
  forced: 'border-border text-dim italic',
};

/** pt-BR word for a non-`waiting` slot, shown parenthetically on its chip. */
const SLOT_WORD: Record<GateMemberState, string> = {
  waiting: 'aguardando',
  satisfied: 'pronto',
  failed: 'falhou',
  forced: 'forçado',
};

interface GateBarProps {
  /** Live gate state off `TeamInfo.gates` — rendered as-is (presentational). */
  gates: GateInfo[];
  /** Team roster; used to resolve a gate slot key back to the member for its
   * session id. The daemon keys `GateInfo.members` by `slugMember(member.name)`
   * (= `slugBranch`, see gate-manager.ts), NOT the raw name — so slots are
   * matched against `slugBranch(member.name)`, never `member.name` directly. */
  members: TeamMemberInfo[];
  /** Session records; joined by `member.sessionId` purely to derive the
   * "quieto" silence hint (`activity === 'idle'`) — never a gate state. */
  sessions: SessionInfo[];
}

/**
 * Horizontal lifecycle bar (plan → build → review → merge) for a team's
 * coordination gates. Purely presentational: no daemon calls, no local state.
 * Each checkpoint is a pill; open gates spell out their outstanding members
 * below the bar, with a subtle idle ("quieto") hint per the T8 deferral.
 */
export function GateBar({ gates, members, sessions }: GateBarProps) {
  if (gates.length === 0) return null;

  const byKind = new Map(gates.map((gate) => [gate.kind, gate] as const));
  const present = GATE_ORDER.map((kind) => byKind.get(kind)).filter(
    (gate): gate is GateInfo => gate !== undefined,
  );
  if (present.length === 0) return null;

  /** Slot count for the "N/M" figure — forced members count as satisfied. */
  const counts = (gate: GateInfo) => {
    const entries = Object.entries(gate.members) as [string, GateMemberState][];
    const done = entries.filter(([, s]) => s === 'satisfied' || s === 'forced').length;
    return { total: entries.length, done };
  };

  /** Every slot that is not plainly `satisfied` — the names worth surfacing. */
  const outstandingSlots = (gate: GateInfo) =>
    (Object.entries(gate.members) as [string, GateMemberState][]).filter(
      ([, s]) => s !== 'satisfied',
    );

  /** A joined session sitting `idle` is the silence heuristic (T8): a hint,
   * not a gate state. Absent/exited sessions are never "quiet". The gate slot
   * key is a slug (`slugMember` on the daemon), so match it against the
   * member's slugged name, not the raw one. */
  const isQuiet = (slotKey: string) => {
    const member = members.find((m) => slugBranch(m.name) === slotKey);
    if (!member) return false;
    return sessions.find((s) => s.id === member.sessionId)?.activity === 'idle';
  };

  const needsDetail = (gate: GateInfo) =>
    gate.forced !== undefined || gate.stuck || outstandingSlots(gate).length > 0;

  return (
    <div className="mx-4 mt-3 flex flex-none flex-col gap-1.5">
      {/* The bar itself: a row of pills joined by connectors. A connector
       * brightens once the gate on its left is satisfied. */}
      <div className="flex flex-wrap items-center">
        {present.map((gate, i) => {
          const satisfied = gate.state === 'satisfied';
          const { total, done } = counts(gate);
          return (
            <Fragment key={gate.kind}>
              {i > 0 ? (
                <span
                  className={cn(
                    'h-px w-4 flex-none',
                    present[i - 1].state === 'satisfied' ? 'bg-foreground/40' : 'bg-border',
                  )}
                  aria-hidden
                />
              ) : null}
              <div
                className={cn(
                  'inline-flex flex-none items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10.5px]',
                  gate.stuck
                    ? 'border-destructive/40 text-destructive'
                    : satisfied
                      ? 'border-border text-foreground'
                      : 'border-border text-muted-foreground',
                )}
                title={
                  satisfied
                    ? `${GATE_LABEL[gate.kind]}: pronto`
                    : `${GATE_LABEL[gate.kind]}: aguardando ${done}/${total}`
                }
              >
                {gate.stuck ? (
                  <TriangleAlert size={11} aria-hidden />
                ) : satisfied ? (
                  <Check size={11} aria-hidden />
                ) : (
                  <CircleDot size={11} aria-hidden />
                )}
                <span>{GATE_LABEL[gate.kind]}</span>
                {!satisfied && total > 0 ? (
                  <span className="tabular-nums">
                    {done}/{total}
                  </span>
                ) : null}
                {gate.forced ? <span className="text-dim">· forçado</span> : null}
              </div>
            </Fragment>
          );
        })}
      </div>

      {/* Detail lines: one per gate that has outstanding members, a force
       * record, or a stuck flag. Satisfied lead-only bars render nothing here. */}
      {present.filter(needsDetail).map((gate) => {
        const outstanding = outstandingSlots(gate);
        return (
          <div
            key={gate.kind}
            className="flex flex-wrap items-center gap-1 pl-0.5 font-mono text-[10px]"
          >
            <span className="text-muted-foreground">{GATE_LABEL[gate.kind]}</span>
            {gate.state === 'open' ? (
              <span className="text-muted-foreground">aguardando</span>
            ) : null}
            {outstanding.map(([name, state]) => (
              <span
                key={name}
                className={cn(
                  'inline-flex items-center gap-1 rounded-[4px] border px-1 py-px',
                  SLOT_TONE[state],
                )}
              >
                {name}
                {state !== 'waiting' ? (
                  <span className="opacity-70">({SLOT_WORD[state]})</span>
                ) : null}
                {isQuiet(name) ? (
                  <span className="text-dim italic" title="sessão sem atividade recente">
                    quieto
                  </span>
                ) : null}
              </span>
            ))}
            {gate.stuck ? (
              <span className="inline-flex items-center gap-1 text-destructive">
                <TriangleAlert size={10} aria-hidden />
                travado
              </span>
            ) : null}
            {gate.forced ? (
              <span
                className="text-dim"
                title={`forçado por ${gate.forced.by}${
                  gate.forced.outstanding.length > 0
                    ? `: ${gate.forced.outstanding.join(', ')}`
                    : ''
                }`}
              >
                forçado por {gate.forced.by}
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
