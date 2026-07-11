#!/usr/bin/env node
/**
 * One-shot, explicit codemod to rename the npm scope (`@old/*`) and the
 * Rust crate name (`old` / `old_lib`). Unlike `generate-app-config.mjs`
 * (which runs on its own on every build), this script NEVER runs
 * automatically — it rewrites import specifiers and `Cargo.toml`, so it
 * needs to be a deliberate step, reviewed in the diff before committing.
 *
 * Usage:
 *   node scripts/rename-scope.mjs <new-scope-kebab-case>
 *   node scripts/rename-scope.mjs moide
 *
 * After running: `pnpm install` (relinks the workspaces under the new name).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const newScope = process.argv[2];

if (!newScope || !/^[a-z0-9][a-z0-9-]*$/.test(newScope)) {
  console.error('Usage: node scripts/rename-scope.mjs <new-scope-kebab-case>');
  console.error('Example: node scripts/rename-scope.mjs moide');
  process.exit(1);
}

const protocolPkgPath = path.join(ROOT, 'packages/protocol/package.json');
const protocolPkgName = JSON.parse(fs.readFileSync(protocolPkgPath, 'utf8')).name;
const oldScopeMatch = protocolPkgName.match(/^@([^/]+)\/protocol$/);
if (!oldScopeMatch) {
  throw new Error(`Couldn't detect the current scope in ${protocolPkgPath}: "${protocolPkgName}"`);
}
const oldScope = oldScopeMatch[1];
const oldSnake = oldScope.replace(/-/g, '_');
const newSnake = newScope.replace(/-/g, '_');

if (oldScope === newScope) {
  console.log(`[rename-scope] already "${newScope}" — nothing to do.`);
  process.exit(0);
}

function walk(dir, exts, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'target', 'dist', '.git'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, exts, out);
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out;
}

function replaceInFile(file, replacements) {
  const before = fs.readFileSync(file, 'utf8');
  let after = before;
  for (const [from, to] of replacements) after = after.split(from).join(to);
  if (after !== before) {
    fs.writeFileSync(file, after);
    console.log(`[rename-scope] updated: ${path.relative(ROOT, file)}`);
  }
}

// 1) npm scope (`@old/x` -> `@new/x`) across every package.json and source file.
const scopeReplacement = [[`@${oldScope}/`, `@${newScope}/`]];
const sourceFiles = [
  path.join(ROOT, 'package.json'), // root scripts reference workspace packages via --filter
  ...walk(path.join(ROOT, 'apps'), ['.ts', '.tsx', '.json']),
  ...walk(path.join(ROOT, 'packages'), ['.ts', '.tsx', '.json', '.mjs']),
];
for (const file of sourceFiles) replaceInFile(file, scopeReplacement);

// 2) root package.json name (no scope — it's just the bare word).
replaceInFile(path.join(ROOT, 'package.json'), [[`"name": "${oldScope}"`, `"name": "${newScope}"`]]);

// 3) Cargo.toml: [package] name + [lib] name.
replaceInFile(path.join(ROOT, 'apps/desktop/src-tauri/Cargo.toml'), [
  [`name = "${oldScope}"`, `name = "${newScope}"`],
  [`name = "${oldSnake}_lib"`, `name = "${newSnake}_lib"`],
]);

// 4) main.rs: call site for the renamed lib crate.
replaceInFile(path.join(ROOT, 'apps/desktop/src-tauri/src/main.rs'), [
  [`${oldSnake}_lib::run()`, `${newSnake}_lib::run()`],
]);

// 5) prose (README/CLAUDE.md): scope + crate name in free text.
for (const file of ['README.md', 'CLAUDE.md']) {
  const full = path.join(ROOT, file);
  if (!fs.existsSync(full)) continue;
  replaceInFile(full, [
    [`@${oldScope}/`, `@${newScope}/`],
    [`${oldSnake}_lib`, `${newSnake}_lib`],
    [new RegExp(`\\b${oldScope}\\b`, 'g'), newScope],
  ]);
}

console.log(`\n[rename-scope] @${oldScope}/* -> @${newScope}/*, crate ${oldScope} -> ${newScope}`);
console.log('[rename-scope] rode `pnpm install` para relinkar os workspaces.');
