// Writing back to OpenStreetMap, under the user's own OSM account.
//
// OSM forbids automatic edits, so every change here comes from someone answering questions about
// a trail they walked and then approving the exact changes. Nothing is derived from GPS tracks.
const API = 'https://api.openstreetmap.org/api/0.6';
const SITE = 'https://www.openstreetmap.org';
/** Public identifier of our OSM app (not a secret). Empty means editing isn't switched on. */
const CLIENT_ID = (import.meta.env?.VITE_OSM_CLIENT_ID as string | undefined) ?? '';
const TOKEN = 'opentrails.osm.token';
const PENDING = 'opentrails.osm.login';

export const editingOn = () => CLIENT_ID !== '';
export const signedIn = () => localStorage.getItem(TOKEN) !== null;
/** For our own server, which asks OSM whose login it is and doesn't keep it. */
export const osmAuth = () => `Bearer ${localStorage.getItem(TOKEN)}`;
export const signOut = () => localStorage.removeItem(TOKEN);

const base64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const redirectUri = () => location.origin + location.pathname;

/** Sends the user to OSM to log in (OAuth 2 with PKCE, so no server or secret is needed). */
export async function signIn() {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
  const state = base64url(crypto.getRandomValues(new Uint8Array(16)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  sessionStorage.setItem(PENDING, JSON.stringify({ verifier, state, hash: location.hash }));
  location.href = `${SITE}/oauth2/authorize?` + new URLSearchParams({
    client_id: CLIENT_ID, redirect_uri: redirectUri(), response_type: 'code', scope: 'write_api read_prefs', state,
    code_challenge: challenge, code_challenge_method: 'S256',
  });
}

/** Call on page load: completes a login if we've just come back from OSM. */
export async function finishSignIn(): Promise<'none' | 'ok' | 'failed'> {
  const q = new URLSearchParams(location.search);
  const saved = sessionStorage.getItem(PENDING);
  if (!saved || !q.has('state') || !(q.has('code') || q.has('error'))) return 'none';
  const { verifier, state, hash } = JSON.parse(saved) as { verifier: string; state: string; hash: string };
  sessionStorage.removeItem(PENDING);
  history.replaceState(null, '', location.pathname + hash);
  const code = q.get('code');
  if (!code || q.get('state') !== state) return 'failed';
  try {
    const res = await fetch(`${SITE}/oauth2/token`, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri(), client_id: CLIENT_ID, code_verifier: verifier }),
    });
    if (!res.ok) return 'failed';
    localStorage.setItem(TOKEN, ((await res.json()) as { access_token: string }).access_token);
    return 'ok';
  } catch { return 'failed'; }
}

export type Tags = Record<string, string>;
export interface OsmWay { id: number; version: number; nodes: number[]; tags: Tags }
export interface Change { key: string; from: string; to: string }

export async function currentWay(id: number): Promise<OsmWay> {
  const res = await fetch(`${API}/way/${id}.json`, { cache: 'no-store' });
  if (!res.ok) throw new Error(res.status === 410 ? 'This trail has been deleted from OpenStreetMap.' : 'OpenStreetMap didn’t answer. Try again.');
  const w = ((await res.json()) as { elements: OsmWay[] }).elements[0];
  return { id: w.id, version: w.version, nodes: w.nodes, tags: w.tags ?? {} };
}

/** What the answers change. Always records the date, which tells others the trail was checked. */
export function changesFor(way: OsmWay, answers: Tags, today: string): Change[] {
  return Object.entries({ ...answers, check_date: today })
    .map(([key, to]) => ({ key, from: way.tags[key] ?? '', to }))
    .filter((c) => c.from !== c.to);
}

const attr = (s: string) => s.replace(/[&<>"\n\t]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\n': '&#10;', '\t': '&#9;' })[c]!);
const tagXml = (tags: Tags) => Object.entries(tags).map(([k, v]) => `<tag k="${attr(k)}" v="${attr(v)}"/>`).join('');

export function wayXml(way: OsmWay, tags: Tags, changeset: string): string {
  return `<osm><way id="${way.id}" version="${way.version}" changeset="${changeset}">${way.nodes.map((n) => `<nd ref="${n}"/>`).join('')}${tagXml(tags)}</way></osm>`;
}

async function put(path: string, body?: string): Promise<string> {
  const res = await fetch(API + path, { method: 'PUT', headers: { authorization: `Bearer ${localStorage.getItem(TOKEN)}`, 'content-type': 'text/xml' }, body });
  if (res.status === 401) { signOut(); throw new Error('Your OpenStreetMap login has expired. Please sign in again.'); }
  if (res.status === 409) throw new Error('Someone else has just edited this trail. Go back and check your answers against the new version.');
  if (!res.ok) throw new Error(`OpenStreetMap refused the change (${res.status}).`);
  return (await res.text()).trim();
}

/** Sends the approved changes. OSM rejects them if the trail was edited since `way` was read. */
export async function sendChanges(way: OsmWay, changes: Change[]): Promise<void> {
  if (!changes.length) return;
  const cs = await put('/changeset/create', `<osm><changeset>${tagXml({ created_by: 'OpenTrails', source: 'survey', comment: 'Trail details checked on foot' })}</changeset></osm>`);
  try {
    await put(`/way/${way.id}`, wayXml(way, { ...way.tags, ...Object.fromEntries(changes.map((c) => [c.key, c.to])) }, cs));
  } finally {
    await put(`/changeset/${cs}/close`).catch(() => {}); // OSM closes it by itself after an hour
  }
}
