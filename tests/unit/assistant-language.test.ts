import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectLanguage,
  fallbackMessage,
  formatDate,
  formatInr,
  languageInstruction,
  preserveIdentifiers,
  resolveLanguage,
} from '../../modules/ai/src/domain/assistant-language.ts';

test('Devanagari splits into Marathi and Hindi', () => {
  assert.equal(detectLanguage('मला आजची विक्री किती आहे'), 'mr');
  assert.equal(detectLanguage('मुझे आज की बिक्री बताओ, क्या है'), 'hi');
  assert.equal(detectLanguage('गाळप'), 'mr'); // the letter ळ is Marathi
  assert.equal(detectLanguage('बिक्री'), 'hi'); // no markers: Hindi by default
});

test('Japanese and Latin scripts', () => {
  assert.equal(detectLanguage('今日の売上を教えてください'), 'ja');
  assert.equal(detectLanguage('漢字のみ'), 'ja');
  assert.equal(detectLanguage('bhai aaj ki sales kitni hai'), 'hi');
  assert.equal(detectLanguage('show me today sales'), 'en');
  assert.equal(detectLanguage('12345', 'mr'), 'mr');
});

test('resolveLanguage falls back to en for unsupported or unapproved', () => {
  assert.equal(resolveLanguage({ requested: 'mr', detected: 'hi', supported: ['en', 'hi', 'mr'] }), 'mr');
  assert.equal(resolveLanguage({ requested: 'fr', detected: 'hi', supported: ['en', 'hi'] }), 'hi');
  assert.equal(resolveLanguage({ requested: 'ja', detected: 'ja', supported: ['en'] }), 'en');
  assert.equal(resolveLanguage({ supported: ['en'] }), 'en');
});

test('INR keeps rupee sign and Indian grouping in every language', () => {
  for (const l of ['en', 'hi', 'mr', 'ja'] as const) assert.equal(formatInr(123456.5, l), '₹1,23,456.50');
  assert.equal(formatInr(1234567, 'en'), '₹12,34,567');
  assert.equal(formatInr(999, 'en'), '₹999');
  assert.equal(formatInr(-5000, 'ja'), '-₹5,000');
  assert.equal(formatInr(1500, 'hi', { localDigits: true }), '₹१,५००');
  assert.doesNotMatch(formatInr(100, 'ja'), /[¥￥]/);
});

test('formatDate is stable for bare dates and uses the time zone for timestamps', () => {
  assert.match(formatDate('2026-11-16', 'en'), /16/);
  assert.match(formatDate('2026-11-16', 'ja'), /2026/);
  // 20:00Z on the 15th is already the 16th in Kolkata
  assert.match(formatDate('2026-11-15T20:00:00Z', 'en'), /16/);
  assert.equal(formatDate('nope', 'en'), 'nope');
});

test('identifiers survive a translation round trip untouched', () => {
  const src = 'Invoice INV-2026-0042 for GSTIN 27ABCDE1234F1Z5, SKU12345 and 3f2b8c1e-1a2b-4c3d-8e9f-0123456789ab.';
  const { masked, restore } = preserveIdentifiers(src);
  assert.doesNotMatch(masked, /INV-2026|27ABCDE|SKU12345|3f2b8c1e/);
  assert.equal(restore(masked), src);
  const translated = masked.replace('Invoice', 'चालान').replace('for', 'के लिए');
  assert.match(restore(translated), /INV-2026-0042/);
  assert.match(restore(translated), /27ABCDE1234F1Z5/);
});

test('prompt instruction and fallbacks exist for the four languages', () => {
  assert.match(languageInstruction('mr'), /Marathi/);
  assert.match(languageInstruction('en'), /₹1,23,456\.50/);
  for (const l of ['en', 'hi', 'mr', 'ja'] as const) {
    for (const k of ['refusal', 'clarification', 'unavailable'] as const) assert.ok(fallbackMessage(k, l).length > 10);
  }
  assert.notEqual(fallbackMessage('refusal', 'hi'), fallbackMessage('refusal', 'mr'));
});
