import { DOMParser } from '@xmldom/xmldom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type OsmWay, changesFor, sendChanges, signedIn, wayXml } from '../src/osm/edit.ts';

const way: OsmWay = { id: 7, version: 4, nodes: [1, 2, 3], tags: { highway: 'path', name: 'A & "B"', sac_scale: 'hiking' } };

beforeEach(() => {
  const m = new Map([['opentrails.osm.token', 'tok']]);
  vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => m.set(k, v), removeItem: (k: string) => m.delete(k) });
});
afterEach(() => vi.unstubAllGlobals());

describe('OpenStreetMap edits', () => {
  it('lists only real changes, plus the check date', () => {
    expect(changesFor(way, { sac_scale: 'hiking', surface: 'rock' }, '2026-07-01')).toEqual([
      { key: 'surface', from: '', to: 'rock' }, { key: 'check_date', from: '', to: '2026-07-01' },
    ]);
  });
  it('keeps every node and untouched tag', () => {
    const doc = new DOMParser().parseFromString(wayXml(way, way.tags, '99'), 'text/xml');
    expect([...doc.getElementsByTagName('nd')].map((n) => n.getAttribute('ref'))).toEqual(['1', '2', '3']);
    expect([...doc.getElementsByTagName('tag')].map((t) => t.getAttribute('v'))).toEqual(['path', 'A & "B"', 'hiking']);
  });
  it('opens a changeset, updates the way at the version that was reviewed, and closes it', async () => {
    const calls: [string, string][] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, i: RequestInit) => { calls.push([u.split('/0.6')[1], String(i.body ?? '')]); return new Response(u.endsWith('create') ? '99' : ''); }));
    await sendChanges(way, changesFor(way, { sac_scale: 'mountain_hiking' }, '2026-07-01'));
    expect(calls.map((c) => c[0])).toEqual(['/changeset/create', '/way/7', '/changeset/99/close']);
    expect(calls[1][1]).toContain('version="4" changeset="99"');
    expect(calls[1][1]).toContain('k="sac_scale" v="mountain_hiking"');
  });
  it('stops on a conflicting edit, still closing the changeset', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string) => { urls.push(u); return u.includes('/way/') ? new Response('', { status: 409 }) : new Response('99'); }));
    await expect(sendChanges(way, [{ key: 'surface', from: '', to: 'rock' }])).rejects.toThrow(/just edited/);
    expect(urls.at(-1)).toMatch(/close$/);
  });
  it('signs out when the login has expired', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 401 })));
    await expect(sendChanges(way, [{ key: 'surface', from: '', to: 'rock' }])).rejects.toThrow(/sign in again/);
    expect(signedIn()).toBe(false);
  });
});
