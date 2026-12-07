import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';

/**
 * Rehearsal / backup driver for a live demo. Spawns the real server on a free
 * port and walks through the "wow" moments in order, so the demo works even
 * with no mic, no model, or a shaky network. Prints timings as it goes.
 *
 *   npm run demo
 *   npm run demo -- "open Google, then search for cats"
 */
const script = process.argv.slice(2).length
  ? process.argv.slice(2)
  : [
      'open Hacker News',
      'open Wikipedia, then search for artificial intelligence, then open the first result',
      'remember that I need two tickets for Friday evening',
      'what do you remember',
      'scroll down',
    ];

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const pickUrl = (logs: string) => logs.match(/listening on (http:\/\/localhost:\d+)/)?.[1];

async function main(): Promise<void> {
  console.log('╔══════════════════════════════════════════╗');
  console.log('║   HandsFree — live demo rehearsal        ║');
  console.log('╚══════════════════════════════════════════╝\n');

  const child: ChildProcess = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    env: {
      ...process.env,
      HANDSFREE_PORT: process.env.HANDSFREE_PORT ?? '0',
      HEADLESS: process.env.HEADLESS ?? 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let logs = '';
  child.stdout!.on('data', (data) => {
    logs += data;
    process.stdout.write(data);
  });
  child.stderr!.on('data', (data) => {
    logs += data;
    process.stderr.write(data);
  });

  const deadline = Date.now() + 45000;
  let address: string | undefined;
  while (!address) {
    address = pickUrl(logs);
    if (Date.now() > deadline || child.exitCode !== null)
      throw new Error(logs || 'demo server did not start');
    if (!address) await wait(100);
  }
  while ((await fetch(address + '/state').then((r) => r.json())).status !== 'Idle') {
    if (Date.now() > deadline) throw new Error('browser did not become idle');
    await wait(100);
  }

  const run = async (text: string): Promise<Record<string, unknown>> => {
    console.log(`\n▶ ${text}`);
    const started = Date.now();
    try {
      const response = await fetch(address + '/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      const result = (await response.json()) as Record<string, unknown>;
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      const tag = result.success === true ? '✓ OK' : result.interrupted ? '■ STOPPED' : '✗ FAIL';
      console.log(`  ${tag} (${seconds}s) → ${JSON.stringify(result.message ?? result)}`);
      return result;
    } catch (error) {
      console.log(`  ✗ request error → ${error instanceof Error ? error.message : error}`);
      return { success: false, message: String(error) };
    }
  };

  for (const text of script) await run(text);

  // Interrupt theater: start a command, then stop it mid-flight.
  console.log('\n▶ interrupt rehearsal (start, then stop)');
  const pending = run('open Google, then search for cats');
  await wait(Number(process.env.DEMO_STOP_MS ?? 600));
  await run('stop');
  const pendingResult = await pending;
  console.log(
    `  ${pendingResult.interrupted ? '✓ aborted the pending run' : '✗ did not abort'} → ${JSON.stringify(pendingResult.message ?? pendingResult)}`,
  );

  const memory = await fetch(address + '/memory').then((r) => r.json());
  console.log('\n════════ Final memory ════════');
  console.log(JSON.stringify(memory, null, 2));

  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  await exited;
  console.log('\nDemo complete. Run `npm run dev` for the real thing.');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
