import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

test('credential vault saves, gets, lists, and removes without exposing passwords in lists', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'handsfree-creds-'));
  process.env.HANDSFREE_CREDENTIALS_PATH = path.join(dir, 'credentials.json');
  const creds = await import('../src/agent/credentials.js');

  assert.match(creds.listCredentials(), /No saved logins/);

  creds.saveCredential('LMS', 'alice', 's3cret-pass');
  assert.deepEqual(creds.getCredential('lms'), { username: 'alice', password: 's3cret-pass' });

  const list = creds.listCredentials();
  assert.match(list, /lms/);
  assert.match(list, /alice/);
  assert.doesNotMatch(list, /s3cret-pass/);

  creds.removeCredential('LMS');
  assert.equal(creds.getCredential('lms'), null);

  await rm(dir, { recursive: true, force: true });
});
