import { resolveSiteAlias } from './sites.js';

const SITES: Record<string, string> = {
  google: 'https://www.google.com/',
  youtube: 'https://www.youtube.com/',
  wikipedia: 'https://www.wikipedia.org/',
  github: 'https://github.com/',
  'hacker news': 'https://news.ycombinator.com/',
  gmail: 'https://mail.google.com/',
  reddit: 'https://www.reddit.com/',
  amazon: 'https://www.amazon.in/',
};
const VERB =
  /^(?:please\s+)?(?:open|go to|visit|navigate|search|look up|google|find|play|watch|click|press|tap|fill|type|enter|write|set|scroll|pause|mute|comment|like|submit)\b/i;

export function splitGoal(goal: string): string[] {
  const quotes: string[] = [];
  const protectedGoal = goal.trim().replace(/"[^"]*"/g, (text) => {
    quotes.push(text);
    return `__QUOTE${quotes.length - 1}__`;
  });
  let parts = protectedGoal
    .split(/\s+(?:and then|then|after that|next|finally)\s+|[,;]\s*/i)
    .map((p) => p.trim().replace(/^(?:and then|then|after that|next|finally)\s+/i, ''))
    .filter(Boolean);
  if (parts.length === 1) {
    const sides = protectedGoal.split(/\s+and\s+/i).map((p) => p.trim());
    if (sides.length > 1 && sides.every((p) => VERB.test(p))) parts = sides;
  }
  if (!parts.every((p) => VERB.test(p))) parts = [protectedGoal];
  if (parts.length > 5) throw new Error('Use at most five tasks in one command');
  return parts.map((p) =>
    p.replace(/__QUOTE(\d+)__/g, (_match, index: string) => quotes[Number(index)]),
  );
}

/** Resolve a site name/URL to a URL: user alias -> built-in -> URL -> localhost -> domain. */
export function resolveUrl(name: string): string | null {
  const clean = name
    .replace(/\s+(?:official\s+)?(?:website|site|page)$/i, '')
    .replace(/[.!]+$/, '')
    .trim();
  const site = resolveSiteAlias(clean) ?? SITES[clean.toLowerCase()];
  if (site) return site;
  if (/^https?:\/\/\S+$/i.test(clean)) return clean;
  if (/^localhost(?::\d+)?(?:\/\S*)?$/i.test(clean)) return `http://${clean}`;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(?:\/\S*)?$/i.test(clean)) return `https://${clean}`;
  return null;
}

/** Only unambiguous site/URL goals take the zero-model fast path. */
export function directTarget(goal: string): string | null {
  const match = goal.match(/^(?:please\s+)?(?:open|go to|visit|navigate to)\s+(.+?)\s*$/i);
  if (!match) return null;
  return resolveUrl(match[1]);
}

/** "login to LMS" / "sign in to site" -> site name, or null. */
export function loginGoal(goal: string): string | null {
  const match = goal.match(/^(?:please\s+)?(?:log\s?in|sign\s?in)(?:\s+to)?\s+(.+?)\s*$/i);
  return match ? match[1].trim() : null;
}
