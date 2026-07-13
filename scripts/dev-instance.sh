#!/usr/bin/env bash
#
# Launch a git-worktree-isolated moIDE dev instance.
#
# Several worktrees of this repo can run `pnpm tauri dev` at the same time, but
# by default they collide: same Vite port (strictPort), same OS config dir
# (daemon.json + workspaces/projects/sessions/settings), same discovery file —
# so the second window talks to the first window's daemon and clobbers state.
#
# This script derives a STABLE identity from the current git branch and wires
# it in entirely through runtime env (no tracked file is edited — git stays
# clean), so instances coexist and are visually distinguishable:
#
#   MOIDE_DIR_NAME            -> config dir  moide-<slug>   (isolated daemon + state)
#                                read by packages/agent-host/src/config.ts AND
#                                apps/desktop/src-tauri/src/lib.rs (must agree)
#   MOIDE_PORT                -> Vite port   5273 + hash     (no strictPort clash)
#                                also injected into Tauri's devUrl via --config
#   VITE_MOIDE_INSTANCE_TAG   -> title-bar pill text (<slug>)
#   VITE_MOIDE_INSTANCE_COLOR -> logo tint (deterministic palette color)
#
# On main/master (or a detached/base checkout) it runs the plain base app with
# no isolation and no marker.
#
# Usage:  ./scripts/dev-instance.sh
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

branch="$(git rev-parse --abbrev-ref HEAD)"

# slug = last path segment of the branch, lowercased, non-alnum collapsed to '-'
slug="$(printf '%s' "${branch##*/}" \
  | tr '[:upper:]' '[:lower:]' \
  | tr -c 'a-z0-9' '-' \
  | sed 's/-\{1,\}/-/g; s/^-//; s/-$//')"

if [[ -z "$slug" || "$slug" == "main" || "$slug" == "master" || "$branch" == "HEAD" ]]; then
  echo "[dev-instance] branch '$branch' -> base instance (no isolation, no marker)"
  exec pnpm tauri dev
fi

# Stable, dependency-free hash of the slug (cksum ships everywhere).
hash="$(printf '%s' "$slug" | cksum | cut -d' ' -f1)"

# Distinguishable, readable accent colors — the logo tint + title pill.
palette=(
  "#e0b341" "#4fb0c6" "#e0653f" "#8b5cf6"
  "#22c55e" "#ec4899" "#0ea5e9" "#f97316"
  "#14b8a6" "#a855f7" "#ef4444" "#84cc16"
)
color="${palette[$(( hash % ${#palette[@]} ))]}"
port=$(( 5273 + (hash % 100) + 1 ))   # 5274..5373, deterministic per slug
dir_name="moide-${slug}"

echo "[dev-instance] branch=$branch"
echo "[dev-instance] slug=$slug  dirName=$dir_name  port=$port  color=$color"

export MOIDE_DIR_NAME="$dir_name"
export MOIDE_PORT="$port"
export VITE_MOIDE_INSTANCE_TAG="$slug"
export VITE_MOIDE_INSTANCE_COLOR="$color"

# Run the Tauri CLI directly (bypassing the root `tauri` npm script) so we can
# merge a devUrl override matching MOIDE_PORT without editing tauri.conf.json.
# `beforeDevCommand` (pnpm dev:ui) and the daemon it spawns inherit our env.
exec pnpm --filter @moide/desktop exec tauri dev \
  --config "{\"build\":{\"devUrl\":\"http://localhost:${port}\"}}"
