import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * User-teachable site shortcuts. Instead of a hardcoded whitelist, any site can
 * be named by the user: "add site LMS https://lms.mycollege.edu", then
 * "open LMS" resolves it. Persisted to .handsfree/sites.json (git-ignored).
 */

type SiteMap = Record<string, string>;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sitesPath =
  process.env.HANDSFREE_SITES_PATH ?? path.resolve(__dirname, '../../.handsfree/sites.json');

const sites: SiteMap = load();

function load(): SiteMap {
  try {
    const parsed = JSON.parse(readFileSync(sitesPath, 'utf8')) as SiteMap;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function save(): void {
  try {
    mkdirSync(path.dirname(sitesPath), { recursive: true });
    writeFileSync(sitesPath, JSON.stringify(sites, null, 2));
  } catch {
    /* best-effort, never break the run */
  }
}

function normalizeUrl(url: string): string {
  const trimmed = url.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

export function addSiteAlias(name: string, url: string): string {
  const key = name.trim().toLowerCase();
  if (!key || !url.trim()) return 'Usage: add site <name> <url>';
  if (!/^[a-z0-9 ._-]+$/i.test(key)) return `Invalid site name "${name}"`;
  sites[key] = normalizeUrl(url);
  save();
  return `Added site ${key} -> ${sites[key]}`;
}

export function removeSiteAlias(name: string): string {
  const key = name.trim().toLowerCase();
  if (sites[key]) {
    delete sites[key];
    save();
    return `Removed site ${key}`;
  }
  return `No site named "${name.trim()}"`;
}

export function listSiteAliases(): string {
  const keys = Object.keys(sites);
  if (!keys.length)
    return 'No saved sites. Add one with "add site <name> <url>" (e.g. add site LMS https://lms.mycollege.edu).';
  return keys.map((key) => `- ${key} -> ${sites[key]}`).join('\n');
}

export function resolveSiteAlias(name: string): string | null {
  return sites[name.trim().toLowerCase()] ?? null;
}
