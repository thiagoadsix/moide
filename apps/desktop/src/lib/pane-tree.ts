/**
 * Pure data model for the split-pane layout in the main panel — a binary
 * tree where each leaf shows at most one session (or none, while empty) and
 * each split renders two children side by side (horizontal) or stacked
 * (vertical). No React here; every function takes a tree and returns a new
 * one, so it's directly testable and easy to reason about independent of
 * rendering.
 */

export interface LeafPane {
  type: 'leaf';
  id: string;
  sessionId: string | null;
}

export interface SplitPane {
  type: 'split';
  id: string;
  orientation: 'horizontal' | 'vertical';
  children: [PaneNode, PaneNode];
  /** Percentages (0..100), one per child, kept in sync with the resizable
   * group's live layout so a resize persists across unrelated re-renders. */
  sizes: [number, number];
}

export type PaneNode = LeafPane | SplitPane;

/** `dataTransfer` MIME type used to drag a session row out of the sidebar
 * and drop it onto a pane — shared between the drag source (`Sidebar.tsx`)
 * and the drop targets (`PaneView.tsx`) so both sides agree on the key. */
export const SESSION_DRAG_MIME_TYPE = 'application/x-moide-session';

/** The well-known id of the single starting pane — fixed (not a random id)
 * so callers can initialize `focusedPaneId` to it without reading anything
 * back from `createRootPane()`. */
export const ROOT_PANE_ID = 'root';

export function createRootPane(): PaneNode {
  return { type: 'leaf', id: ROOT_PANE_ID, sessionId: null };
}

/** Any valid leaf id in the tree — used to pick a new focus target after
 * the previously-focused pane is closed. */
export function firstLeafId(tree: PaneNode): string {
  return tree.type === 'leaf' ? tree.id : firstLeafId(tree.children[0]);
}

export function findPane(tree: PaneNode, paneId: string): PaneNode | null {
  if (tree.id === paneId) return tree;
  if (tree.type === 'leaf') return null;
  return findPane(tree.children[0], paneId) ?? findPane(tree.children[1], paneId);
}

/** Finds the node with `id` anywhere in the tree and replaces it with
 * `fn(node)`, rebuilding only the ancestors on the path to it — siblings
 * and unrelated subtrees keep their exact object identity, so callers that
 * memoize on the node itself (e.g. `PaneView`) don't re-render needlessly. */
function mapNode(tree: PaneNode, id: string, fn: (node: PaneNode) => PaneNode): PaneNode {
  if (tree.id === id) return fn(tree);
  if (tree.type === 'leaf') return tree;
  const [a, b] = tree.children;
  const nextA = mapNode(a, id, fn);
  const nextB = mapNode(b, id, fn);
  if (nextA === a && nextB === b) return tree;
  return { ...tree, children: [nextA, nextB] };
}

export function assignSession(tree: PaneNode, paneId: string, sessionId: string): PaneNode {
  return mapNode(tree, paneId, (node) => (node.type === 'leaf' ? { ...node, sessionId } : node));
}

/** The id of the pane already showing `sessionId`, if any — checked before
 * `assignSession` so picking an already-open session from the sidebar jumps
 * to its existing pane instead of duplicating it into the focused one
 * (which would silently leave two panes mirroring the same session, with no
 * way to tell from the sidebar alone that that's what happened). */
export function findPaneForSession(tree: PaneNode, sessionId: string): string | null {
  if (tree.type === 'leaf') {
    return tree.sessionId === sessionId ? tree.id : null;
  }
  return findPaneForSession(tree.children[0], sessionId) ?? findPaneForSession(tree.children[1], sessionId);
}

/** Every session currently showing in *some* pane — with split panes, more
 * than one session can be on screen at once, so the sidebar needs this (not
 * just the single focused-pane session) to mark all of them. */
export function collectVisibleSessionIds(tree: PaneNode): Set<string> {
  const ids = new Set<string>();
  const walk = (node: PaneNode) => {
    if (node.type === 'leaf') {
      if (node.sessionId) ids.add(node.sessionId);
      return;
    }
    walk(node.children[0]);
    walk(node.children[1]);
  };
  walk(tree);
  return ids;
}

/** Replaces the leaf at `targetPaneId` with a split containing that leaf
 * (untouched) and a fresh empty (or pre-filled) leaf, ordered by
 * `position`. No-ops if `targetPaneId` doesn't resolve to a leaf.
 * `newPaneId` can be supplied by the caller (instead of the default random
 * one) when it needs to reference the new pane afterward — e.g. to focus
 * it right after a drag-and-drop split. */
export function splitPane(
  tree: PaneNode,
  targetPaneId: string,
  orientation: SplitPane['orientation'],
  position: 'before' | 'after',
  newSessionId: string | null = null,
  newPaneId: string = crypto.randomUUID(),
): PaneNode {
  return mapNode(tree, targetPaneId, (node) => {
    if (node.type !== 'leaf') return node;
    const newLeaf: LeafPane = { type: 'leaf', id: newPaneId, sessionId: newSessionId };
    const children: [PaneNode, PaneNode] = position === 'before' ? [newLeaf, node] : [node, newLeaf];
    return { type: 'split', id: crypto.randomUUID(), orientation, children, sizes: [50, 50] };
  });
}

/** Removes a leaf; if its sibling is also a leaf, the parent split
 * collapses into that sibling instead of leaving a single-child split
 * around. Closing the last remaining pane resets to a fresh empty root —
 * the layout can never have zero panes. */
export function closePane(tree: PaneNode, paneId: string): PaneNode {
  const result = removeLeaf(tree, paneId);
  return result ?? createRootPane();
}

function removeLeaf(node: PaneNode, paneId: string): PaneNode | null {
  if (node.type === 'leaf') {
    return node.id === paneId ? null : node;
  }
  const nextA = removeLeaf(node.children[0], paneId);
  const nextB = removeLeaf(node.children[1], paneId);
  if (nextA === null) return nextB;
  if (nextB === null) return nextA;
  if (nextA === node.children[0] && nextB === node.children[1]) return node;
  return { ...node, children: [nextA, nextB] };
}

/** Nulls out `sessionId` on every leaf currently showing `sessionId` —
 * called when a session exits/gets removed so its pane(s) go back to empty
 * instead of pointing at a session that no longer exists. */
export function clearSessionFromTree(tree: PaneNode, sessionId: string): PaneNode {
  if (tree.type === 'leaf') {
    return tree.sessionId === sessionId ? { ...tree, sessionId: null } : tree;
  }
  const [a, b] = tree.children;
  const nextA = clearSessionFromTree(a, sessionId);
  const nextB = clearSessionFromTree(b, sessionId);
  if (nextA === a && nextB === b) return tree;
  return { ...tree, children: [nextA, nextB] };
}

/** Persists a resizable group's live layout back into the tree so it
 * survives unrelated re-renders. */
export function updateSizes(tree: PaneNode, splitId: string, sizes: [number, number]): PaneNode {
  return mapNode(tree, splitId, (node) => (node.type === 'split' ? { ...node, sizes } : node));
}
