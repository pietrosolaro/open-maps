// Trail data model and the "how far can you trust this trail" logic from the original demo.

/** [date, OSM user, sac_scale value after the edit, kind] where kind 2 = sac set, 1 = sac changed, 0 = other edit */
export type HistoryEntry = [string, string, string, number];

export interface Trail {
  id: string;
  name: string;
  sac: string;
  surface: string;
  contributors: number;
  history: HistoryEntry[];
  coords: [number, number][];
}

export interface Place { lon: number; lat: number; name: string; ele: number }

export interface PicosData { trails: Trail[]; peaks: Place[]; huts: Place[] }

export const SAC: Record<string, { color: string; label: string; desc: string }> = {
  '1': { color: '#6abf4b', label: 'T1 · Hiking', desc: 'Marked trail, no special gear' },
  '2': { color: '#d4c445', label: 'T2 · Mountain hiking', desc: 'Some surefootedness required' },
  '3': { color: '#e8922a', label: 'T3 · Demanding mountain', desc: 'Good surefootedness, exposure' },
  '4': { color: '#d94f3a', label: 'T4 · Alpine hiking', desc: 'Route-finding, some scrambling' },
  '5': { color: '#b034c4', label: 'T5 · Demanding alpine', desc: 'Advanced mountaineering skills' },
  '6': { color: '#4a6ee0', label: 'T6 · Difficult alpine', desc: 'Expert, ropes often needed' },
};

export type ColourMode = 'sac' | 'confidence' | 'freshness' | 'popularity';

export const GOOD = '#6abf4b', OK = '#d4c445', BAD = '#d94f3a';

export function ageYears(date: string | undefined, now = new Date()): number {
  return date ? (now.getTime() - new Date(date + 'T00:00:00Z').getTime()) / (365.25 * 24 * 3600 * 1000) : 99;
}

export const lastEdit = (t: Trail) => t.history[t.history.length - 1];
export const sacChanges = (t: Trail) => t.history.filter((h) => h[3] === 1).length;

export function confidenceColour(t: Trail) {
  return t.contributors >= 4 ? GOOD : t.contributors >= 2 ? OK : BAD;
}

export function freshnessColour(t: Trail, now = new Date()) {
  const y = ageYears(lastEdit(t)?.[0], now);
  return y <= 2 ? GOOD : y <= 5 ? OK : BAD;
}

export function trailWarnings(t: Trail, now = new Date()): { good: boolean; text: string }[] {
  const out: { good: boolean; text: string }[] = [];
  const chg = sacChanges(t);
  if (chg > 0) out.push({ good: false, text: `SAC rating changed ${chg}× over time` });
  if (ageYears(lastEdit(t)?.[0], now) > 5) out.push({ good: false, text: 'Not edited in over 5 years' });
  if (t.contributors <= 1) out.push({ good: false, text: 'Only one contributor ever' });
  if (t.contributors >= 4 && chg === 0) out.push({ good: true, text: `Rating stable across ${t.contributors} contributors` });
  return out;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

const sacShort = (v: string) => (SAC[v] ? 'T' + v : '—');

export function trailPopupHtml(t: Trail, people?: number, now = new Date()): string {
  const info = SAC[t.sac];
  const last = lastEdit(t);
  const warn = trailWarnings(t, now)
    .map((w) => `<div class="${w.good ? 'good' : 'warn'}">${w.good ? '✓' : '⚠'} ${escapeHtml(w.text)}</div>`)
    .join('');
  const rows = [...t.history].reverse().map((e, i) => {
    const [what, cls] = e[3] === 2 ? [`set ${sacShort(e[2])}`, 'w-set'] : e[3] === 1 ? [`→ ${sacShort(e[2])}`, 'w-chg'] : ['other edit', 'w-oth'];
    return `<tr class="${i === 0 ? 'latest' : ''}"><td>${escapeHtml(e[0])}</td><td>${escapeHtml(e[1])}</td><td class="${cls}">${what}</td></tr>`;
  }).join('');
  return `<div class="pc">
    <div class="pc-name">${escapeHtml(t.name || 'Unnamed path')}</div>
    <div class="pc-sub">SAC ${sacShort(t.sac)}${t.surface ? ' · ' + escapeHtml(t.surface) : ''}</div>
    ${info ? `<div class="pc-diff" style="--c:${info.color}">${escapeHtml(info.label)}</div>` : ''}
    ${warn}
    ${people ? `<div class="good">♥ Walked by ${people} independent people recently</div>` : ''}
    ${last ? `<div class="pc-last"><span>Last edited by</span><b>${escapeHtml(last[1])}</b><small>${escapeHtml(last[0])} · ${t.history.length} edits</small></div>` : ''}
    <div class="pc-tbl-title"><span>All contributions</span><span>${t.history.length} edits · ${t.contributors} people</span></div>
    <div class="tbl"><table><thead><tr><th>Date</th><th>Contributor</th><th>Change</th></tr></thead><tbody>${rows}</tbody></table></div>
  </div>`;
}
