import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';

// Static HTML that must travel with the compiled server. src/hud holds only
// assets (no .ts any more), so tsc does not create dist/hud for us - make it.
const from = 'src/hud';
const to = 'dist/hud';
if (existsSync(from)) {
  mkdirSync(to, { recursive: true });
  for (const file of readdirSync(from)) {
    if (file.endsWith('.html')) copyFileSync(`${from}/${file}`, `${to}/${file}`);
  }
}
