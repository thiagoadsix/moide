// Bundles the Node daemon (@moide/agent-host) into a self-contained sidecar so
// a production Tauri build can ship and launch it without Node installed on the
// target machine. Produces, under src-tauri/:
//
//   sidecar/daemon.cjs                      esbuild bundle of the whole daemon
//   sidecar/node_modules/@lydell/node-pty*  native PTY addon kept external
//   binaries/node-<target-triple>           a copy of the Node runtime (sidecar)
//
// Rust (lib.rs) spawns `node sidecar/daemon.cjs` on startup in release builds.
// node-pty is kept EXTERNAL (its prebuilt pty.node / spawn-helper can't be
// inlined) and shipped as a real node_modules tree next to the bundle so its
// require('@lydell/node-pty-<platform>-<arch>/...') resolves at runtime.
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { chmodSync, cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const tauriDir = resolve(here, '..'); // apps/desktop/src-tauri
const repoRoot = resolve(tauriDir, '..', '..', '..');
const daemonEntry = join(repoRoot, 'packages/agent-host/src/index.ts');

const sidecarDir = join(tauriDir, 'sidecar');
const binariesDir = join(tauriDir, 'binaries');

// Node's require.resolve, anchored at the daemon package, finds the real
// (pnpm-symlinked) locations of the native packages.
const req = createRequire(join(repoRoot, 'packages/agent-host/package.json'));

function targetTriple() {
  const arch = { arm64: 'aarch64', x64: 'x86_64' }[process.arch];
  if (process.platform !== 'darwin') {
    throw new Error(`prepare-sidecar currently supports macOS only (got ${process.platform})`);
  }
  if (!arch) throw new Error(`unsupported arch ${process.arch}`);
  return `${arch}-apple-darwin`;
}

function copyNativePackage(pkgName, resolver = req) {
  const pkgDir = dirname(resolver.resolve(`${pkgName}/package.json`));
  const dest = join(sidecarDir, 'node_modules', ...pkgName.split('/'));
  mkdirSync(dirname(dest), { recursive: true });
  // dereference: pnpm links point into the store — copy the real files.
  cpSync(pkgDir, dest, { recursive: true, dereference: true });
  return { pkgDir, dest };
}

async function main() {
  rmSync(sidecarDir, { recursive: true, force: true });
  mkdirSync(sidecarDir, { recursive: true });
  mkdirSync(binariesDir, { recursive: true });

  // 1. Bundle the daemon (workspace deps + ws) into one CJS file.
  await build({
    entryPoints: [daemonEntry],
    outfile: join(sidecarDir, 'daemon.cjs'),
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    // node-pty ships a prebuilt .node + spawn-helper — can't be inlined.
    // bufferutil / utf-8-validate are optional native speedups ws falls back
    // from when absent, so they must not break the bundle.
    external: [
      '@lydell/node-pty',
      '@lydell/node-pty-darwin-arm64',
      '@lydell/node-pty-darwin-x64',
      'bufferutil',
      'utf-8-validate',
    ],
    logLevel: 'info',
  });

  // 2. Ship node-pty (main + this platform's prebuilt binary package) as a
  //    real node_modules tree the bundle can require at runtime. The platform
  //    package is a transitive optionalDependency of node-pty, so resolve it
  //    anchored at node-pty (not the daemon package, which can't see it).
  const { pkgDir: mainPtyDir } = copyNativePackage('@lydell/node-pty');
  const ptyRequire = createRequire(join(mainPtyDir, 'package.json'));
  const { dest: platformPkg } = copyNativePackage(
    `@lydell/node-pty-${process.platform}-${process.arch}`,
    ptyRequire,
  );
  // Tauri's resource copy may drop the exec bit — spawn-helper must stay +x.
  chmodSync(join(platformPkg, 'spawn-helper'), 0o755);

  // 3. Copy the Node runtime as the Tauri sidecar binary. process.execPath is
  //    a self-contained (nvm/official) build that links only system libs.
  const nodeDest = join(binariesDir, `node-${targetTriple()}`);
  cpSync(process.execPath, nodeDest, { dereference: true });
  chmodSync(nodeDest, 0o755);

  console.log(`\n✓ sidecar ready: ${sidecarDir}`);
  console.log(`✓ node runtime: ${nodeDest}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
