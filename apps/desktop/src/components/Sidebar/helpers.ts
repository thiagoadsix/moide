import { generateRandomName } from '../../lib/random-name';

/** Default new-branch suggestion — `feat/<random-name>`, same
 * adjective-noun generator as session naming, so a new workspace never
 * requires typing a branch name by hand (editable, with a shuffle button,
 * same as the session-naming dialog). */
export function defaultBranchName(): string {
  return `feat/${generateRandomName()}`;
}

export const toggleSetMember = (set: Set<string>, id: string): Set<string> => {
  const next = new Set(set);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
};
