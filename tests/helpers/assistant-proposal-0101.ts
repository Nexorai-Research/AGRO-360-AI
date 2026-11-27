import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// WP-T3b: migration 0101 (lifecycle hardening) sits on top of 0100. Tests that drop the 0100 objects by hand (the documented manual rollback) must first remove the three objects of 0101 that
// depend on them, and re-apply 0101 after re-applying 0100. These statements are the ones of the ROLLBACK note of 0101 that are needed for that (its index and function bodies go with the tables).
export const FILE_0101 = join(process.cwd(), 'database', 'migrations', '0101_m15_assistant_write_proposal_lifecycle_hardening.sql');
export const ROLLBACK_0101: string[] = [
  'DROP VIEW ai.assistant_write_proposal_executed_without_event',
  'DROP TRIGGER assistant_write_proposal_executed_has_event ON ai.assistant_write_proposal',
  'DROP FUNCTION ai.assistant_write_proposal_executed_has_event()',
];
/** The text of 0101 without its trailing rollback note, for re-applying it after a re-applied 0100. */
export const body0101 = (): string => readFileSync(FILE_0101, 'utf8').replace(/^-- ROLLBACK[\s\S]*$/m, '');
