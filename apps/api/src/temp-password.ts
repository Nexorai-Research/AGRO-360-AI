import { randomInt } from 'node:crypto';

// A one-time password for the first admin of a new franchise. Easy to read out over the phone (no 0/O, 1/l/I), always letters and digits (the default password
// policy), 12 characters, drawn with the system random source. The person must change it at the first sign-in (the identity provider enforces that).
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnpqrstuvwxyz';
const DIGIT = '23456789';

export function temporaryPassword(): string {
  const pick = (set: string): string => set[randomInt(set.length)]!;
  const chars = [
    pick(UPPER),
    pick(UPPER),
    pick(UPPER),
    pick(LOWER),
    pick(LOWER),
    pick(LOWER),
    pick(LOWER),
    pick(LOWER),
    pick(DIGIT),
    pick(DIGIT),
    pick(DIGIT),
    pick(DIGIT),
  ];
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j]!, chars[i]!];
  }
  return chars.join('');
}
