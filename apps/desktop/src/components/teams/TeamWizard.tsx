import { Fragment, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  FileText,
  Link as LinkIcon,
  LoaderCircle,
  Lock,
  Paperclip,
  Sparkles,
  SquarePen,
  Users,
} from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { open as openFileDialog } from '@tauri-apps/plugin-dialog';
import {
  APP_DIR_NAME,
  renderInstruction,
  resolveRoleTemplate,
  slugBranch,
  type AppSettings,
  type ProjectInfo,
  type RoleInstructionTemplates,
  type TeamInfo,
  type TeamRole,
  type WorkspaceInfo,
} from '@moide/protocol';
import { isTauriEnv } from '../../lib/daemon';
import type {
  CreateTeamOpts,
  CreateTeamResult,
  SuggestTeamOpts,
  SuggestTeamProgress,
  SuggestTeamResult,
} from '../../App';
import { useI18n } from '../../i18n/I18nProvider';
import { generateRandomName } from '../../lib/random-name';
import { cn, ignoreComboboxOutsideInteraction } from '../../lib/utils';
import { cleanDaemonError, ERROR_TRANSLATION_KEYS } from '../Sidebar';
import { RoleTemplatesEditor } from '../SettingsPanel/RoleTemplatesEditor';
import { Lamp } from '../glyphs';
import { Button } from '../ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../ui/select';
import { Textarea } from '../ui/textarea';
import { PlusIcon } from '../ui/icons/plus';
import { RefreshCwIcon } from '../ui/icons/refresh-cw';
import { XIcon } from '../ui/icons/x';
import { ROLE_ICONS } from './role-icons';

const fieldClass = 'flex items-center gap-1.5';
const fieldInputClass =
  'h-auto w-full min-w-0 flex-1 rounded-sm border border-border bg-muted px-[9px] py-[7px] text-[12.5px] text-foreground placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-[0.55] dark:border-border dark:bg-muted';
const fieldBrowseBtnClass =
  'flex size-[30px] flex-none cursor-pointer items-center justify-center rounded-sm border border-border bg-muted text-muted-foreground transition-colors duration-[120ms] ease hover:bg-card hover:text-foreground dark:hover:bg-card dark:bg-muted';
const fieldLabelClass = 'text-[11px] font-semibold uppercase tracking-[0.03em] text-muted-foreground';
const hintClass = 'm-0 text-[11.5px] leading-[1.45] text-muted-foreground';
const dialogErrorBannerClass =
  'm-0 block break-words rounded-sm border border-destructive/40 bg-destructive/10 px-[9px] py-[7px] text-xs leading-[1.45] font-medium text-destructive';
const dialogIconBadgePrimaryClass =
  'flex size-8 flex-none items-center justify-center rounded-md border border-primary bg-primary text-primary-foreground';
const planLineClass =
  'm-0 overflow-x-auto rounded-sm border border-border bg-card px-2 py-1.5 font-mono text-[10.5px] leading-[1.65] whitespace-pre text-muted-foreground';
const planSectionLabelClass =
  'm-0 text-[10px] font-semibold uppercase tracking-[0.07em] text-muted-foreground';
const editorFieldClass =
  'w-full rounded-md border-border bg-muted px-3 py-2.5 font-mono text-[12px] leading-[1.7] text-foreground placeholder:text-muted-foreground [field-sizing:content] dark:border-border dark:bg-muted';

interface MemberDraft {
  key: string;
  name: string;
  role: TeamRole;
  front: string;
  ownedPaths: string;
  /** Custom role instruction (system prompt) — `null` means "use the default
   * template", kept live-rendered so name/branch edits stay reflected. */
  instruction: string | null;
  /** Auto-composition provenance shown read-only in the editor — why this
   * worker exists and which drafted tasks it covers. */
  rationale?: string;
  taskRefs?: string[];
}

interface WizardError {
  code: string | null;
  message: string | null;
  params?: Record<string, string>;
}

function isContextLink(item: string): boolean {
  return /^https?:\/\//i.test(item);
}

function defaultMembers(): MemberDraft[] {
  return [
    { key: crypto.randomUUID(), name: 'orchestrator', role: 'lead', front: '', ownedPaths: '', instruction: null },
    { key: crypto.randomUUID(), name: 'worker-1', role: 'worker', front: '', ownedPaths: '', instruction: null },
    { key: crypto.randomUUID(), name: 'reviewer', role: 'reviewer', front: '', ownedPaths: '', instruction: null },
  ];
}

/** Mirrors the daemon's `uniqueSlug` in `team-manager.ts` so the plan preview
 * shows the names the daemon will actually pick. */
function uniqueSlug(base: string, taken: (candidate: string) => boolean): string {
  if (!taken(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!taken(candidate)) return candidate;
  }
}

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
  projects: ProjectInfo[];
  branches: string[];
  workspaces: WorkspaceInfo[];
  teams: TeamInfo[];
  settings: AppSettings;
  onFetchBranches(repoPath: string): void;
  onCreateTeam(opts: CreateTeamOpts): Promise<CreateTeamResult>;
  onSuggestTeam(opts: SuggestTeamOpts): Promise<SuggestTeamResult>;
  /** Live log of the in-flight `team.suggest` (owned by App, reset per
   * request) — rendered as a streaming activity well while `suggesting`. */
  suggestProgress: SuggestTeamProgress[];
  onCreated(teamId: string): void;
}

const SUGGEST_PROGRESS_KINDS = new Set([
  'context',
  'started',
  'reading',
  'searching',
  'running',
  'browsing',
  'tool',
  'writing',
]);

export function TeamWizard(props: Props) {
  const { open, projects, branches, workspaces, teams, settings } = props;
  const { t, locale } = useI18n();

  const [teamName, setTeamName] = useState('');
  const [repoPath, setRepoPath] = useState('');
  const [baseBranch, setBaseBranch] = useState('');
  /** Worktree source: mint a fresh `team/<slug>` or adopt an existing workspace. */
  const [source, setSource] = useState<'new' | 'existing'>('new');
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState('');
  const [members, setMembers] = useState<MemberDraft[]>(defaultMembers);
  const [teamRoleOverrides, setTeamRoleOverrides] = useState<RoleInstructionTemplates>({});
  /** Member whose focus editor (task + instruction) currently replaces the
   * form view — `null` shows the form. */
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [contextItems, setContextItems] = useState<string[]>([]);
  const [contextDraft, setContextDraft] = useState('');
  const [suggesting, setSuggesting] = useState(false);
  const [suggestionApplied, setSuggestionApplied] = useState(false);
  /** Which tier drafted the applied composition — badges the roster as read
   * from tasks.md (`deterministic`) or drafted by an agent (`planner`). */
  const [suggestionSource, setSuggestionSource] = useState<'deterministic' | 'planner' | null>(null);
  const [suggestError, setSuggestError] = useState<WizardError | null>(null);
  const [submitting, setSubmitting] = useState(false);
  /** Branch frozen at submit time — the live `teamBranch` preview cannot find
   * the in-flight team: once its `team.updated` lands in `teams`, `uniqueSlug`
   * sees the branch as taken and bumps the recomputed preview to `-2`. */
  const [submitBranch, setSubmitBranch] = useState<string | null>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  /** Closing the dialog mid-create means "continue in background" — a
   * backgrounded create must not yank the user to the new roster on resolve. */
  const openRef = useRef(open);
  openRef.current = open;
  /** Bumped on every open — a create resolving after close+reopen belongs to a
   * previous life of the form and must not touch the re-seeded state. */
  const openGenRef = useRef(0);
  const [submitError, setSubmitError] = useState<WizardError | null>(null);

  useEffect(() => {
    if (!open) return;
    openGenRef.current += 1;
    setTeamName(generateRandomName());
    setRepoPath(projects.length === 1 ? projects[0].repoPath : '');
    setBaseBranch(settings.git.defaultBaseBranch ?? '');
    setSource('new');
    setSelectedWorkspaceId('');
    setMembers(defaultMembers());
    setTeamRoleOverrides({});
    setEditingKey(null);
    setContextItems([]);
    setContextDraft('');
    setSuggesting(false);
    setSuggestionApplied(false);
    setSuggestionSource(null);
    setSuggestError(null);
    setSubmitting(false);
    setSubmitBranch(null);
    setSubmitError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  /** Settings arriving (or a Settings > Git edit) while the dialog is open
   * still seed the default base branch, as long as the field is untouched. */
  useEffect(() => {
    if (!open) return;
    const defaultBase = settings.git.defaultBaseBranch ?? '';
    if (defaultBase !== '' && baseBranch === '') setBaseBranch(defaultBase);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, settings.git.defaultBaseBranch]);

  const frontEditorRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (editingKey !== null) frontEditorRef.current?.focus();
  }, [editingKey]);

  useEffect(() => {
    if (!open || !repoPath.trim()) return;
    const timer = setTimeout(() => props.onFetchBranches(repoPath.trim()), 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, repoPath]);

  const trimmedBaseBranch = baseBranch.trim();
  const baseBranchOptions =
    trimmedBaseBranch !== '' && !branches.includes(trimmedBaseBranch)
      ? [trimmedBaseBranch, ...branches]
      : branches;

  const setMemberName = (key: string, name: string) => {
    setMembers((prev) => prev.map((m) => (m.key === key ? { ...m, name } : m)));
  };

  const setMemberFront = (key: string, front: string) => {
    setMembers((prev) => prev.map((m) => (m.key === key ? { ...m, front } : m)));
  };

  const setMemberOwnedPaths = (key: string, ownedPaths: string) => {
    setMembers((prev) => prev.map((m) => (m.key === key ? { ...m, ownedPaths } : m)));
  };

  const setMemberInstruction = (key: string, instruction: string | null) => {
    setMembers((prev) => prev.map((m) => (m.key === key ? { ...m, instruction } : m)));
  };

  /** A team always keeps at least one worker — the last one is not removable
   * (the UI drops its × as well). */
  const removeMember = (key: string) => {
    setMembers((prev) =>
      prev.filter((m) => m.role === 'worker').length <= 1
        ? prev
        : prev.filter((m) => m.key !== key),
    );
  };

  const addContextItem = () => {
    const item = contextDraft.trim();
    if (item === '') return;
    setContextItems((prev) => (prev.includes(item) ? prev : [...prev, item]));
    setContextDraft('');
  };

  const removeContextItem = (item: string) => {
    setContextItems((prev) => prev.filter((c) => c !== item));
  };

  /** Native file picker (Tauri only) — the custom `pick_files_showing_hidden`
   * command lists dotfolders (`.claude/`, `.specs/`…), which the plugin panel
   * can't; non-macOS falls back to the plugin picker. Picked paths inside the
   * chosen repo are stored repo-relative, so chips stay short. */
  const attachContextFiles = async () => {
    const defaultPath = adoptedWorkspace?.worktreePath ?? (repoPath.trim() || undefined);
    let paths: string[];
    try {
      const picked = await invoke<string[] | null>('pick_files_showing_hidden', {
        defaultPath,
        multiple: true,
      });
      if (picked === null) return;
      paths = picked;
    } catch {
      const picked = await openFileDialog({ multiple: true, defaultPath });
      paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
    }
    if (paths.length === 0) return;
    const repo = repoPath.trim().replace(/[/\\]+$/, '');
    setContextItems((prev) => {
      const next = [...prev];
      for (const p of paths) {
        const item = repo !== '' && p.startsWith(`${repo}/`) ? p.slice(repo.length + 1) : p;
        if (!next.includes(item)) next.push(item);
      }
      return next;
    });
  };

  /** Applies the daemon's drafted composition to the live form (lead briefing
   * + replaced worker list) — the user reviews and edits before creating. */
  const suggest = async () => {
    if (suggesting || contextItems.length === 0 || repoPath.trim() === '') return;
    const gen = openGenRef.current;
    setSuggesting(true);
    setSuggestError(null);
    setSuggestionApplied(false);
    setSuggestionSource(null);
    const result = await props.onSuggestTeam({
      repoPath: repoPath.trim(),
      context: contextItems,
      locale,
    });
    if (gen !== openGenRef.current) return;
    setSuggesting(false);
    if (result.ok && result.workers && result.workers.length > 0) {
      const workers = result.workers.map((w, i) => ({
        key: crypto.randomUUID(),
        name: slugBranch(w.name).slice(0, 60) || `worker-${i + 1}`,
        role: 'worker' as const,
        front: w.front,
        ownedPaths: w.ownedPaths ?? '',
        instruction: null,
        rationale: w.rationale,
        taskRefs: w.taskRefs,
      }));
      setMembers((prev) => {
        const lead = prev.find((m) => m.role === 'lead');
        const reviewer = prev.find((m) => m.role === 'reviewer');
        return [
          ...(lead ? [{ ...lead, front: result.lead?.trim() ? result.lead : lead.front }] : []),
          ...workers,
          ...(reviewer
            ? [{ ...reviewer, front: result.reviewer?.trim() ? result.reviewer : reviewer.front }]
            : []),
        ];
      });
      setSuggestionApplied(true);
      setSuggestionSource(result.source ?? 'planner');
    } else {
      setSuggestError({
        code: result.ok ? 'suggest_failed' : (result.code ?? null),
        message: result.ok ? null : (result.message ?? null),
        params: result.ok ? undefined : result.params,
      });
    }
  };

  const addMember = () => {
    setMembers((prev) => {
      const n = prev.filter((m) => m.role === 'worker').length + 1;
      const draft: MemberDraft = {
        key: crypto.randomUUID(),
        name: `worker-${n}`,
        role: 'worker',
        front: '',
        ownedPaths: '',
        instruction: null,
      };
      const at = prev.findIndex((m) => m.role === 'reviewer');
      return at === -1 ? [...prev, draft] : [...prev.slice(0, at), draft, ...prev.slice(at)];
    });
  };

  const projectWorkspaces = workspaces.filter((w) => w.repoPath === repoPath.trim());
  const adoptedWorkspace =
    source === 'existing' ? projectWorkspaces.find((w) => w.id === selectedWorkspaceId) : undefined;

  const canSubmit =
    !submitting &&
    teamName.trim() !== '' &&
    repoPath.trim() !== '' &&
    (source === 'new' || adoptedWorkspace !== undefined) &&
    members.length > 0 &&
    members.every((m) => m.name.trim() !== '');

  const close = () => props.onOpenChange(false);

  /** Lead and reviewer fronts carry the context references — the lead
   * distributes them, the reviewer validates the diff against them (see the
   * reviewer role template). Workers get only their own front. */
  const frontWithContext = (m: MemberDraft): string | undefined => {
    const base = m.front.trim();
    if (m.role === 'worker' || contextItems.length === 0) return base || undefined;
    const block = `${t('teams.wizard.context.deliveredHeader')}\n${contextItems
      .map((item) => `- ${item}`)
      .join('\n')}`;
    return base ? `${base}\n\n${block}` : block;
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    const gen = openGenRef.current;
    setSubmitting(true);
    setSubmitError(null);
    setSubmitBranch(teamBranch);
    const roleInstructions = Object.values(teamRoleOverrides).some((v) => v && v.trim())
      ? teamRoleOverrides
      : undefined;
    const result = await props.onCreateTeam({
      name: teamName.trim(),
      repoPath: repoPath.trim(),
      baseBranch: source === 'new' ? baseBranch.trim() : undefined,
      workspaceId: source === 'existing' ? selectedWorkspaceId : undefined,
      members: members.map((m) => ({
        name: m.name.trim(),
        role: m.role,
        front: frontWithContext(m),
        ownedPaths: m.ownedPaths.trim() || undefined,
        roleInstruction: m.instruction?.trim() ? m.instruction : undefined,
      })),
      roleInstructions,
    });
    if (gen !== openGenRef.current) return;
    setSubmitting(false);
    setSubmitBranch(null);
    if (result.ok) {
      if (openRef.current) {
        close();
        if (result.teamId) props.onCreated(result.teamId);
      }
    } else if (openRef.current) {
      setSubmitError({
        code: result.code ?? null,
        message: result.message ?? null,
        params: result.params,
      });
    }
  };

  const progressLine = (p: SuggestTeamProgress): string =>
    SUGGEST_PROGRESS_KINDS.has(p.kind)
      ? t(`teams.wizard.context.progress.${p.kind}`, { detail: p.detail ?? '' }).trim()
      : (p.detail ?? p.kind);

  const renderWizardError = (error: WizardError | null): string | null => {
    if (!error) return null;
    const key = error.code ? ERROR_TRANSLATION_KEYS[error.code] : undefined;
    if (key) return t(key, error.params);
    return error.message ? cleanDaemonError(error.message) : error.code;
  };
  const errorContent = renderWizardError(submitError);
  const suggestErrorContent = renderWizardError(suggestError);

  const teamSlug = uniqueSlug(slugBranch(teamName), (candidate) =>
    teams.some((team) => team.branch === `team/${candidate}`),
  );
  const newBranch = `team/${teamSlug}`;
  const teamBranch = adoptedWorkspace ? adoptedWorkspace.branch : newBranch;
  const worktreePath = adoptedWorkspace
    ? adoptedWorkspace.worktreePath
    : settings.git.worktreesDir
      ? joinPath(settings.git.worktreesDir, repoBasename(repoPath), slugBranch(newBranch))
      : joinPath(repoPath, '.worktrees', slugBranch(newBranch));
  const baseDisplay = trimmedBaseBranch || t('teams.wizard.plan.baseCurrent');

  /** The exact default the daemon would render for this member right now —
   * prefills the editable instruction field and the plan preview; an edited
   * value is sent verbatim instead. */
  const instructionFor = (m: MemberDraft): string =>
    renderInstruction(resolveRoleTemplate(m.role, teamRoleOverrides, settings.roleInstructions), {
      team: teamName.trim(),
      workspace: worktreePath,
      branch: teamBranch,
      name: m.name.trim(),
      nameSlug: slugBranch(m.name.trim()),
      front: m.front.trim() || undefined,
      ownedPaths: m.ownedPaths,
    });

  const effectiveGlobal: Record<TeamRole, string> = {
    lead: resolveRoleTemplate('lead', undefined, settings.roleInstructions),
    worker: resolveRoleTemplate('worker', undefined, settings.roleInstructions),
    reviewer: resolveRoleTemplate('reviewer', undefined, settings.roleInstructions),
  };

  const instructionPreview = (m: MemberDraft): string => {
    const firstLine = (m.instruction ?? instructionFor(m)).trim().split('\n')[0] ?? '';
    return firstLine.length > 64 ? `${firstLine.slice(0, 64)}…` : firstLine;
  };

  const usedMemberSlugs = new Set<string>();
  const memberPlans = members.map((m) => {
    const slug = uniqueSlug(slugBranch(m.name), (candidate) => usedMemberSlugs.has(candidate));
    usedMemberSlugs.add(slug);
    return { member: m, tmuxSession: `${APP_DIR_NAME}-${teamSlug}--${slug}` };
  });

  /** A suggestion can replace the workers while their editor is open — a key
   * that no longer resolves falls back to the form view. */
  const editing = editingKey !== null ? (members.find((m) => m.key === editingKey) ?? null) : null;

  const creatingTeam = submitBranch
    ? teams.find((team) => team.branch === submitBranch)
    : undefined;
  const unclaimedArrivals = [...(creatingTeam?.members ?? [])];
  const progressRows = submitting
    ? members.map((m) => {
        const idx = unclaimedArrivals.findIndex((a) => a.name === m.name.trim());
        const arrived = idx === -1 ? undefined : unclaimedArrivals.splice(idx, 1)[0];
        return { draft: m, arrived };
      })
    : [];
  const readyCount = progressRows.filter((r) => r.arrived?.spawnStatus === 'running').length;

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) close();
      }}
    >
      <DialogContent
        className="max-h-[min(85vh,720px)] overflow-y-auto sm:max-w-xl"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          nameInputRef.current?.focus();
          nameInputRef.current?.select();
        }}
        onInteractOutside={ignoreComboboxOutsideInteraction}
        onEscapeKeyDown={(e) => {
          if (editingKey !== null) {
            e.preventDefault();
            setEditingKey(null);
          }
        }}
      >
        {editing ? (
          <div
            key={editing.key}
            className="flex min-w-0 flex-col gap-4 duration-200 animate-in fade-in slide-in-from-right-2 motion-reduce:animate-none"
          >
            <DialogHeader>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="flex-none text-muted-foreground"
                  title={t('teams.wizard.editor.back')}
                  aria-label={t('teams.wizard.editor.back')}
                  onClick={() => setEditingKey(null)}
                >
                  <ChevronLeft size={15} />
                </Button>
                <span className={dialogIconBadgePrimaryClass}>
                  {(() => {
                    const EditingRoleIcon = ROLE_ICONS[editing.role];
                    return <EditingRoleIcon size={15} />;
                  })()}
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <DialogTitle className="truncate font-mono text-[13px]">
                    {editing.name.trim() || '—'}
                  </DialogTitle>
                  <DialogDescription className="font-mono text-[10.5px]">
                    {t(`teams.member.role.${editing.role}`)}
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>
            <fieldset disabled={submitting} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="member-front" className={fieldLabelClass}>
                  {t('teams.wizard.member.front.toggle')}
                </Label>
                <Textarea
                  id="member-front"
                  ref={frontEditorRef}
                  className={cn(editorFieldClass, 'min-h-20')}
                  value={editing.front}
                  onChange={(e) => setMemberFront(editing.key, e.target.value)}
                  placeholder={t('teams.wizard.member.front.placeholder')}
                  spellCheck={false}
                />
                <p className={hintClass}>{t('teams.wizard.member.front.hint')}</p>
              </div>
              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="member-owned-paths" className={fieldLabelClass}>
                  {t('teams.wizard.member.ownedPaths.label')}
                </Label>
                <Textarea
                  id="member-owned-paths"
                  className={cn(editorFieldClass, 'min-h-16')}
                  value={editing.ownedPaths}
                  onChange={(e) => setMemberOwnedPaths(editing.key, e.target.value)}
                  placeholder={t('teams.wizard.member.ownedPaths.placeholder')}
                  spellCheck={false}
                />
                <p className={hintClass}>{t('teams.wizard.member.ownedPaths.hint')}</p>
                {editing.rationale || (editing.taskRefs && editing.taskRefs.length > 0) ? (
                  <p className={hintClass}>
                    {editing.rationale ?? ''}
                    {editing.taskRefs && editing.taskRefs.length > 0
                      ? `${editing.rationale ? ' · ' : ''}${t('teams.wizard.member.taskRefs.label')} ${editing.taskRefs.join(', ')}`
                      : ''}
                  </p>
                ) : null}
              </div>
              <div className="flex min-w-0 flex-col gap-1.5">
                <div className="flex min-w-0 items-center gap-1.5">
                  <Label htmlFor="member-instruction" className={fieldLabelClass}>
                    {t('teams.wizard.member.instruction.label')}
                  </Label>
                  {editing.instruction !== null ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="ml-auto h-5 px-1.5 text-[10px] text-muted-foreground"
                      onClick={() => setMemberInstruction(editing.key, null)}
                    >
                      {t('teams.wizard.member.instruction.reset')}
                    </Button>
                  ) : null}
                </div>
                <Textarea
                  id="member-instruction"
                  className={cn(editorFieldClass, 'min-h-64')}
                  value={editing.instruction ?? instructionFor(editing)}
                  onChange={(e) => setMemberInstruction(editing.key, e.target.value)}
                  aria-label={t('teams.wizard.member.instruction.label')}
                  spellCheck={false}
                />
                <p className={hintClass}>{t('teams.wizard.member.instruction.hint')}</p>
              </div>
            </fieldset>
          </div>
        ) : (
          <div
            key="form"
            className="flex min-w-0 flex-col gap-4 duration-200 animate-in fade-in slide-in-from-left-2 motion-reduce:animate-none"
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

        {errorContent ? (
          <p role="alert" className={dialogErrorBannerClass}>
            {errorContent}
          </p>
        ) : null}

        <form className="flex min-w-0 flex-col gap-4" onSubmit={submit} aria-busy={submitting}>
          <fieldset disabled={submitting} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="team-name" className={fieldLabelClass}>
              {t('teams.wizard.name.label')}
            </Label>
            <div className={fieldClass}>
              <Input
                id="team-name"
                ref={nameInputRef}
                className={cn(fieldInputClass, 'font-mono')}
                value={teamName}
                onChange={(e) => setTeamName(e.target.value)}
                maxLength={80}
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
                <div
                  title={projects[0].repoPath}
                  className="flex min-w-0 items-center rounded-sm border border-border bg-muted px-[9px] py-[7px]"
                >
                  <span className="truncate text-[12.5px] font-medium text-foreground">
                    {projects[0].name}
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
              <div className="flex items-center gap-1 self-start rounded-sm border border-border bg-muted p-0.5 text-[11px] font-medium">
                <button
                  type="button"
                  onClick={() => setSource('new')}
                  className={cn(
                    'cursor-pointer rounded-[3px] px-2 py-0.5 transition-colors',
                    source === 'new'
                      ? 'bg-background text-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {t('teams.wizard.source.new')}
                </button>
                <button
                  type="button"
                  onClick={() => setSource('existing')}
                  className={cn(
                    'cursor-pointer rounded-[3px] px-2 py-0.5 transition-colors',
                    source === 'existing'
                      ? 'bg-background text-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {t('teams.wizard.source.existing')}
                </button>
              </div>
              {source === 'new' ? (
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
              ) : projectWorkspaces.length === 0 ? (
                <p className={hintClass}>{t('teams.wizard.source.empty')}</p>
              ) : (
                <Select value={selectedWorkspaceId} onValueChange={setSelectedWorkspaceId}>
                  <SelectTrigger
                    size="sm"
                    className="w-full bg-muted text-[12.5px] dark:bg-muted"
                    aria-label={t('teams.wizard.source.existing')}
                  >
                    <SelectValue placeholder={t('teams.wizard.source.placeholder')} />
                  </SelectTrigger>
                  <SelectContent>
                    {projectWorkspaces.map((w) => (
                      <SelectItem key={w.id} value={w.id}>
                        {w.branch}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          </div>

          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="team-context" className={fieldLabelClass}>
              {t('teams.wizard.context.label')}
            </Label>
            <div className={fieldClass}>
              <Input
                id="team-context"
                className={cn(fieldInputClass, 'font-mono')}
                value={contextDraft}
                onChange={(e) => setContextDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addContextItem();
                  }
                }}
                placeholder={t('teams.wizard.context.placeholder')}
                spellCheck={false}
              />
              {isTauriEnv() ? (
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  className={fieldBrowseBtnClass}
                  title={t('teams.wizard.context.attach')}
                  onClick={attachContextFiles}
                >
                  <Paperclip size={13} />
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                className={fieldBrowseBtnClass}
                title={t('teams.wizard.context.add')}
                onClick={addContextItem}
                disabled={contextDraft.trim() === ''}
              >
                <PlusIcon size={13} />
              </Button>
            </div>
            {contextItems.length > 0 ? (
              <ul className="m-0 flex min-w-0 list-none flex-wrap gap-1 p-0">
                {contextItems.map((item) => {
                  const link = isContextLink(item);
                  const display = link
                    ? item.replace(/^https?:\/\//i, '')
                    : (item.split(/[/\\]/).filter(Boolean).pop() ?? item);
                  return (
                    <li
                      key={item}
                      className="flex min-w-0 items-center gap-1 rounded-sm border border-border bg-muted py-0.5 pr-0.5 pl-1.5"
                    >
                      {link ? (
                        <LinkIcon size={10} className="flex-none text-muted-foreground" aria-hidden />
                      ) : (
                        <FileText size={10} className="flex-none text-muted-foreground" aria-hidden />
                      )}
                      <span
                        className="max-w-52 truncate font-mono text-[10.5px] text-foreground"
                        title={item}
                      >
                        {display}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        className="size-4 flex-none text-muted-foreground"
                        title={t('teams.wizard.context.remove')}
                        aria-label={`${t('teams.wizard.context.remove')} — ${item}`}
                        onClick={() => removeContextItem(item)}
                      >
                        <XIcon size={10} />
                      </Button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
            <div className="flex min-w-0 items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={suggest}
                disabled={contextItems.length === 0 || suggesting || repoPath.trim() === ''}
              >
                {suggesting ? (
                  <LoaderCircle
                    size={13}
                    className="animate-spin motion-reduce:animate-none"
                    aria-hidden
                  />
                ) : (
                  <Sparkles size={13} aria-hidden />
                )}
                {suggesting
                  ? t('teams.wizard.context.suggesting')
                  : t('teams.wizard.context.suggest')}
              </Button>
              {suggestionApplied && !suggesting ? (
                <span role="status" className="min-w-0 truncate text-[11px] text-muted-foreground">
                  {t('teams.wizard.context.applied')}
                </span>
              ) : null}
              {suggestionSource && !suggesting ? (
                <span className="flex-none rounded-sm border border-border bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                  {t(`teams.wizard.context.source.${suggestionSource}`)}
                </span>
              ) : null}
            </div>
            {suggesting && props.suggestProgress.length > 0 ? (
              <div
                role="log"
                aria-live="polite"
                className="flex min-w-0 flex-col gap-1 rounded-md border border-border bg-card px-2.5 py-2"
              >
                {props.suggestProgress.slice(-4).map((p, i, shown) => {
                  const latest = i === shown.length - 1;
                  return (
                    <span
                      key={props.suggestProgress.length - shown.length + i}
                      className={cn(
                        'flex min-w-0 items-center gap-1.5 font-mono text-[10.5px] leading-[1.5]',
                        latest ? 'text-foreground' : 'text-muted-foreground',
                      )}
                    >
                      {latest ? (
                        <Lamp status="running" className="flex-none" />
                      ) : (
                        <span aria-hidden className="w-[9px] flex-none" />
                      )}
                      <span className="min-w-0 truncate duration-150 animate-in fade-in motion-reduce:animate-none">
                        {progressLine(p)}
                      </span>
                    </span>
                  );
                })}
              </div>
            ) : null}
            {suggestErrorContent ? (
              <p role="alert" className="m-0 break-words text-[11.5px] leading-[1.45] text-destructive">
                {suggestErrorContent}
              </p>
            ) : null}
            <p className={hintClass}>{t('teams.wizard.context.hint')}</p>
          </div>

          <div className="flex min-w-0 flex-col gap-1.5">
            <Label className={fieldLabelClass}>{t('teams.wizard.members.label')}</Label>
            <div className="flex min-w-0 flex-col divide-y divide-border overflow-hidden rounded-md border border-border bg-muted">
              {members.map((m) => {
                const RoleIcon = ROLE_ICONS[m.role];
                const fixed = m.role !== 'worker';
                const removable =
                  m.role === 'worker' && members.filter((w) => w.role === 'worker').length > 1;
                const row = (
                  <div className="flex min-w-0 flex-col">
                    <div className="flex min-h-8 min-w-0 items-center gap-1.5 px-2.5">
                      <RoleIcon size={12} className="flex-none text-muted-foreground" aria-hidden />
                      {fixed ? (
                        <span
                          className="min-w-0 flex-1 truncate px-1 py-0.5 font-mono text-[12px] text-foreground"
                          title={m.name}
                        >
                          {m.name}
                        </span>
                      ) : (
                        <Input
                          className={cn(
                            fieldInputClass,
                            'border-0 bg-transparent px-1 py-0.5 font-mono text-[12px] transition-colors duration-[120ms] hover:bg-card focus-visible:bg-card dark:bg-transparent dark:hover:bg-card',
                          )}
                          value={m.name}
                          onChange={(e) => setMemberName(m.key, e.target.value)}
                          aria-label={t('teams.wizard.member.name.label')}
                          maxLength={60}
                          spellCheck={false}
                        />
                      )}
                      <span className="flex-none font-mono text-[10px] text-muted-foreground">
                        {t(`teams.member.role.${m.role}`)}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        className={cn(
                          'flex-none',
                          m.front.trim() !== '' || m.instruction !== null
                            ? 'text-foreground'
                            : 'text-muted-foreground',
                        )}
                        title={t('teams.wizard.member.edit')}
                        aria-label={`${t('teams.wizard.member.edit')} — ${m.name.trim() || '—'}`}
                        onClick={() => setEditingKey(m.key)}
                      >
                        <SquarePen size={12} />
                      </Button>
                      {fixed ? (
                        <span
                          role="img"
                          aria-label={t('teams.wizard.member.fixed')}
                          title={t('teams.wizard.member.fixed')}
                          className="flex size-6 flex-none items-center justify-center text-dim"
                        >
                          <Lock size={11} aria-hidden />
                        </span>
                      ) : removable ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          className="flex-none text-muted-foreground"
                          title={t('teams.wizard.member.remove')}
                          onClick={() => removeMember(m.key)}
                        >
                          <XIcon size={12} />
                        </Button>
                      ) : (
                        <span aria-hidden className="size-6 flex-none" />
                      )}
                    </div>
                    <button
                      type="button"
                      className="flex min-w-0 flex-col items-start gap-0.5 px-2.5 pb-2 text-left transition-colors duration-[120ms] hover:bg-card"
                      aria-label={`${t('teams.wizard.member.edit')} — ${m.name.trim() || '—'}`}
                      onClick={() => setEditingKey(m.key)}
                    >
                      {m.front.trim() !== '' ? (
                        <span className="w-full truncate text-[11px] leading-[1.5] text-foreground">
                          “{m.front.trim().split('\n')[0]}”
                        </span>
                      ) : null}
                      <span className="line-clamp-2 w-full font-mono text-[10.5px] leading-[1.5] text-muted-foreground">
                        {(m.instruction ?? instructionFor(m)).trim()}
                      </span>
                    </button>
                  </div>
                );
                return m.role === 'reviewer' ? (
                  <Fragment key={m.key}>
                    <button
                      type="button"
                      className="flex min-h-8 w-full cursor-pointer items-center gap-1.5 px-2.5 text-left text-[11.5px] font-medium text-muted-foreground transition-colors duration-[120ms] hover:bg-card hover:text-foreground"
                      onClick={addMember}
                    >
                      <PlusIcon size={12} className="flex-none" />
                      {t('teams.wizard.members.add')}
                    </button>
                    {row}
                  </Fragment>
                ) : (
                  <Fragment key={m.key}>{row}</Fragment>
                );
              })}
            </div>
            <p className={hintClass}>{t('teams.wizard.members.hint')}</p>
          </div>

          <Collapsible className="rounded-md border border-border bg-muted">
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="group/roletpl flex w-full cursor-pointer items-center gap-2 px-2.5 py-2 text-left"
              >
                <span className={fieldLabelClass}>{t('teams.wizard.roleTemplates.label')}</span>
                <ChevronDown
                  size={13}
                  className="ml-auto flex-none text-dim transition-transform duration-150 group-data-[state=open]/roletpl:rotate-180"
                />
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="flex min-w-0 flex-col gap-2 border-t border-border p-2.5">
                <p className={hintClass}>{t('teams.wizard.roleTemplates.hint')}</p>
                <RoleTemplatesEditor
                  value={teamRoleOverrides}
                  onChange={setTeamRoleOverrides}
                  baseTemplates={effectiveGlobal}
                />
              </div>
            </CollapsibleContent>
          </Collapsible>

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
                <pre
                  className={planLineClass}
                  tabIndex={0}
                  aria-label={t('teams.wizard.plan.workspaceSection')}
                >
                  {adoptedWorkspace
                    ? `# adopt existing worktree: ${worktreePath}   (branch ${teamBranch})`
                    : `git worktree add ${worktreePath} -b ${teamBranch}   # base: ${baseDisplay}`}
                </pre>

                <p className={planSectionLabelClass}>
                  {t('teams.wizard.plan.membersSection', { count: members.length })}
                </p>
                {memberPlans.map(({ member, tmuxSession }) => {
                  const hasFront =
                    member.front.trim() !== '' ||
                    (member.role !== 'worker' && contextItems.length > 0);
                  return (
                    <div key={member.key} className="flex min-w-0 flex-col gap-1">
                      <p className="m-0 flex items-center gap-1.5 text-[11.5px] font-medium text-foreground">
                        {member.name.trim() || '—'}
                        <span className="font-mono text-[10px] text-muted-foreground">
                          {t(`teams.member.role.${member.role}`)}
                        </span>
                      </p>
                      <pre
                        className={planLineClass}
                        tabIndex={0}
                        aria-label={`${member.name.trim() || '—'} — ${t(`teams.member.role.${member.role}`)}`}
                      >
                        {`tmux: ${tmuxSession}\nclaude --append-system-prompt "${instructionPreview(member)}"${hasFront ? `\n${t('teams.wizard.plan.front')}` : ''}`}
                      </pre>
                    </div>
                  );
                })}

                <p className={hintClass}>
                  {t('teams.wizard.plan.protocol', { branch: teamBranch, base: baseDisplay })}
                </p>
              </div>
            </CollapsibleContent>
          </Collapsible>
          </fieldset>

          {submitting ? (
            <div
              role="status"
              aria-live="polite"
              className="flex min-w-0 flex-col gap-1.5 rounded-md border border-border bg-muted p-2.5"
            >
              <p className="m-0 text-[11.5px] font-medium text-foreground">
                {t('teams.wizard.progress.title', { ready: readyCount, total: members.length })}
              </p>
              {progressRows.map(({ draft, arrived }) => {
                const RoleIcon = ROLE_ICONS[draft.role];
                const failed = arrived?.spawnStatus === 'failed-to-start';
                return (
                  <span key={draft.key} className="flex min-w-0 items-center gap-1.5">
                    <RoleIcon size={12} className="flex-none text-muted-foreground" />
                    <span className="min-w-0 truncate font-mono text-[11px] text-foreground">
                      {draft.name.trim() || '—'}
                    </span>
                    <span className="ml-auto flex flex-none items-center">
                      <Lamp status={arrived && !failed ? 'running' : 'exited'} className="mr-1.5" />
                      <span
                        className={cn(
                          'font-mono text-[10.5px]',
                          failed ? 'text-destructive' : 'text-muted-foreground',
                        )}
                      >
                        {failed
                          ? t('teams.member.failedToStart')
                          : arrived
                            ? t('session.status.running')
                            : t('teams.wizard.progress.pending')}
                      </span>
                    </span>
                  </span>
                );
              })}
              <p className={hintClass}>{t('teams.wizard.progress.hint')}</p>
            </div>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="ghost" className="flex-1 sm:flex-none" onClick={close}>
              {submitting ? t('teams.wizard.background') : t('workspace.form.cancel')}
            </Button>
            <Button type="submit" className="flex-1 sm:flex-none" disabled={!canSubmit}>
              {submitting ? t('teams.wizard.submitting') : t('teams.wizard.submit')}
            </Button>
          </DialogFooter>
        </form>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
