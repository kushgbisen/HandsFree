import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

test('session memory remembers, lists, forgets, and injects into the planner block', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'handsfree-memory-'));
  process.env.HANDSFREE_MEMORY_PATH = path.join(dir, 'memory.json');
  const mem = await import('../src/agent/memory.ts');

  assert.match(mem.listMemory(), /No memories/);

  mem.remember('I need two tickets for Friday evening');
  mem.remember('I prefer aisle seats');
  const block = mem.memoryBlock();
  assert.match(block, /two tickets/);
  assert.match(block, /aisle seats/);

  mem.recordTurn({
    goal: 'search for movie tickets',
    outcome: 'success',
    reason: 'Results loaded',
    url: 'https://example.com',
    at: Date.now(),
  });
  assert.match(mem.memoryBlock(), /Recent tasks/);
  assert.match(mem.listMemory(), /movie tickets/);

  assert.match(mem.forget('aisle'), /Forgot 1/);
  assert.doesNotMatch(mem.memoryBlock(), /aisle/);

  mem.clearMemory();
  assert.equal(
    mem.listMemory(),
    'No memories yet. Say "remember that I prefer two aisle seats" to add one.',
  );

  await rm(dir, { recursive: true, force: true });
});
