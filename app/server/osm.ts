// Who is sharing? The browser sends the user's OpenStreetMap login; we ask OSM whose it is.
// The login is used for this one question and never stored.
export interface OsmAccount { id: number; /** Days since the Unix epoch */ createdDay: number }

export async function osmAccount(authorization: string | undefined, fetcher: typeof fetch = fetch): Promise<OsmAccount | null> {
  if (!authorization?.startsWith('Bearer ')) return null;
  const res = await fetcher('https://api.openstreetmap.org/api/0.6/user/details.json', { headers: { authorization, 'user-agent': 'OpenTrails' } });
  if (res.status === 401 || res.status === 403) return null;
  if (!res.ok) throw new Error(`OpenStreetMap answered ${res.status}`);
  const { user } = (await res.json()) as { user: { id: number; account_created: string } };
  const created = Date.parse(user?.account_created);
  if (!Number.isInteger(user?.id) || Number.isNaN(created)) throw new Error('Unexpected answer from OpenStreetMap');
  return { id: user.id, createdDay: Math.floor(created / 86_400_000) };
}
