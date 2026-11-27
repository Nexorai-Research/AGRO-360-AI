import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import * as labels from '../../apps/web/src/admin-labels.js';

const L = labels as Record<'actionLabel' | 'roleLabel' | 'formLabel' | 'branchLabel', (...a: any[]) => string>;

test('an audit action reads as words without the module name', () => {
  assert.equal(L.actionLabel!('identity.session.sign_in'), 'Session sign in');
  assert.equal(L.actionLabel!('platform.franchise.access.update'), 'Franchise access update');
  assert.equal(L.actionLabel!('hr.leave.approve'), 'Leave approve');
  assert.equal(L.actionLabel!('pos.shift.open'), 'Shift open');
  assert.equal(L.actionLabel!('export.run'), 'Export run');
});

test('a role key and a form id read as names', () => {
  assert.equal(L.roleLabel!('franchise_admin'), 'Franchise Admin');
  assert.equal(L.roleLabel!('hr_manager'), 'HR Manager');
  assert.equal(L.formLabel!('users.create'), 'Add user');
  assert.equal(L.formLabel!('stock.count'), 'Stock count');
});

test('branches are named, with a count for the rest', () => {
  const names = new Map([
    ['a', 'Main'],
    ['b', 'Pune'],
    ['c', 'Nashik'],
  ]);
  assert.equal(L.branchLabel!({ allBranches: true, branchIds: [] }, names), 'All branches');
  assert.equal(L.branchLabel!({ branchIds: [] }, names), 'None (no access)');
  assert.equal(L.branchLabel!({ branchIds: ['a'] }, names), 'Main');
  assert.equal(L.branchLabel!({ branchIds: ['a', 'b', 'c'] }, names), 'Main, Pune +1 more');
  assert.equal(L.branchLabel!({ branchIds: ['z'] }, names), '1 assigned');
});
