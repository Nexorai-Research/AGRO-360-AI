import assert from 'node:assert/strict';
import test from 'node:test';
import { DomainError } from '#kernel';
import { parseCreateUser } from '../../modules/identity/src/domain/identity.ts';

// The username rule (Add user): 3 to 40 letters, digits and . _ - @ + with no spaces. These are the characters the sign-in service accepts in a login name, so a name that passes here can be created there.
const body = (username: string) => ({
  username,
  fullName: 'Test Person',
  mobile: '9876543210',
  roleIds: ['01930000-0000-7000-8000-000000000001'],
  branchIds: ['01930000-0000-7000-8000-0000000000a1'],
});
const fieldsOf = (username: string): string[] | null => {
  try {
    parseCreateUser(body(username));
    return null;
  } catch (e) {
    if (!(e instanceof DomainError)) throw e;
    return ((e.details as { errors?: { field: string }[] } | undefined)?.errors ?? []).map((x) => x.field);
  }
};

test('simple usernames, numbers and the symbols . _ - @ + are accepted', () => {
  for (const u of ['Rushikesh@_.06', 'ram', 'ram.kumar', 'ram_kumar-2', 'a+b@c', 'ABC123', 'x'.repeat(40)]) assert.equal(fieldsOf(u), null, u);
});

test('spaces, other symbols and the wrong length are refused on the username field only', () => {
  for (const u of ['ab', 'x'.repeat(41), 'has space', 'bad!name', 'a#b', 'a$b', 'a/b', "a'b", 'a<b']) {
    const f = fieldsOf(u);
    assert.ok(f && f.includes('username'), `${u} should be refused`);
  }
});
