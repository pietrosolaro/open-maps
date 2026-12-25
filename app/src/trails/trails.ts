// What we know about a trail, and how far to trust it. Everything comes from OpenStreetMap.

export interface Trail {
  /** "w" + OSM way id. Also the id used by the heatmap. */
  id: string;
  osmId: number;
  name: string;
  /** SAC level '1'–'6', or '' when nobody has rated it. */
  sac: string;
  /** A forest or farm track with no difficulty rating. They link trails together. */
  track: boolean;
  surface: string;
  visibility: string;
  access: string;
  /** How many times the trail has been edited, counting its creation. null until looked up. */
  version: number | null;
  edited: string;
  editor: string;
  coords: [number, number][];
}

export interface Place {
  id: string; kind: 'peak' | 'hut' | 'shelter'; lon: number; lat: number; name: string;
  ele: number | null; phone: string; website: string;
}

export interface History {
  entries: { date: string; user: string; sac: string; change: 'rated' | 'rerated' | 'unrated' | 'other' }[];
  people: number;
  rerated: number;
  /** People who edited the trail since it got its rating, and left the rating alone. */
  agree: number;
}

export const SAC: Record<string, { colour: string; label: string; desc: string }> = {
  '1': { colour: '#1f9d55', label: 'Hiking', desc: 'Well-made path, no special gear' },
  '2': { colour: '#d99a00', label: 'Mountain hiking', desc: 'Steep in places, sure feet needed' },
  '3': { colour: '#ee6c1a', label: 'Demanding mountain hiking', desc: 'Exposed spots, hands may help' },
  '4': { colour: '#d3212c', label: 'Alpine hiking', desc: 'Route-finding, some scrambling' },
  '5': { colour: '#9026b8', label: 'Demanding alpine hiking', desc: 'Climbing sections, experience essential' },
  '6': { colour: '#1d2fb0', label: 'Difficult alpine hiking', desc: 'Expert terrain, often unmarked' },
};
export const UNRATED = { colour: '#3f4b45', label: 'Not rated', desc: 'Difficulty unknown, could be anything' };
export const TRACK = { colour: '#94714a', label: 'Forest or farm track', desc: 'Wide, but may be rough or have vehicles' };
export const GOOD = '#1f9d55', FAIR = '#d99a00', POOR = '#d3212c', UNKNOWN = '#a3ada7';

const LEVELS: Record<string, string> = {
  strolling: '1', hiking: '1', mountain_hiking: '2', demanding_mountain_hiking: '3',
  alpine_hiking: '4', demanding_alpine_hiking: '5', difficult_alpine_hiking: '6',
};
/** OSM sac_scale tag → level. A trail tagged with several gets the hardest. */
export const sacLevel = (tag: string | undefined): string =>
  (tag ?? '').split(';').map((v) => LEVELS[v.trim()] ?? '').sort().at(-1) ?? '';

export const sacInfo = (level: string) => SAC[level] ?? UNRATED;
export const sacName = (level: string) => (SAC[level] ? `T${level} ${SAC[level].label}` : UNRATED.label);

/** The same for a whole trail, since tracks aren't expected to have a rating. */
export const levelOf = (t: { sac: string; track: boolean }) => t.sac || (t.track ? 'track' : '0');
export const lookOf = (t: { sac: string; track: boolean }) => (t.track && !t.sac ? TRACK : sacInfo(t.sac));
export const gradeOf = (t: { sac: string; track: boolean }) => (t.track && !t.sac ? TRACK.label : sacName(t.sac));

export type ColourMode = 'sac' | 'confidence' | 'freshness' | 'popularity';

export function ageYears(date: string, now = new Date()): number {
  return date ? (now.getTime() - Date.parse(date + 'T00:00:00Z')) / (365.25 * 864e5) : 99;
}
export const confidenceColour = (edits: number | null) => (edits === null ? UNKNOWN : edits >= 4 ? GOOD : edits >= 2 ? FAIR : POOR);
export function freshnessColour(edited: string, now = new Date()) {
  if (!edited) return UNKNOWN;
  const y = ageYears(edited, now);
  return y <= 2 ? GOOD : y <= 5 ? FAIR : POOR;
}

/** Plain-language reasons to trust or doubt a trail. History adds detail once it's loaded. */
export function trailNotes(t: Trail, h: History | null, now = new Date()): { good: boolean; text: string }[] {
  const out: { good: boolean; text: string }[] = [];
  if (!t.sac && !t.track) out.push({ good: false, text: 'Nobody has rated its difficulty. Don’t assume it’s easy.' });
  if (/^(no|private)$/.test(t.access)) out.push({ good: false, text: 'Marked as closed or private.' });
  if (/^(bad|horrible|no)$/.test(t.visibility)) out.push({ good: false, text: 'The path is hard to see on the ground.' });
  if (h && h.rerated > 0) out.push({ good: false, text: `Mappers changed the difficulty ${h.rerated === 1 ? 'once' : h.rerated + ' times'}.` });
  const edited = t.edited || h?.entries.at(-1)?.date;
  if (edited && ageYears(edited, now) > 5) out.push({ good: false, text: 'Not checked by a mapper in over 5 years.' });
  if (h ? h.people <= 1 : t.version === 1) out.push({ good: false, text: 'Only one person has ever mapped it.' });
  if (h && h.agree >= 3 && h.rerated === 0 && t.sac) out.push({ good: true, text: `${h.agree} mappers have kept this difficulty rating.` });
  return out;
}
