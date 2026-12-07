import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Local credential vault for deterministic login. Passwords are stored in
 * plaintext in a git-ignored file on the user's own machine — acceptable for a
 * demo, never logged to the HUD/trace, and never sent to the LLM.
 */

export type Credential = { username: string; password: string };
type CredentialMap = Record<string, Credential>;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const credentialsPath =
  process.env.HANDSFREE_CREDENTIALS_PATH ??
  path.resolve(__dirname, '../../.handsfree/credentials.json');

const credentials: CredentialMap = load();

function load(): CredentialMap {
  try {
    const parsed = JSON.parse(readFileSync(credentialsPath, 'utf8')) as CredentialMap;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function save(): void {
  try {
    mkdirSync(path.dirname(credentialsPath), { recursive: true });
    writeFileSync(credentialsPath, JSON.stringify(credentials, null, 2));
  } catch {
    /* best-effort, never break the run */
  }
}

export function saveCredential(site: string, username: string, password: string): string {
  const key = site.trim().toLowerCase();
  if (!key || !username.trim() || !password)
    return 'Usage: save login <site> <username> <password>';
  credentials[key] = { username: username.trim(), password };
  save();
  return `Saved login for ${key} (user ${username.trim()})`;
}

export function getCredential(site: string): Credential | null {
  return credentials[site.trim().toLowerCase()] ?? null;
}

export function removeCredential(site: string): string {
  const key = site.trim().toLowerCase();
  if (credentials[key]) {
    delete credentials[key];
    save();
    return `Removed login for ${key}`;
  }
  return `No saved login for "${site.trim()}"`;
}

export function listCredentials(): string {
  const keys = Object.keys(credentials);
  if (!keys.length)
    return 'No saved logins. Add one with "save login <site> <username> <password>".';
  return keys.map((key) => `- ${key} (user ${credentials[key].username})`).join('\n');
}
