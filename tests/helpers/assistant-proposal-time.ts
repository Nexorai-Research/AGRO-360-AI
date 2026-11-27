/**
 * Test fixture for "time has passed". The database now refuses a proposal whose `created_at` is not its own clock (N6), and `created_at` / `expires_at` are immutable afterwards, so a test that
 * needs a proposal that is already past its time cannot insert one. It inserts a normal live proposal and then ages it here, as the table owner of a DISPOSABLE test database: the update guard is
 * switched off for exactly this statement, inside one transaction, and both timestamps move by the same amount (so the 15-minute cap and "expires after creation" still hold). It is the
 * equivalent of waiting. Never use it against any other database.
 */
interface Admin {
  connect(): Promise<{ query(sql: string, values?: unknown[]): Promise<unknown>; release(): void }>;
}
export async function ageProposal(admin: Admin, id: string, by = '1 hour'): Promise<void> {
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    await c.query(`ALTER TABLE ai.assistant_write_proposal DISABLE TRIGGER assistant_write_proposal_guard`);
    await c.query(`UPDATE ai.assistant_write_proposal SET created_at = created_at - $2::interval, expires_at = expires_at - $2::interval WHERE id = $1`, [
      id,
      by,
    ]);
    await c.query(`ALTER TABLE ai.assistant_write_proposal ENABLE TRIGGER assistant_write_proposal_guard`);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}
