import { slugBranch } from '@moide/protocol';

export interface TeamPlanWorker {
  name: string;
  front: string;
  ownedPaths?: string;
  rationale?: string;
  taskRefs?: string[];
}

export interface TeamPlan {
  workers: TeamPlanWorker[];
  lead: string;
  reviewer: string;
  source: 'deterministic' | 'planner';
  notes?: string;
}

interface ParsedTask {
  id: string;
  parallel: boolean;
  ownedPaths: string[];
  deps: string[];
  keys: Set<string>;
}

const HEADING_RE = /^#{1,4}\s*(T\d+)\b[:\s—-]/;
const WHERE_RE = /^\s*\*\*\s*where\s*\*\*\s*:/i;
const DEPENDS_RE = /^\s*\*\*\s*depends on\s*\*\*\s*:/i;
const BACKTICK_RE = /`([^`]+)`/g;
const TASK_REF_RE = /T\d+/g;

/**
 * Parses a tlc-format `tasks.md` into a deterministic team plan without
 * spawning anything. Returns `null` when the ownership signal is too weak to
 * split confidently — the caller then falls back to the LLM planner.
 */
export function composeFromTasks(text: string, maxWorkers: number): TeamPlan | null {
  const tasks = parseTasks(text);
  const tasksWithPaths = tasks.filter((t) => t.keys.size > 0);
  if (tasksWithPaths.length < 2) return null;

  const dependents = computeTransitiveDependents(tasks);
  const leadOwnedIds = detectLeadOwned(tasksWithPaths, dependents);

  const workerTasks = tasksWithPaths.filter((t) => !leadOwnedIds.has(t.id));
  const components = componentsByKey(workerTasks);

  if (components.length === 0) return null;
  if (components.length < 2 && leadOwnedIds.size === 0) return null;

  const workers = applyCap(components.map(buildWorker), maxWorkers);

  const leadTasks = tasks.filter((t) => leadOwnedIds.has(t.id));
  const leadPaths = dedupList(leadTasks.flatMap((t) => t.ownedPaths));

  return {
    workers,
    lead: buildLead(workers.length, leadPaths),
    reviewer: buildReviewer(workers),
    source: 'deterministic',
  };
}

function parseTasks(text: string): ParsedTask[] {
  const lines = text.split(/\r?\n/);
  const tasks: ParsedTask[] = [];
  let id: string | null = null;
  let parallel = false;
  let block: string[] = [];

  const flush = () => {
    if (id !== null) tasks.push(finishTask(id, parallel, block));
  };

  for (const line of lines) {
    const heading = HEADING_RE.exec(line);
    if (heading) {
      flush();
      id = heading[1];
      parallel = /\[P\]/.test(line);
      block = [];
    } else if (id !== null) {
      block.push(line);
    }
  }
  flush();
  return tasks;
}

function finishTask(id: string, parallel: boolean, block: string[]): ParsedTask {
  const ownedPaths: string[] = [];
  const deps: string[] = [];
  let sawWhere = false;
  let sawDeps = false;
  for (const line of block) {
    if (!sawWhere && WHERE_RE.test(line)) {
      sawWhere = true;
      for (const m of line.matchAll(BACKTICK_RE)) ownedPaths.push(m[1]);
    } else if (!sawDeps && DEPENDS_RE.test(line)) {
      sawDeps = true;
      for (const m of line.matchAll(TASK_REF_RE)) deps.push(m[0]);
    }
  }
  const keys = new Set<string>();
  for (const p of ownedPaths) {
    const k = ownerKey(p);
    if (k) keys.add(k);
  }
  return { id, parallel, ownedPaths, deps: dedupList(deps), keys };
}

/** Coarse ownership key: two path segments for `packages/`|`apps/`, else one. */
function ownerKey(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/\/\*\*?$/, '');
  const segments = trimmed.split('/').filter((s) => s.length > 0 && !s.includes('*'));
  if (segments.length === 0) return trimmed;
  if (segments[0] === 'packages' || segments[0] === 'apps') {
    return segments.slice(0, 2).join('/');
  }
  return segments[0];
}

/** Connected components of tasks, joined by any shared `ownerKey`. */
function componentsByKey(tasks: ParsedTask[]): ParsedTask[][] {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root) as string;
    let cur = x;
    while (cur !== root) {
      const next = parent.get(cur) as string;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };

  for (const t of tasks) parent.set(t.id, t.id);

  const keyToIds = new Map<string, string[]>();
  for (const t of tasks) {
    for (const k of t.keys) {
      const arr = keyToIds.get(k);
      if (arr) arr.push(t.id);
      else keyToIds.set(k, [t.id]);
    }
  }
  for (const ids of keyToIds.values()) {
    for (let i = 1; i < ids.length; i += 1) union(ids[0], ids[i]);
  }

  const groups = new Map<string, ParsedTask[]>();
  for (const t of tasks) {
    const root = find(t.id);
    const g = groups.get(root);
    if (g) g.push(t);
    else groups.set(root, [t]);
  }
  return [...groups.values()];
}

/** Reverse reachability over `deps`: for each task, the ids that (transitively) depend on it. */
function computeTransitiveDependents(tasks: ParsedTask[]): Map<string, Set<string>> {
  const depsOf = new Map<string, string[]>();
  for (const t of tasks) depsOf.set(t.id, t.deps);

  const closureOf = (start: string): Set<string> => {
    const acc = new Set<string>();
    const stack = [...(depsOf.get(start) ?? [])];
    while (stack.length > 0) {
      const d = stack.pop() as string;
      if (acc.has(d)) continue;
      acc.add(d);
      for (const n of depsOf.get(d) ?? []) stack.push(n);
    }
    return acc;
  };

  const dependents = new Map<string, Set<string>>();
  for (const t of tasks) {
    for (const dep of closureOf(t.id)) {
      const set = dependents.get(dep);
      if (set) set.add(t.id);
      else dependents.set(dep, new Set([t.id]));
    }
  }
  return dependents;
}

/**
 * A task is lead-owned when its keys glue ≥2 otherwise-disjoint components, or
 * ≥2 components (transitively) depend on it — i.e. it is a shared root the lead
 * must serialize rather than a front a single worker can own.
 */
function detectLeadOwned(
  tasksWithPaths: ParsedTask[],
  dependents: Map<string, Set<string>>,
): Set<string> {
  const leadOwned = new Set<string>();
  for (const t of tasksWithPaths) {
    const rest = tasksWithPaths.filter((x) => x.id !== t.id);
    if (rest.length < 2) continue;
    const comps = componentsByKey(rest);
    const dep = dependents.get(t.id) ?? new Set<string>();
    let sharing = 0;
    let depending = 0;
    for (const comp of comps) {
      if (comp.some((x) => sharesKey(x.keys, t.keys))) sharing += 1;
      if (comp.some((x) => dep.has(x.id))) depending += 1;
    }
    if (sharing >= 2 || depending >= 2) leadOwned.add(t.id);
  }
  return leadOwned;
}

function sharesKey(a: Set<string>, b: Set<string>): boolean {
  for (const k of a) if (b.has(k)) return true;
  return false;
}

function buildWorker(comp: ParsedTask[]): TeamPlanWorker {
  const front = dominantKey(comp);
  const label = front.split('/').pop() || comp[0].id.toLowerCase();
  const name = slugBranch(label).slice(0, 60);
  const ownedPaths = dedupList(comp.flatMap((t) => t.ownedPaths)).join(' ');
  const taskRefs = comp.map((t) => t.id).sort(naturalTaskSort);
  const rationale = `owns ${front} (${taskRefs.join(', ')}); disjoint from other fronts`;
  return { name, front, ownedPaths, rationale, taskRefs };
}

function dominantKey(comp: ParsedTask[]): string {
  const count = new Map<string, number>();
  const order: string[] = [];
  for (const t of comp) {
    for (const k of t.keys) {
      const c = count.get(k);
      if (c === undefined) order.push(k);
      count.set(k, (c ?? 0) + 1);
    }
  }
  let best = order[0] ?? comp[0].id.toLowerCase();
  for (const k of order) {
    if ((count.get(k) ?? 0) > (count.get(best) ?? 0)) best = k;
  }
  return best;
}

function naturalTaskSort(a: string, b: string): number {
  const na = Number.parseInt(a.replace(/^\D+/, ''), 10);
  const nb = Number.parseInt(b.replace(/^\D+/, ''), 10);
  if (Number.isNaN(na) || Number.isNaN(nb)) return a.localeCompare(b);
  return na - nb || a.localeCompare(b);
}

/** Merges the two smallest fronts until at most `maxWorkers` remain. */
function applyCap(workers: TeamPlanWorker[], maxWorkers: number): TeamPlanWorker[] {
  const fronts = [...workers];
  while (fronts.length > maxWorkers && fronts.length >= 2) {
    fronts.sort(
      (a, b) => (a.taskRefs?.length ?? 0) - (b.taskRefs?.length ?? 0) || a.name.localeCompare(b.name),
    );
    const a = fronts.shift() as TeamPlanWorker;
    const b = fronts.shift() as TeamPlanWorker;
    fronts.push(mergeWorkers(a, b));
  }
  return fronts;
}

function mergeWorkers(a: TeamPlanWorker, b: TeamPlanWorker): TeamPlanWorker {
  const paths = dedupList([...splitPaths(a.ownedPaths), ...splitPaths(b.ownedPaths)]);
  const taskRefs = dedupList([...(a.taskRefs ?? []), ...(b.taskRefs ?? [])]).sort(naturalTaskSort);
  return {
    name: a.name,
    front: a.front,
    ownedPaths: paths.join(' '),
    taskRefs,
    rationale: `merged: ${a.rationale} + ${b.rationale}`,
  };
}

function splitPaths(value: string | undefined): string[] {
  return value ? value.split(' ').filter((s) => s.length > 0) : [];
}

function buildLead(frontCount: number, leadPaths: string[]): string {
  const parts = [`Coordinate ${frontCount} fronts.`];
  if (leadPaths.length > 0) parts.push(`You own shared roots: ${leadPaths.join(' ')}.`);
  parts.push('Split work, serialize commits.');
  return parts.join(' ');
}

function buildReviewer(workers: TeamPlanWorker[]): string {
  const fronts = workers.map((w) => `${w.name} (${w.taskRefs?.join(', ') ?? ''})`).join('; ');
  return `Verify each front's diff: ${fronts}.`;
}

function dedupList(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    if (!seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}
