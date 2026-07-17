/** Re-export — the templates moved to `@moide/protocol` so the team wizard
 * prefills its editable per-member instruction with the exact default text
 * the daemon would otherwise launch with. */
export {
  builtinRoleTemplates,
  leadRoleTemplate,
  workerRoleTemplate,
  reviewerRoleTemplate,
  renderInstruction,
  resolveRoleTemplate,
} from '@moide/protocol';
export type { RoleInstructionTemplates } from '@moide/protocol';
