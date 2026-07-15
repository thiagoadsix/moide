import { useEffect, useState, type FormEvent } from 'react';
import { ChevronDown, Cog, Crown, FileText, Search, Users, type LucideIcon } from 'lucide-react';
import {
  APP_DIR_NAME,
  slugBranch,
  type AppSettings,
  type ProjectInfo,
  type TeamInfo,
  type TeamRole,
} from '@moide/protocol';
import type { CreateTeamOpts, CreateTeamResult } from '../App';
import { useI18n } from '../i18n/I18nProvider';
import { generateRandomName } from '../lib/random-name';
import { cn, ignoreComboboxOutsideInteraction } from '../lib/utils';
import { cleanDaemonError, ERROR_TRANSLATION_KEYS } from './Sidebar';
import { Button } from './ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './ui/collapsible';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';
import { Input } from './ui/input';
import { Label } from './ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './ui/select';
import { Textarea } from './ui/textarea';
import { PlusIcon } from './ui/icons/plus';
import { RefreshCwIcon } from './ui/icons/refresh-cw';
import { XIcon } from './ui/icons/x';

// ---------------------------------------------------------------------------
// Styling constants — same idiom as Sidebar.tsx's dialog fields (kept local:
// they are per-file style vocabulary there too, not a shared export surface).
// ---------------------------------------------------------------------------

const fieldClass = 'flex items-center gap-1.5';
const fieldInputClass =
  'h-auto w-full min-w-0 flex-1 rounded-sm border border-border bg-muted px-[9px] py-[7px] text-[12.5px] text-foreground placeholder:text-dim disabled:cursor-not-allowed disabled:opacity-[0.55] dark:border-border dark:bg-muted';
const fieldBrowseBtnClass =
  'flex size-[30px] flex-none cursor-pointer items-center justify-center rounded-sm border border-border bg-muted text-muted-foreground transition-colors duration-[120ms] ease hover:bg-card hover:text-foreground dark:hover:bg-card dark:bg-muted';
const fieldLabelClass = 'text-[11px] font-semibold uppercase tracking-[0.03em] text-dim';
const hintClass = 'm-0 text-[11.5px] leading-[1.45] text-muted-foreground';
const dialogErrorBannerClass =
  'm-0 block break-words rounded-sm border border-destructive/40 bg-destructive/10 px-[9px] py-[7px] text-xs leading-[1.45] font-medium text-destructive';
const dialogIconBadgePrimaryClass =
  'flex size-8 flex-none items-center justify-center rounded-md border border-primary bg-primary text-primary-foreground';
/** Mono command line inside the read-only plan preview. */
const planLineClass =
  'm-0 overflow-x-auto rounded-sm border border-border bg-card px-2 py-1.5 font-mono text-[10.5px] leading-[1.65] whitespace-pre text-muted-foreground';
const planSectionLabelClass =
  'm-0 text-[10px] font-semibold uppercase tracking-[0.07em] text-dim';

/** Icon per team role — mirrors `TEAM_ROLE_ICONS` in Sidebar.tsx (the
 * prototype's crown/gear/magnifier glyphs); duplicated here because both maps
 * are per-file rendering vocabulary, not a shared contract. */
const ROLE_ICONS: Record<TeamRole, LucideIcon> = {
  lead: Crown,
  worker: Cog,
  reviewer: Search,
};

/** Fan-out is the only topology (spec TEAM-05 AC4) — this is a fixed role
 * list, not a topology picker. */
const TEAM_ROLES: TeamRole[] = ['lead', 'worker', 'reviewer'];

/** One row of the members list. `key` is a stable React identity across
 * removals/reorders (names are editable, so they can't be the key). */
interface MemberDraft {
  key: string;
  name: string;
  role: TeamRole;
  /** Optional front/task text — sent as `front` only when non-blank. */
  front: string;
  /** Whether this row's front textarea is expanded (collapsed by default). */
  frontOpen: boolean;
}

/** Wizard seed: 1 lead ("orchestrator") + 1 worker, exactly as the prototype
 * opens (`0-journey.html`). Removing the last worker afterwards is allowed —
 * a lead-only team is valid (spec Edge Cases). */
function defaultMembers(): MemberDraft[] {
  return [
    { key: crypto.randomUUID(), name: 'orchestrator', role: 'lead', front: '', frontOpen: false },
    { key: crypto.randomUUID(), name: 'worker-1', role: 'worker', front: '', frontOpen: false },
  ];
}

/** First of `base`, `base-2`, `base-3`… not `taken` — mirrors the daemon's
 * `uniqueSlug` in `team-manager.ts` so the plan preview shows the names the
 * daemon will actually pick (suffix-never-overwrite rule). */
function uniqueSlug(base: string, taken: (candidate: string) => boolean): string {
  if (!taken(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!taken(candidate)) return candidate;
  }
}

/** Forward-slash join for the preview only (the daemon's `path.join` is the
 * real authority) — trims duplicate separators at the seams. */
function joinPath(...parts: string[]): string {
  return parts
    .map((p, i) => (i === 0 ? p.replace(/[/\\]+$/, '') : p.replace(/^[/\\]+|[/\\]+$/g, '')))
    .filter(Boolean)
    .join('/');
}

function repoBasename(repoPath: string): string {
  const parts = repoPath.split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1] ?? repoPath;
}

interface Props {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** Pinned repos — the same source the New Workspace dialog picks from.
   * A single project is pre-selected; several render as a Select. */
  projects: ProjectInfo[];
  /** Local branches of the currently selected repo — fed by the same
   * `workspace.branches` request flow as the workspace-create dialog. */
  branches: string[];
  /** Existing teams — used only to mirror the daemon's slug de-collision
   * (`team/<slug>` suffixing) in the plan preview. */
  teams: TeamInfo[];
  /** For `git.defaultBaseBranch` (seed) and `git.worktreesDir` (accurate
   * worktree path in the plan preview, decision D2). */
  settings: AppSettings;
  onFetchBranches(repoPath: string): void;
  /** `team.create` round trip — resolves only on the daemon's actual reply
   * (`team.created` or a typed `error`), see App.tsx's `createTeam`. */
  onCreateTeam(opts: CreateTeamOpts): Promise<CreateTeamResult>;
  /** Called with the new team's id after a successful create — App selects
   * the team so the main area lands on its roster. */
  onCreated(teamId: string): void;
}

export function TeamWizard(props: Props) {
  const { open, projects, branches, teams, settings } = props;
  const { t } = useI18n();

  const [teamName, setTeamName] = useState('');
  const [repoPath, setRepoPath] = useState('');
  const [baseBranch, setBaseBranch] = useState('');
  const [members, setMembers] = useState<MemberDraft[]>(defaultMembers);
  const [submitting, setSubmitting] = useState(false);
  /** The daemon's typed refusal for the last submit — code + params drive the
   * translated copy (`ERROR_TRANSLATION_KEYS`), `message` is the raw English
   * fallback for codes with no translation. Cleared on every new submit. */
  const [submitError, setSubmitError] = useState<{
    code: string | null;
    message: string | null;
    params?: Record<string, string>;
  } | null>(null);

  // Re-seed the whole form on every open — the team name is random-generated
  // (same generator as session naming), so resuming a stale draft would be
  // more confusing than helpful, unlike the workspace dialog's typed fields.
  useEffect(() => {
    if (!open) return;
    setTeamName(generateRandomName());
    setRepoPath(projects.length === 1 ? projects[0].repoPath : '');
    setBaseBranch(settings.git.defaultBaseBranch ?? '');
    setMembers(defaultMembers());
    setSubmitting(false);
    setSubmitError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Debounced real-branch lookup for the selected repo — mirrors the
  // workspace-create dialog's `workspace.branches` fetch effect.
  useEffect(() => {
    if (!open || !repoPath.trim()) return;
    const timer = setTimeout(() => props.onFetchBranches(repoPath.trim()), 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, repoPath]);

  // Same guard as the workspace dialog's base-branch Select: keep the current
  // value renderable even before `branches` refetches for this repo.
  const trimmedBaseBranch = baseBranch.trim();
  const baseBranchOptions =
    trimmedBaseBranch !== '' && !branches.includes(trimmedBaseBranch)
      ? [trimmedBaseBranch, ...branches]
      : branches;

  /** Promoting a member to lead demotes the current lead to worker (the
   * "swap" enforcement of exactly-one-lead) — combined with the current
   * lead's own role select being locked (below), the invariant can never
   * break in-form; the daemon still re-validates (wire is open). */
  const setMemberRole = (key: string, role: TeamRole) => {
    setMembers((prev) =>
      prev.map((m) => {
        if (m.key === key) return { ...m, role };
        if (role === 'lead' && m.role === 'lead') return { ...m, role: 'worker' };
        return m;
      }),
    );
  };

  const setMemberName = (key: string, name: string) => {
    setMembers((prev) => prev.map((m) => (m.key === key ? { ...m, name } : m)));
  };

  const setMemberFront = (key: string, front: string) => {
    setMembers((prev) => prev.map((m) => (m.key === key ? { ...m, front } : m)));
  };

  const toggleMemberFront = (key: string) => {
    setMembers((prev) => prev.map((m) => (m.key === key ? { ...m, frontOpen: !m.frontOpen } : m)));
  };

  const removeMember = (key: string) => {
    setMembers((prev) => prev.filter((m) => m.key !== key));
  };

  const addMember = () => {
    const n = members.filter((m) => m.role === 'worker').length + 1;
    setMembers((prev) => [
      ...prev,
      { key: crypto.randomUUID(), name: `worker-${n}`, role: 'worker', front: '', frontOpen: false },
    ]);
  };

  const canSubmit =
    !submitting &&
    teamName.trim() !== '' &&
    repoPath.trim() !== '' &&
    members.length > 0 &&
    members.every((m) => m.name.trim() !== '');

  const close = () => props.onOpenChange(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setSubmitError(null);
    const result = await props.onCreateTeam({
      name: teamName.trim(),
      repoPath: repoPath.trim(),
      baseBranch: baseBranch.trim(),
      members: members.map((m) => ({
        name: m.name.trim(),
        role: m.role,
        front: m.front.trim() || undefined,
      })),
    });
    setSubmitting(false);
    if (result.ok) {
      // Only close/select on success — on a typed error the dialog stays open
      // with the entered values so the refusal is visible and fixable (same
      // posture as the workspace-create dialog).
      close();
      if (result.teamId) props.onCreated(result.teamId);
    } else {
      setSubmitError({
        code: result.code ?? null,
        message: result.message ?? null,
        params: result.params,
      });
    }
  };

  // Recomputed every render (never cached in state) so a locale switch while
  // the banner shows re-translates it — same rule as Sidebar's error banner.
  const errorTranslationKey = submitError?.code ? ERROR_TRANSLATION_KEYS[submitError.code] : undefined;
  const errorContent = submitError
    ? errorTranslationKey
      ? t(errorTranslationKey, submitError.params)
      : submitError.message
        ? cleanDaemonError(submitError.message)
        : submitError.code
    : null;

  // ---- Plan preview (spec TEAM-05 AC5 — read-only, real naming D1/D2) -----
  // Mirrors the daemon exactly: `TeamManager.create` slugs the name and
  // suffixes against existing teams' branches; the worktree lands where
  // `WorkspaceManager.createCore` puts every worktree (`.worktrees/<slug>` in
  // the repo, or under `Settings.git.worktreesDir` namespaced by repo name);
  // tmux session names carry the daemon's `moide-` prefix (decision D1 — the
  // prefix is the reconcile/orphan-sweep namespace, derived here from
  // `APP_DIR_NAME`, the same constant the tmux driver builds it from).
  const teamSlug = uniqueSlug(slugBranch(teamName), (candidate) =>
    teams.some((team) => team.branch === `team/${candidate}`),
  );
  const teamBranch = `team/${teamSlug}`;
  const worktreePath = settings.git.worktreesDir
    ? joinPath(settings.git.worktreesDir, repoBasename(repoPath), slugBranch(teamBranch))
    : joinPath(repoPath, '.worktrees', slugBranch(teamBranch));
  const baseDisplay = trimmedBaseBranch || t('teams.wizard.plan.baseCurrent');
  // Same local de-collision the daemon applies to member slugs (two members
  // typed "worker" must not preview the same tmux session name).
  const usedMemberSlugs = new Set<string>();
  const memberPlans = members.map((m) => {
    const slug = uniqueSlug(slugBranch(m.name), (candidate) => usedMemberSlugs.has(candidate));
    usedMemberSlugs.add(slug);
    return { member: m, tmuxSession: `${APP_DIR_NAME}-${teamSlug}--${slug}` };
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) close();
      }}
    >
      {/* `max-h` + scroll on the whole content: the members list can grow the
        * wizard past the viewport. Unlike the workspace dialog (whose combobox
        * is @base-ui, portaled without scroll tracking), every popup in here
        * is a radix Select, which repositions on ancestor scroll — so a
        * scrollable wrapper is safe here. */}
      <DialogContent
        className="max-h-[min(85vh,720px)] overflow-y-auto sm:max-w-xl"
        onOpenAutoFocus={(e) => e.preventDefault()}
        onInteractOutside={ignoreComboboxOutsideInteraction}
      >
        <DialogHeader>
          <div className="flex items-start gap-3">
            <span className={dialogIconBadgePrimaryClass}>
              <Users size={15} />
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-1 pt-0.5">
              <DialogTitle>{t('teams.new.action')}</DialogTitle>
              <DialogDescription>{t('teams.wizard.subtitle')}</DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {errorContent ? <p className={dialogErrorBannerClass}>{errorContent}</p> : null}

        <form className="flex min-w-0 flex-col gap-4" onSubmit={submit}>
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="team-name" className={fieldLabelClass}>
              {t('teams.wizard.name.label')}
            </Label>
            <div className={fieldClass}>
              <Input
                id="team-name"
                className={cn(fieldInputClass, 'font-mono')}
                value={teamName}
                onChange={(e) => setTeamName(e.target.value)}
                spellCheck={false}
              />
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                className={fieldBrowseBtnClass}
                title={t('session.naming.shuffle')}
                onClick={() => setTeamName(generateRandomName())}
              >
                <RefreshCwIcon size={13} />
              </Button>
            </div>
          </div>

          <div className="flex min-w-0 gap-3 max-sm:flex-col">
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <Label className={fieldLabelClass}>{t('teams.wizard.project.label')}</Label>
              {projects.length === 0 ? (
                <p className={hintClass}>{t('teams.wizard.project.empty')}</p>
              ) : projects.length === 1 ? (
                // A single pinned project is pre-selected but still shown, so
                // the user always sees which repo the team lands in.
                <div className="flex min-w-0 flex-col gap-0.5 rounded-sm border border-border bg-muted px-[9px] py-[7px]">
                  <span className="truncate text-[12.5px] font-medium text-foreground">
                    {projects[0].name}
                  </span>
                  <span
                    className="truncate font-mono text-[10.5px] text-muted-foreground"
                    title={projects[0].repoPath}
                  >
                    {projects[0].repoPath}
                  </span>
                </div>
              ) : (
                <Select value={repoPath} onValueChange={setRepoPath}>
                  <SelectTrigger
                    size="sm"
                    className="w-full bg-muted text-[12.5px] dark:bg-muted"
                    aria-label={t('teams.wizard.project.label')}
                  >
                    <SelectValue placeholder={t('teams.wizard.project.placeholder')} />
                  </SelectTrigger>
                  <SelectContent>
                    {projects.map((project) => (
                      <SelectItem key={project.id} value={project.repoPath}>
                        {project.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>

            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <Label className={fieldLabelClass}>{t('workspace.form.baseBranch.label')}</Label>
              <Select value={trimmedBaseBranch} onValueChange={setBaseBranch}>
                <SelectTrigger
                  size="sm"
                  className="w-full bg-muted text-[12.5px] dark:bg-muted"
                  aria-label={t('workspace.form.baseBranch.label')}
                >
                  <SelectValue placeholder={t('workspace.form.baseBranch.placeholder')} />
                </SelectTrigger>
                <SelectContent>
                  {baseBranchOptions.map((item) => (
                    <SelectItem key={item} value={item}>
                      {item}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="flex min-w-0 flex-col gap-1.5">
            <Label className={fieldLabelClass}>{t('teams.wizard.members.label')}</Label>
            <div className="flex min-w-0 flex-col gap-1.5">
              {members.map((m) => {
                const RoleIcon = ROLE_ICONS[m.role];
                const isLead = m.role === 'lead';
                const frontActive = m.frontOpen || m.front.trim() !== '';
                return (
                  <div
                    key={m.key}
                    className="flex min-w-0 flex-col gap-1.5 rounded-md border border-border bg-muted px-2 py-1.5"
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className="flex flex-none items-center text-muted-foreground"
                        title={t(`teams.member.role.${m.role}`)}
                      >
                        <RoleIcon size={13} />
                      </span>
                      <Input
                        className={cn(
                          fieldInputClass,
                          'bg-transparent px-1.5 py-1 font-mono text-[12px] dark:bg-transparent',
                        )}
                        value={m.name}
                        onChange={(e) => setMemberName(m.key, e.target.value)}
                        aria-label={t('teams.wizard.member.name.label')}
                        spellCheck={false}
                      />
                      {/* Exactly-one-lead, both directions: the current lead
                        * can't demote itself (options locked — leadership only
                        * moves by promoting someone else, which swap-demotes
                        * this row via `setMemberRole`). */}
                      <Select value={m.role} onValueChange={(v) => setMemberRole(m.key, v as TeamRole)}>
                        <SelectTrigger
                          size="sm"
                          className="w-[128px] flex-none bg-transparent text-[11.5px] dark:bg-transparent"
                          aria-label={t('teams.wizard.member.role.label')}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {TEAM_ROLES.map((role) => {
                            const ItemIcon = ROLE_ICONS[role];
                            return (
                              <SelectItem
                                key={role}
                                value={role}
                                disabled={isLead && role !== 'lead'}
                              >
                                <ItemIcon size={12} className="text-muted-foreground" />
                                {t(`teams.member.role.${role}`)}
                              </SelectItem>
                            );
                          })}
                        </SelectContent>
                      </Select>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className={cn('flex-none', frontActive ? 'text-foreground' : 'text-muted-foreground')}
                        title={t('teams.wizard.member.front.toggle')}
                        onClick={() => toggleMemberFront(m.key)}
                      >
                        <FileText size={12} />
                      </Button>
                      {/* The lead has no remove button: deleting it would
                        * leave a zero-lead team. Removing the last worker is
                        * allowed — a lead-only team is valid. */}
                      {!isLead ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          className="flex-none text-muted-foreground"
                          title={t('teams.wizard.member.remove')}
                          onClick={() => removeMember(m.key)}
                        >
                          <XIcon size={12} />
                        </Button>
                      ) : null}
                    </div>
                    {m.frontOpen ? (
                      <div className="flex min-w-0 flex-col gap-1">
                        <Textarea
                          className="min-h-14 rounded-sm border-border bg-card px-[9px] py-[7px] font-mono text-[11px] leading-[1.6] text-foreground placeholder:text-dim dark:border-border dark:bg-card"
                          value={m.front}
                          onChange={(e) => setMemberFront(m.key, e.target.value)}
                          placeholder={t('teams.wizard.member.front.placeholder')}
                          aria-label={t('teams.wizard.member.front.toggle')}
                          spellCheck={false}
                        />
                        <p className={hintClass}>{t('teams.wizard.member.front.hint')}</p>
                      </div>
                    ) : null}
                  </div>
                );
              })}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="self-start gap-1.5"
                onClick={addMember}
              >
                <PlusIcon size={13} />
                {t('teams.wizard.members.add')}
              </Button>
            </div>
            <p className={hintClass}>{t('teams.wizard.members.hint')}</p>
          </div>

          {/* Read-only plan preview (spec P1 AC5): a formatted rendering of
            * what will actually run — deliberately NOT editable (executing a
            * user-edited plan would be arbitrary command execution; see the
            * spec's Out of Scope table). */}
          <Collapsible className="rounded-md border border-border bg-muted">
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="group/plan flex w-full cursor-pointer items-center gap-2 px-2.5 py-2 text-left"
              >
                <span className={fieldLabelClass}>{t('teams.wizard.plan.toggle')}</span>
                <ChevronDown
                  size={13}
                  className="ml-auto flex-none text-dim transition-transform duration-150 group-data-[state=open]/plan:rotate-180"
                />
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="flex min-w-0 flex-col gap-2 border-t border-border p-2.5">
                <p className={hintClass}>{t('teams.wizard.plan.hint')}</p>

                <p className={planSectionLabelClass}>{t('teams.wizard.plan.workspaceSection')}</p>
                <pre className={planLineClass}>
                  {`git worktree add ${worktreePath} -b ${teamBranch}   # base: ${baseDisplay}`}
                </pre>

                <p className={planSectionLabelClass}>
                  {t('teams.wizard.plan.membersSection', { count: members.length })}
                </p>
                {memberPlans.map(({ member, tmuxSession }) => (
                  <div key={member.key} className="flex min-w-0 flex-col gap-1">
                    <p className="m-0 flex items-center gap-1.5 text-[11.5px] font-medium text-foreground">
                      {member.name.trim() || '—'}
                      <span className="font-mono text-[10px] text-dim">
                        {t(`teams.member.role.${member.role}`)}
                      </span>
                    </p>
                    <pre className={planLineClass}>
                      {`tmux: ${tmuxSession}\nclaude --append-system-prompt "<${t('teams.wizard.plan.instruction', { role: t(`teams.member.role.${member.role}`) })}>"${member.front.trim() ? `\n${t('teams.wizard.plan.front')}` : ''}`}
                    </pre>
                  </div>
                ))}

                <p className={hintClass}>
                  {t('teams.wizard.plan.protocol', { branch: teamBranch, base: baseDisplay })}
                </p>
              </div>
            </CollapsibleContent>
          </Collapsible>

          <DialogFooter>
            <Button type="button" variant="ghost" className="flex-1 sm:flex-none" onClick={close}>
              {t('workspace.form.cancel')}
            </Button>
            <Button type="submit" className="flex-1 sm:flex-none" disabled={!canSubmit}>
              {submitting ? t('teams.wizard.submitting') : t('teams.wizard.submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
