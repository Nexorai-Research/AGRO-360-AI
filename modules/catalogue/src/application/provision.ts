import { uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { DEFAULT_CATEGORIES, DEFAULT_UOMS } from '../domain/catalogue.ts';
import type { DefaultCategory } from '../domain/catalogue.ts';

/**
 * Day-one catalogue defaults for a new franchise (M01 UC-003 provisioner for M04): the UC-046 category tree and the agro units. Idempotent and non-destructive: the
 * tree is created only when the franchise has NO category yet, and a unit that already exists is left alone. No HSN or GST value is pre-filled (M03-OD-12).
 * Declared structurally (not as the M01 `Provisioner` type): M04 may import M03 only (SAD 6.3), and the registry accepts any object of this shape.
 */
export const catalogueProvisioner: { key: string; templateVersion: string; run(tx: Tx): Promise<void> } = {
  key: 'catalogue.defaults',
  templateVersion: '1',
  async run(tx: Tx) {
    await seedUoms(tx);
    const any = await tx.query(`SELECT 1 FROM catalogue.category LIMIT 1`);
    if (any.rowCount) return;
    const put = async (c: DefaultCategory, parentId: string | null, level: number, order: number): Promise<void> => {
      const id = uuidv7();
      await tx.query(
        `INSERT INTO catalogue.category (tenant_id, id, parent_id, name, level, sort_order, batch_required, expiry_required, regulated_type) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, parentId, c.name, level, order, c.batch, c.expiry, c.regulated],
      );
      let i = 0;
      for (const k of c.children ?? []) await put(k, id, level + 1, (i += 10));
    };
    let i = 0;
    for (const c of DEFAULT_CATEGORIES) await put(c, null, 1, (i += 10));
  },
};

export async function seedUoms(tx: Tx): Promise<void> {
  for (const u of DEFAULT_UOMS)
    await tx.query(
      `INSERT INTO catalogue.uom (tenant_id, id, code, name, "precision") VALUES (shared.current_tenant(), $1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [uuidv7(), u.code, u.name, u.precision],
    );
}
