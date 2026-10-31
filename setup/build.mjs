import { copyFileSync, readdirSync } from 'node:fs';

// tsc emits JavaScript; the HTTP frontend must travel with that output.
for (const file of readdirSync('src/hud')) {
  if (file.endsWith('.html')) copyFileSync(`src/hud/${file}`, `dist/hud/${file}`);
}
