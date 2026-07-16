import { useRef, type FormEvent, type ReactNode } from 'react';
import { Sparkles, SquareTerminal } from 'lucide-react';
import type { AdapterInfo, ProjectInfo, SetupScript, WorkspaceInfo } from '@moide/protocol';
import { useI18n } from '../../../i18n/I18nProvider';
import { cn, ignoreComboboxOutsideInteraction } from '../../../lib/utils';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../ui/select';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { Checkbox } from '../../ui/checkbox';
import { ChevronLeftIcon } from '../../ui/icons/chevron-left';
import { GitBranchIcon } from '../../ui/icons/git-branch';
import { PlusIcon, type PlusIconHandle } from '../../ui/icons/plus';
import { FolderOpenIcon, type FolderOpenIconHandle } from '../../ui/icons/folder-open';
import { RefreshCwIcon, type RefreshCwIconHandle } from '../../ui/icons/refresh-cw';
import { defaultBranchName } from '../helpers';
import {
  dialogErrorBannerClass,
  fieldBrowseBtnClass,
  fieldClass,
  fieldInputClass,
  hintClass,
} from '../styles';

const dialogIconBadgePrimaryClass =
  'flex size-8 flex-none items-center justify-center rounded-md border border-primary bg-primary text-primary-foreground';
/** Uppercase caption above a single field ("Branch name", "Base branch",
 * "Agent") — paired with `Label` for the styling the mockup's `.field-label`
 * calls for, which is dimmer/smaller than `Label`'s own default. */
const fieldLabelClass = 'text-[11px] font-semibold uppercase tracking-[0.03em] text-dim';
const projectRadioCardClass = (selected: boolean) =>
  cn(
    'flex min-w-0 w-full cursor-pointer items-center gap-2.5 rounded-md border bg-muted px-2.5 py-2 text-left transition-colors duration-[120ms] ease',
    selected ? 'border-dim bg-card' : 'border-border hover:border-dim',
  );
const radioDotClass = (selected: boolean) =>
  cn(
    'flex size-[15px] flex-none items-center justify-center rounded-full border',
    selected ? 'border-foreground' : 'border-dim',
  );

/** Numbered section heading for the two-step "New workspace" dialog — a
 * small circular badge + uppercase caption, matching the approved mockup
 * (`prototypes/mockups/1-dialog-project-first.html`). */
function StepLabel({ num, children }: { num: number; children: ReactNode }) {
  return (
    <span className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-dim">
      <span className="flex size-[15px] flex-none items-center justify-center rounded-full border border-dim text-[9px] font-bold text-muted-foreground">
        {num}
      </span>
      {children}
    </span>
  );
}

/** Icon per known adapter for the "Agent" picker — falls back to a generic
 * terminal glyph for any adapter not explicitly mapped (Codex, Gemini,
 * Aider, ... whenever they land), so the picker never renders icon-less. */
function adapterIcon(adapterId: string) {
  return adapterId === 'claude-code' ? Sparkles : SquareTerminal;
}

interface NewWorkspaceDialogProps {
  newWorkspaceDialogOpen: boolean;
  closeNewWorkspaceDialog: () => void;
  errorContent: ReactNode;
  lastError: string | null;
  lastErrorCode: string | null;
  branchOffParent: WorkspaceInfo | null;
  wsComposeOpen: boolean;
  setWsComposeOpen: (open: boolean) => void;
  wsNewProjectPath: string;
  setWsNewProjectPath: (path: string) => void;
  submitWsCompose: (e: FormEvent) => void;
  browseWsComposePath: () => void;
  projects: ProjectInfo[];
  repoPath: string;
  setRepoPath: (path: string) => void;
  branch: string;
  setBranch: (branch: string) => void;
  trimmedBaseBranch: string;
  setBaseBranch: (branch: string) => void;
  baseBranchOptions: string[];
  adapters: AdapterInfo[];
  adapterId: string | null;
  setAdapterId: (id: string) => void;
  setupPreview: { scripts: SetupScript[]; hasUntrustedCommitted: boolean };
  trustSetup: boolean;
  setTrustSetup: (trust: boolean) => void;
  submitCreate: (e: FormEvent) => void;
  submitting: boolean;
  branchInUse: boolean;
  isTauri: boolean;
  onInitRepo: (repoPath: string) => void;
}

/** The two-step "New workspace" dialog. Step 1 chooses a project — shown for
 * every entry point EXCEPT "branch off an existing workspace"
 * (`branchOffParent`), where the project is implied by the parent and
 * re-picking it would be meaningless; with a single project it renders as one
 * pre-selected card, so the user always sees which project the workspace
 * lands in. Step 2 configures the workspace, only once a project is settled
 * (`repoPath` set) and the inline add-project form isn't taking over step 1.
 *
 * Layout notes, both load-bearing:
 * - Deliberately NOT a shared scrolling wrapper around step 2 — the
 *   base-branch Select's floating popup is portaled outside this tree, and
 *   nesting it inside a scrollable ancestor risks the popup's position going
 *   stale relative to that scroll container. Only the project list (the one
 *   part that can genuinely grow long) gets its own bounded, scrollable box.
 * - `min-w-0` on the step column (and the scroll box and every card) is not
 *   decorative: `DialogContent` is `display: grid`, and a grid item defaults
 *   to `min-width: auto` same as a flex item — an unbreakable string
 *   anywhere deep inside (a long repo path, say) can force the whole grid
 *   item wider than the dialog's own `max-w-md`, and every flex-col sibling
 *   (project rows, the base-branch combobox, the adapter picker) stretches
 *   to match that now-too-wide box.
 *
 * The base-branch `Select`: an empty value (no explicit base) shows the
 * placeholder, not a listed option — the daemon then resolves it to the
 * global default or the repo's current branch (see `WorkspaceManager.create`).
 * The dropdown lists only real branches. */
export function NewWorkspaceDialog(props: NewWorkspaceDialogProps) {
  const {
    newWorkspaceDialogOpen,
    closeNewWorkspaceDialog,
    errorContent,
    lastError,
    lastErrorCode,
    branchOffParent,
    wsComposeOpen,
    setWsComposeOpen,
    wsNewProjectPath,
    setWsNewProjectPath,
    submitWsCompose,
    browseWsComposePath,
    projects,
    repoPath,
    setRepoPath,
    branch,
    setBranch,
    trimmedBaseBranch,
    setBaseBranch,
    baseBranchOptions,
    adapters,
    adapterId,
    setAdapterId,
    trustSetup,
    setTrustSetup,
    submitCreate,
    submitting,
    branchInUse,
    isTauri,
  } = props;
  const { t } = useI18n();
  const branchShuffleRef = useRef<RefreshCwIconHandle>(null);
  const wsAddProjectLinkIconRef = useRef<PlusIconHandle>(null);
  const browseWsComposeFolderRef = useRef<FolderOpenIconHandle>(null);
  return (
    <Dialog
      open={newWorkspaceDialogOpen}
      onOpenChange={(open) => {
        if (!open) closeNewWorkspaceDialog();
      }}
    >
      <DialogContent
        className="sm:max-w-md"
        onOpenAutoFocus={(e) => e.preventDefault()}
        onInteractOutside={ignoreComboboxOutsideInteraction}
      >
        <DialogHeader>
          <div className="flex items-start gap-3">
            <span className={dialogIconBadgePrimaryClass}>
              <GitBranchIcon size={15} />
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-1 pt-0.5">
              <DialogTitle>{t('workspace.new.action')}</DialogTitle>
              <DialogDescription>{t('workspace.new.dialog.subtitle')}</DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {lastError && lastErrorCode !== 'not_a_repo' ? (
          <p className={dialogErrorBannerClass}>{errorContent}</p>
        ) : null}

        <div className="flex min-w-0 flex-col gap-4">
          {branchOffParent === null ? (
            <div className="flex min-w-0 flex-col gap-2">
              <StepLabel num={1}>{t('workspace.form.step.chooseProject')}</StepLabel>
              {wsComposeOpen ? (
                <form
                  className="flex min-w-0 flex-col gap-2.5 rounded-md border border-dashed border-border bg-muted/40 p-2.5"
                  onSubmit={submitWsCompose}
                >
                  {projects.length > 0 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      className="h-auto self-start gap-1 p-0 text-[11.5px] text-muted-foreground hover:bg-transparent hover:text-foreground"
                      onClick={() => setWsComposeOpen(false)}
                    >
                      <ChevronLeftIcon size={12} />
                      {t('workspace.form.backToProjects')}
                    </Button>
                  ) : null}
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label htmlFor="ws-compose-path" className={fieldLabelClass}>
                      {t('workspace.form.repoPath.label')}
                    </Label>
                    <div className={fieldClass}>
                      <Input
                        id="ws-compose-path"
                        className={cn(fieldInputClass, 'font-mono')}
                        value={wsNewProjectPath}
                        onChange={(e) => setWsNewProjectPath(e.target.value)}
                        placeholder={t('workspace.form.repoPath.placeholder')}
                        spellCheck={false}
                      />
                      {isTauri ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="icon-sm"
                          className={fieldBrowseBtnClass}
                          title={t('workspace.form.browse')}
                          onClick={browseWsComposePath}
                          onMouseEnter={() => browseWsComposeFolderRef.current?.startAnimation()}
                          onMouseLeave={() => browseWsComposeFolderRef.current?.stopAnimation()}
                        >
                          <FolderOpenIcon ref={browseWsComposeFolderRef} size={14} />
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex justify-end gap-1.5">
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() =>
                        projects.length > 0 ? setWsComposeOpen(false) : closeNewWorkspaceDialog()
                      }
                    >
                      {t('workspace.form.cancel')}
                    </Button>
                    <Button type="submit" disabled={!wsNewProjectPath.trim()}>
                      {t('workspace.project.submit')}
                    </Button>
                  </div>
                </form>
              ) : (
                <>
                  <div className="flex max-h-[30vh] min-w-0 flex-col gap-1.5 overflow-y-auto">
                    {projects.map((project) => {
                      const selected = repoPath.trim() === project.repoPath;
                      return (
                        <button
                          key={project.id}
                          type="button"
                          className={projectRadioCardClass(selected)}
                          onClick={() => setRepoPath(project.repoPath)}
                        >
                          <span className={radioDotClass(selected)}>
                            {selected ? <span className="size-[7px] rounded-full bg-foreground" /> : null}
                          </span>
                          <span className="flex min-w-0 flex-col gap-0.5">
                            <span className="truncate text-[12.5px] font-medium text-foreground">
                              {project.name}
                            </span>
                            <span
                              className="truncate font-mono text-[11px] text-muted-foreground"
                              title={project.repoPath}
                            >
                              {project.repoPath}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    className="h-auto self-start gap-1.5 p-0 text-xs font-medium text-muted-foreground hover:bg-transparent hover:text-foreground"
                    onClick={() => setWsComposeOpen(true)}
                    onMouseEnter={() => wsAddProjectLinkIconRef.current?.startAnimation()}
                    onMouseLeave={() => wsAddProjectLinkIconRef.current?.stopAnimation()}
                  >
                    <PlusIcon ref={wsAddProjectLinkIconRef} size={13} className="flex-none" />
                    {t('workspace.form.addProjectLink')}
                  </Button>
                </>
              )}
            </div>
          ) : null}

          {repoPath.trim() !== '' && !wsComposeOpen ? (
            <form className="flex min-w-0 flex-col gap-3.5" onSubmit={submitCreate}>
              <StepLabel num={branchOffParent === null ? 2 : 1}>
                {t('workspace.form.step.configure')}
              </StepLabel>

              {branchOffParent ? (
                <p className={cn(hintClass, 'mx-0 mt-0 rounded-sm border border-border bg-card px-2 py-1.5')}>
                  {t('workspace.form.branchingFrom', { branch: branchOffParent.branch })}
                </p>
              ) : null}

              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="ws-branch-name" className={fieldLabelClass}>
                  {t('workspace.form.branch.label')}
                </Label>
                <div className={fieldClass}>
                  <Input
                    id="ws-branch-name"
                    className={cn(fieldInputClass, 'font-mono')}
                    value={branch}
                    onChange={(e) => setBranch(e.target.value)}
                    placeholder={t('workspace.form.branch.placeholder')}
                    spellCheck={false}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    className={fieldBrowseBtnClass}
                    title={t('session.naming.shuffle')}
                    onClick={() => setBranch(defaultBranchName())}
                    onMouseEnter={() => branchShuffleRef.current?.startAnimation()}
                    onMouseLeave={() => branchShuffleRef.current?.stopAnimation()}
                  >
                    <RefreshCwIcon ref={branchShuffleRef} size={13} />
                  </Button>
                </div>
                <p className={cn(hintClass, 'mx-0')}>{t('workspace.form.branch.newOnlyHint')}</p>
                {branchInUse ? (
                  <p className={cn(hintClass, 'mx-0')}>{t('workspace.form.branchInUse')}</p>
                ) : null}
              </div>

              <div className="flex min-w-0 flex-col gap-1.5">
                <Label className={fieldLabelClass}>{t('workspace.form.baseBranch.label')}</Label>
                <Select
                  value={trimmedBaseBranch}
                  onValueChange={setBaseBranch}
                  disabled={branchOffParent !== null}
                >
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
                <p className={cn(hintClass, 'mx-0')}>
                  {branchOffParent
                    ? t('workspace.form.baseBranchLocked')
                    : t('workspace.form.baseBranch.hint')}
                </p>
              </div>

              <div className="flex min-w-0 flex-col gap-1.5">
                <Label className={fieldLabelClass}>{t('workspace.form.adapter.label')}</Label>
                <div className="grid grid-cols-2 gap-2">
                  {adapters.map((adapter) => {
                    const Icon = adapterIcon(adapter.id);
                    const selected = adapter.id === adapterId;
                    return (
                      <Button
                        key={adapter.id}
                        type="button"
                        variant="outline"
                        disabled={!adapter.available}
                        title={adapter.label}
                        onClick={() => setAdapterId(adapter.id)}
                        className={cn(
                          'h-auto min-w-0 justify-center gap-2 py-2.5 text-[12.5px]',
                          selected && 'border-foreground bg-card dark:bg-card',
                        )}
                      >
                        <Icon
                          size={14}
                          className={cn('flex-none', selected ? 'text-foreground' : 'text-muted-foreground')}
                        />
                        <span className="truncate">{adapter.label}</span>
                      </Button>
                    );
                  })}
                </div>
              </div>

              {props.setupPreview.scripts.length > 0 || props.setupPreview.hasUntrustedCommitted ? (
                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label className={fieldLabelClass}>{t('workspace.form.setup.label')}</Label>
                  {props.setupPreview.scripts.length > 0 ? (
                    <ul className="flex min-w-0 list-none flex-col gap-1 rounded-sm border border-border bg-card p-2">
                      {props.setupPreview.scripts.map((s) => (
                        <li key={s.path} className="flex min-w-0 items-center gap-2">
                          <span className="flex-none rounded-sm bg-muted px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                            {t(`workspace.form.setup.source.${s.source}`)}
                          </span>
                          <span className="truncate font-mono text-[11px]" title={s.path}>
                            {s.path}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {props.setupPreview.hasUntrustedCommitted ? (
                    <Label className="flex cursor-pointer items-start gap-2 rounded-sm border border-border bg-card p-2 text-[12px] font-normal text-muted-foreground">
                      <Checkbox
                        className="mt-0.5"
                        checked={trustSetup}
                        onCheckedChange={(checked) => setTrustSetup(checked === true)}
                      />
                      <span className="min-w-0">{t('workspace.form.setup.trust')}</span>
                    </Label>
                  ) : null}
                  <p className={cn(hintClass, 'mx-0')}>{t('workspace.form.setup.hint')}</p>
                </div>
              ) : null}

              {lastErrorCode === 'not_a_repo' ? (
                <div className="flex flex-col gap-1.5 rounded-sm border border-border bg-card p-2">
                  <p className="m-0 text-xs text-muted-foreground">{t('workspace.form.notARepo')}</p>
                  <Button type="button" onClick={() => props.onInitRepo(repoPath.trim())}>
                    {t('workspace.form.initRepo')}
                  </Button>
                </div>
              ) : null}

              <DialogFooter>
                <Button
                  type="button"
                  variant="ghost"
                  className="flex-1 sm:flex-none"
                  onClick={closeNewWorkspaceDialog}
                >
                  {t('workspace.form.cancel')}
                </Button>
                <Button
                  type="submit"
                  className="flex-1 sm:flex-none"
                  disabled={!repoPath.trim() || !branch.trim() || !adapterId || branchInUse || submitting}
                >
                  {submitting ? t('workspace.form.submitting') : t('workspace.form.submit')}
                </Button>
              </DialogFooter>
            </form>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
