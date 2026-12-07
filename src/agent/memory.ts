import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Lightweight, deterministic session memory — no extra model calls. Stores
 * explicit user facts ("remember ...") and a rolling summary of recent tasks,
 * then injects both into the planner prompt so multi-turn needs survive.
 */

export type MemoryTurn = {
  goal: string;
  outcome: string;
  reason: string;
  url: string;
  at: number;
};

type MemoryState = { facts: string[]; turns: MemoryTurn[] };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const memoryPath =
  process.env.HANDSFREE_MEMORY_PATH ?? path.resolve(__dirname, '../../.handsfree/memory.json');

let state: MemoryState = load();

function load(): MemoryState {
  try {
    const parsed = JSON.parse(readFileSync(memoryPath, 'utf8')) as Partial<MemoryState>;
    return {
      facts: Array.isArray(parsed.facts) ? parsed.facts : [],
      turns: Array.isArray(parsed.turns) ? parsed.turns : [],
    };
  } catch {
    return { facts: [], turns: [] };
  }
}

function save(): void {
  try {
    mkdirSync(path.dirname(memoryPath), { recursive: true });
    writeFileSync(memoryPath, JSON.stringify(state, null, 2));
  } catch {
    /* memory is best-effort and must never break the run */
  }
}

export function remember(fact: string): string {
  const clean = fact
    .trim()
    .replace(/[.!?]+$/, '')
    .replace(/\s+/g, ' ');
  if (!clean) return 'Nothing to remember';
  if (!state.facts.some((f) => f.toLowerCase() === clean.toLowerCase())) state.facts.push(clean);
  if (state.facts.length > 50) state.facts.splice(0, state.facts.length - 50);
  save();
  return `Remembered: ${clean}`;
}

export function forget(match: string): string {
  const needle = match.trim().toLowerCase();
  const before = state.facts.length;
  state.facts = state.facts.filter((f) => !f.toLowerCase().includes(needle));
  save();
  return before === state.facts.length
    ? `Nothing matched "${match.trim()}"`
    : `Forgot ${before - state.facts.length} item(s) matching "${match.trim()}"`;
}

export function clearMemory(): string {
  state = { facts: [], turns: [] };
  save();
  return 'Memory cleared';
}

export function listMemory(): string {
  if (!state.facts.length && !state.turns.length)
    return 'No memories yet. Say "remember that I prefer two aisle seats" to add one.';
  const facts = state.facts.map((f) => `- ${f}`).join('\n');
  const turns = state.turns
    .slice(-6)
    .map((t) => `- ${t.goal} → ${t.outcome}${t.reason ? `: ${t.reason}` : ''}`)
    .join('\n');
  return [facts ? `Remembered needs:\n${facts}` : '', turns ? `Recent tasks:\n${turns}` : '']
    .filter(Boolean)
    .join('\n\n');
}

export function recordTurn(turn: MemoryTurn): void {
  state.turns.push(turn);
  if (state.turns.length > 20) state.turns.splice(0, state.turns.length - 20);
  save();
}

/** Compact text injected into the planner prompt; empty string when there is nothing yet. */
export function memoryBlock(maxTurns = 8): string {
  const facts = state.facts
    .slice(-50)
    .map((f) => `- ${f}`)
    .join('\n');
  const turns = state.turns
    .slice(-maxTurns)
    .map((t) => `- ${t.goal} → ${t.outcome}${t.reason ? `: ${t.reason}` : ''}`)
    .join('\n');
  const parts: string[] = [];
  if (facts) parts.push(`Remembered user needs (apply these when relevant):\n${facts}`);
  if (turns) parts.push(`Recent tasks:\n${turns}`);
  return parts.join('\n\n');
}

export function getMemory(): MemoryState {
  return { facts: [...state.facts], turns: [...state.turns] };
}
