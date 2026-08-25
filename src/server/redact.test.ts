import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactSecrets } from './redact.js';

test('masks credentials that show up in pasted prompts', () => {
  const cases = [
    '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',
    'ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ012345',
    'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789',
    'xoxb-1234567890-abcdefghijkl',
    'AKIAIOSFODNN7EXAMPLE',
    'AIzaSyA1234567890abcdefghijklmnopqrstuvw',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
  ];
  for (const secret of cases) {
    const out = redactSecrets(`here is the token ${secret} use it`);
    assert.ok(!out.includes(secret), `leaked: ${secret.slice(0, 12)}…`);
    assert.match(out, /redacted/);
  }
});

test('masks assigned secrets but keeps the key name', () => {
  const out = redactSecrets('API_KEY="abcdef1234567890ghijkl"');
  assert.ok(!out.includes('abcdef1234567890ghijkl'));
  assert.match(out, /API_KEY=/);
});

test('leaves ordinary prompts untouched', () => {
  const plain = 'Refactor the auth module and migrate every screen to the new router';
  assert.equal(redactSecrets(plain), plain);
});
