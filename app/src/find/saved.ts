// Hikes you've chosen, kept in this browser.
import type { Hike } from './hikes.ts';
import type { Verdict } from './evidence.ts';
import type { Plan } from './link.ts';
import type { Answer } from './reports.ts';

export interface Saved { id: string; hike: Hike; verdict: Verdict; plan: Plan; savedAt: string; offline: boolean; answer: Answer | null }

const KEY = 'opentrails.hikes';
export function savedHikes(): Saved[] {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') as Saved[]; } catch { return []; }
}
export const idOf = (h: Hike) => `${h.key}:${h.metres}:${h.start.map((v) => v.toFixed(4)).join()}`;
/** Adds or updates one. Throws when the browser's storage is full. */
export function saveHike(s: Saved): void {
  localStorage.setItem(KEY, JSON.stringify([s, ...savedHikes().filter((x) => x.id !== s.id)]));
}
export const removeHike = (id: string) => localStorage.setItem(KEY, JSON.stringify(savedHikes().filter((x) => x.id !== id)));

/** Planned hikes that should be over by now and haven't been answered. */
export const toAnswer = (list: Saved[], now = new Date()) =>
  list.filter((s) => !s.answer && s.plan.when !== '' && Date.parse(s.plan.when) + s.hike.minutes * 60_000 < now.getTime());
