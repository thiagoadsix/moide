export * from './types.js';
export { shellAdapter } from './shell.js';
export { claudeCodeAdapter } from './claude-code.js';

import type { AgentAdapter } from './types.js';
import { shellAdapter } from './shell.js';
import { claudeCodeAdapter } from './claude-code.js';

/** Registro dos adapters embutidos, na ordem de exibição da UI. */
export const builtinAdapters: AgentAdapter[] = [claudeCodeAdapter, shellAdapter];
