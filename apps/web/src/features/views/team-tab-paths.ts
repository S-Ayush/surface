// Addresses of a team's built-in views (SPEC-021 §3.1).
import type { BuiltInTab } from '@surface/domain';

export const teamTabPath = (key: string, tab: BuiltInTab): string =>
  `/team/${encodeURIComponent(key)}/${tab}`;

export const viewPath = (id: string): string => `/view/${encodeURIComponent(id)}`;
