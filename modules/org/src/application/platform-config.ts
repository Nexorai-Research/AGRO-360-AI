import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import { FIELD_REGISTRY, MENU_REGISTRY, parseFieldConfig, parseMenuConfig } from '../domain/platform-config.ts';
import { audit } from './common.ts';

// Field configuration and menu configuration. Reading is open to every signed-in user (forms and menus must render for them); writing needs org.settings.manage,
// enforced by the API. A franchise only ever stores overrides: the defaults come from the registry, so a new field appears without a data migration.

export interface FieldConfigView {
  field: string;
  label: string;
  locked: boolean;
  visible: boolean;
  required: boolean | null;
  labels: Record<string, string>;
  sortOrder: number | null;
}
export interface MenuConfigView {
  key: string;
  label: string;
  labels: Record<string, string>;
  sortOrder: number;
}

export function listConfigurableScreens(): { screen: string; fields: number }[] {
  return Object.entries(FIELD_REGISTRY).map(([screen, f]) => ({ screen, fields: Object.keys(f).length }));
}

export async function getFieldConfig(tx: Tx, screen: string): Promise<{ screen: string; fields: FieldConfigView[] }> {
  const registry = FIELD_REGISTRY[screen];
  if (!registry) throw new DomainError('NOT_FOUND', 'screen not found');
  const rows = await tx.query<{ field: string; visible: boolean | null; required: boolean | null; labels: Record<string, string>; sort_order: number | null }>(
    `SELECT field, visible, required, labels, sort_order FROM org.field_config WHERE screen = $1`,
    [screen],
  );
  const by = new Map(rows.rows.map((r) => [r.field, r]));
  return {
    screen,
    fields: Object.entries(registry).map(([field, def]) => {
      const o = by.get(field);
      return {
        field,
        label: def.label,
        locked: def.locked === true,
        visible: def.locked ? true : (o?.visible ?? true),
        required: def.locked || def.alwaysRequired ? true : (o?.required ?? null),
        labels: o?.labels ?? {},
        sortOrder: o?.sort_order ?? null,
      };
    }),
  };
}

/** Replaces the overrides of the listed fields (fields not listed keep theirs). A field left with no override at all is removed. */
export async function saveFieldConfig(tx: Tx, screen: string, body: unknown): Promise<{ screen: string; fields: FieldConfigView[] }> {
  const patches = parseFieldConfig(screen, body);
  for (const p of patches) {
    const empty = (p.visible ?? null) === null && (p.required ?? null) === null && Object.keys(p.labels).length === 0 && (p.sortOrder ?? null) === null;
    if (empty) {
      await tx.query(`DELETE FROM org.field_config WHERE screen = $1 AND field = $2`, [screen, p.field]);
      continue;
    }
    await tx.query(
      `INSERT INTO org.field_config (tenant_id, screen, field, visible, required, labels, sort_order, updated_by)
       VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::jsonb, $6, $7)
       ON CONFLICT (tenant_id, screen, field) DO UPDATE SET visible = $3, required = $4, labels = $5::jsonb, sort_order = $6, updated_by = $7, updated_at = now()`,
      [screen, p.field, p.visible ?? null, p.required ?? null, JSON.stringify(p.labels), p.sortOrder ?? null, tx.ctx.actorId],
    );
  }
  await audit(tx, 'org.field_config.update', 'org.field_config', undefined, { screen, fields: patches.map((p) => p.field) });
  return getFieldConfig(tx, screen);
}

export async function getMenuConfig(tx: Tx): Promise<{ items: MenuConfigView[] }> {
  const rows = await tx.query<{ menu_key: string; labels: Record<string, string>; sort_order: number | null }>(
    `SELECT menu_key, labels, sort_order FROM org.menu_config`,
  );
  const by = new Map(rows.rows.map((r) => [r.menu_key, r]));
  const items = Object.entries(MENU_REGISTRY).map(([key, def]) => {
    const o = by.get(key);
    return { key, label: def.label, labels: o?.labels ?? {}, sortOrder: o?.sort_order ?? def.order };
  });
  items.sort((a, b) => a.sortOrder - b.sortOrder || a.key.localeCompare(b.key));
  return { items };
}

export async function saveMenuConfig(tx: Tx, body: unknown): Promise<{ items: MenuConfigView[] }> {
  const patches = parseMenuConfig(body);
  for (const p of patches) {
    if (Object.keys(p.labels).length === 0 && (p.sortOrder ?? null) === null) {
      await tx.query(`DELETE FROM org.menu_config WHERE menu_key = $1`, [p.key]);
      continue;
    }
    await tx.query(
      `INSERT INTO org.menu_config (tenant_id, menu_key, labels, sort_order, updated_by) VALUES (shared.current_tenant(), $1, $2::jsonb, $3, $4)
       ON CONFLICT (tenant_id, menu_key) DO UPDATE SET labels = $2::jsonb, sort_order = $3, updated_by = $4, updated_at = now()`,
      [p.key, JSON.stringify(p.labels), p.sortOrder ?? null, tx.ctx.actorId],
    );
  }
  await audit(tx, 'org.menu_config.update', 'org.menu_config', undefined, { items: patches.map((p) => p.key) });
  return getMenuConfig(tx);
}
