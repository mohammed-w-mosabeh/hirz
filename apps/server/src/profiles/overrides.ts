import { profileOverridesSchema, type ProfileOverrides } from '@hirz/shared';
import type { UserRow } from '../repos/users.ts';

const EMPTY: ProfileOverrides = { pillars: {}, items: {} };

/** The user's custom-profile overrides (ADR 0037); anything unreadable counts as none. */
export function profileOverrides(u: Pick<UserRow, 'settingsJson'>): ProfileOverrides {
  const r = profileOverridesSchema.safeParse(u.settingsJson.profileOverrides ?? {});
  return r.success ? r.data : EMPTY;
}

export const isCustomized = (o: ProfileOverrides): boolean =>
  Object.keys(o.pillars).length > 0 || Object.keys(o.items).length > 0;

/** Drop empty item entries so "reset everything by hand" means "not customised". */
export function tidy(o: ProfileOverrides): ProfileOverrides {
  const items = Object.fromEntries(
    Object.entries(o.items).filter(([, v]) => v.weight !== undefined || v.applicable !== undefined),
  );
  return { pillars: o.pillars, items };
}
