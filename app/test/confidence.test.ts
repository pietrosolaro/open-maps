import { describe, expect, it } from 'vitest';
import { confidenceIn, routeConfidence } from '../src/trails/confidence.ts';
import { toHistory } from '../src/osm/history.ts';

const now = new Date('2026-06-01T00:00:00Z');
const v = (user: string, date: string, sac?: string) => ({ version: 1, timestamp: date + 'T00:00:00Z', user, tags: (sac ? { sac_scale: sac } : {}) as Record<string, string> });
const T2 = 'mountain_hiking', T3 = 'demanding_mountain_hiking';

describe('confidence in a rating', () => {
  it('is high when several people keep a recent rating', () => {
    expect(confidenceIn(toHistory([v('a', '2020-01-01', T3), v('b', '2023-01-01', T3), v('c', '2025-12-01', T3)]), now)).toMatchObject({ score: 9, level: 'High', people: 3, changes: 0 });
  });
  it('is never above Low for one person, however recent or often they edited', () => {
    expect(confidenceIn(toHistory([v('a', '2026-01-01', T3), v('a', '2026-05-01', T3)]), now)).toMatchObject({ score: 4, level: 'Low', people: 1 });
  });
  it('drops when mappers disagree, and counts only people since the change', () => {
    const c = confidenceIn(toHistory([v('a', '2020-01-01', T2), v('b', '2021-01-01', T2), v('c', '2025-12-01', T3)]), now)!;
    expect(c).toMatchObject({ people: 1, changes: 1, level: 'Low' });
  });
  it('drops with age', () => {
    expect(confidenceIn(toHistory([v('a', '2010-01-01', T2), v('b', '2011-01-01', T2)]), now)).toMatchObject({ score: 4, level: 'Low' });
  });
  it('gives no score without a rating, even if there used to be one', () => {
    expect(confidenceIn(toHistory([v('a', '2020-01-01')]), now)).toBeNull();
    expect(confidenceIn(toHistory([v('a', '2020-01-01', T2), v('b', '2021-01-01')]), now)).toBeNull();
  });
});

describe('confidence in a route', () => {
  const good = toHistory([v('a', '2024-01-01', T2), v('b', '2025-01-01', T2), v('c', '2025-12-01', T2)]); // 9
  const weak = toHistory([v('a', '2012-01-01', T3)]); // 1
  it('averages by distance and points at the weakest parts', () => {
    const r = routeConfidence([{ metres: 3000, rated: true, history: good }, { metres: 1000, rated: true, history: weak }], now);
    expect(r).toMatchObject({ score: 7, level: 'Fair', fewest: { part: 1, people: 1 }, oldest: { part: 1, edited: '2012-01-01' }, changed: [] });
  });
  it('counts unrated trail as zero', () => {
    expect(routeConfidence([{ metres: 1000, rated: true, history: good }, { metres: 1000, rated: false, history: null }], now).score).toBe(4.5);
  });
  it('gives no score when too much couldn’t be looked up', () => {
    expect(routeConfidence([{ metres: 1000, rated: true, history: good }, { metres: 1000, rated: true, history: null }], now)).toMatchObject({ score: null, known: 1000, trail: 2000 });
  });
});
