import { Cog, Crown, Search, type LucideIcon } from 'lucide-react';
import type { TeamRole } from '@moide/protocol';

export const ROLE_ICONS: Record<TeamRole, LucideIcon> = {
  lead: Crown,
  worker: Cog,
  reviewer: Search,
};
