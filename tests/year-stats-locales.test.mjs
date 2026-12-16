import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const languages = ['ru', 'en', 'es'];
const dictionaries = Object.fromEntries(languages.map((language) => [
  language,
  JSON.parse(fs.readFileSync(new URL(`../site/lang/account-year-stats.${language}.json`, import.meta.url), 'utf8')),
]));

test('year-statistics locales have identical keys and placeholders', () => {
  const expectedKeys = Object.keys(dictionaries.en).sort();
  for (const language of languages) {
    assert.deepEqual(Object.keys(dictionaries[language]).sort(), expectedKeys, language);
    for (const [key, value] of Object.entries(dictionaries[language])) {
      const placeholders = (value.match(/\{[a-zA-Z]+\}/g) || []).sort();
      const expectedPlaceholders = (dictionaries.en[key].match(/\{[a-zA-Z]+\}/g) || []).sort();
      assert.deepEqual(placeholders, expectedPlaceholders, `${language}:${key}`);
    }
  }
});

test('every static year-statistics translation key exists in all locales', () => {
  const html = fs.readFileSync(new URL('../site/pages/account-year-stats.html', import.meta.url), 'utf8');
  const keys = [...html.matchAll(/data-i18n="([^"]+)"/g)].map((match) => match[1]);
  for (const key of keys) {
    for (const language of languages) {
      assert.ok(dictionaries[language][key], `${language}:${key}`);
    }
  }
});

test('year button is parameterized identically in all account locales', () => {
  for (const language of languages) {
    const dictionary = JSON.parse(fs.readFileSync(new URL(`../site/lang/account.${language}.json`, import.meta.url), 'utf8'));
    assert.match(dictionary['btn-year-rewind'], /\{year\}/);
    assert.equal(dictionary['btn-2025-rewind'], undefined);
  }
});
