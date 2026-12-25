// Longer trails for zoomed-out views. Loading every trail in a region would be slow and
// unreadable, so this asks for the rated and longest ones first, with simplified shapes.
import { type Bbox, type CellKey, cellBbox, cellsFor } from './cells.ts';
import { readCell, writeCells } from './cache.ts';
import { postpass } from './fetch.ts';
import { sacLevel } from '../trails/trails.ts';

/** Map tiles about 60 km wide. Bigger ones take the free server too long in the Alps. */
const WIDE_ZOOM = 9;
const LIMIT = 1500;

export interface WideTrail { id: string; sac: string; coords: [number, number][] }

export const wideCells = (box: Bbox): CellKey[] => cellsFor(box, WIDE_ZOOM);
export const wideBbox = (k: CellKey): Bbox => cellBbox(k, WIDE_ZOOM);

export async function fetchWide(cell: CellKey): Promise<WideTrail[]> {
  const known = await readCell<WideTrail[]>('wide:' + cell);
  if (known) return known;
  const got = await postpass(`SELECT osm_id, tags->>'sac_scale' AS sac, ST_Simplify(geom,0.0004) AS geom FROM postpass_line
    WHERE osm_type='W' AND geom && ST_MakeEnvelope(${wideBbox(cell).map((v) => v.toFixed(5)).join(',')},4326) AND tags->>'highway'='path' AND length_m > 400
    ORDER BY (tags ? 'sac_scale') DESC, length_m DESC LIMIT ${LIMIT}`);
  const trails = got.flatMap(({ geometry: g, properties: p }): WideTrail[] => {
    const coords = (g?.type === 'LineString' ? g.coordinates : g?.type === 'MultiLineString' ? g.coordinates.flat() : []) as [number, number][];
    return coords.length < 2 ? [] : [{ id: 'w' + p.osm_id, sac: sacLevel((p.sac as string | null) ?? undefined), coords }];
  });
  void writeCells(new Map([['wide:' + cell, trails]]));
  return trails;
}
