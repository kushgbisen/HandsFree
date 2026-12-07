import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

test('site aliases add, resolve, list, and remove', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'handsfree-sites-'));
  process.env.HANDSFREE_SITES_PATH = path.join(dir, 'sites.json');
  const sites = await import('../src/agent/sites.js');

  assert.match(sites.listSiteAliases(), /No saved sites/);

  sites.addSiteAlias('LMS', 'lms.mycollege.edu');
  assert.equal(sites.resolveSiteAlias('lms'), 'https://lms.mycollege.edu');
  assert.match(sites.listSiteAliases(), /lms -> https:\/\/lms.mycollege.edu/);

  sites.addSiteAlias('college portal', 'https://portal.example.com/login');
  assert.equal(sites.resolveSiteAlias('college portal'), 'https://portal.example.com/login');

  sites.removeSiteAlias('LMS');
  assert.equal(sites.resolveSiteAlias('lms'), null);

  await rm(dir, { recursive: true, force: true });
});
