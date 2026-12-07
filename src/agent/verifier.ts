import type { Receipt } from '../browser/actions.js';
import type { Observation } from '../browser/observe.js';

export const normalize = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase();

export function blocker(observation: Observation): string | null {
  const text = [...observation.alerts, observation.title, observation.text].join(' ');
  const match = text.match(
    /captcha|verify (?:that )?you are human|unusual traffic|access denied|(?:sign|log) in to continue/i,
  );
  return match ? `Page is blocked: ${match[0]}` : null;
}

/** Common finish conditions are checked locally, with no verifier model request. */
export function verifyLocal(
  goal: string,
  observation: Observation,
  receipt: Receipt,
): string | null {
  if (blocker(observation)) return null;
  // Navigation success is not an answer: report-style goals must be completed
  // with evidence, not short-circuited by a URL match.
  if (
    /\b(tell|report|say|what|which|who|whom|whose|summari[sz]e|explain|how many|how much)\b/i.test(
      goal,
    )
  )
    return null;
  const query = goal
    .match(/^(?:please\s+)?(?:search(?: for)?|look up|google)\s+(.+)$/i)?.[1]
    .replace(/^"|"$/g, '');
  if (query && (receipt.submitAttempted || receipt.tool === 'navigate')) {
    const url = new URL(observation.url);
    const actual =
      url.searchParams.get('q') ??
      url.searchParams.get('search_query') ??
      url.searchParams.get('query') ??
      url.searchParams.get('search');
    if (actual && normalize(actual) === normalize(query)) return `Results loaded for "${actual}"`;
    const title = observation.title.split(/\s[-–—|]\s/)[0];
    if (observation.url !== receipt.fromUrl && normalize(title) === normalize(query))
      return `Opened "${title}" after search; destination title confirmed`;
  }
  const fill = goal.match(/^(?:fill|type(?: into)?)\s+(.+?)\s+with\s+(.+)$/i);
  if (
    fill &&
    receipt.tool === 'fill' &&
    !receipt.submitAttempted &&
    receipt.valueMatches &&
    normalize(receipt.target ?? '').includes(normalize(fill[1])) &&
    receipt.value === fill[2].replace(/^"|"$/g, '')
  )
    return `Filled ${receipt.target}; exact value confirmed`;
  const click = goal.match(/^(?:click|tap|press)(?: on)?\s+(.+)$/i);
  if (
    click &&
    receipt.tool === 'click' &&
    normalize(receipt.target ?? '').includes(normalize(click[1]))
  )
    return `Clicked ${receipt.target}${receipt.changed ? '; page change observed' : ''}`;
  if (
    /^(?:open|visit|go to)\b/i.test(goal) &&
    receipt.tool === 'click' &&
    receipt.href &&
    new URL(receipt.href).href === new URL(observation.url).href
  )
    return `Opened ${receipt.target}; destination confirmed`;
  if (/^scroll\b/i.test(goal) && receipt.tool === 'scroll' && receipt.changed)
    return 'Page scrolled';
  return null;
}

export function evidenceExists(
  quote: string,
  observation: Observation,
  receipts: Receipt[],
): boolean {
  const sources = [
    observation.title,
    observation.url,
    observation.text,
    ...observation.alerts,
    ...observation.candidates
      .filter((c) => !c.sensitive)
      .map((c) =>
        JSON.stringify({ name: c.name, value: c.value, checked: c.checked, selected: c.selected }),
      ),
    ...receipts.filter((r) => r.valueMatches).map((r) => `${r.target}: value ${r.value} confirmed`),
  ];
  return !!normalize(quote) && sources.some((text) => normalize(text).includes(normalize(quote)));
}
