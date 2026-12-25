// Fast "is this point close to / inside any of these shapes" checks, using a simple grid.
type Pt = readonly number[];
const PER_DEG = 500; // grid squares of 0.002° (about 200 m)
const M = 111_320;
const key = (x: number, y: number) => `${x},${y}`;

export class NearLines {
  private grid = new Map<string, { a: Pt; b: Pt; name: string }[]>();

  add(line: readonly Pt[], name = '') {
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i], seg = { a, b, name };
      for (let x = Math.floor(Math.min(a[0], b[0]) * PER_DEG); x <= Math.max(a[0], b[0]) * PER_DEG; x++)
        for (let y = Math.floor(Math.min(a[1], b[1]) * PER_DEG); y <= Math.max(a[1], b[1]) * PER_DEG; y++) {
          const k = key(x, y), list = this.grid.get(k);
          if (list) list.push(seg); else this.grid.set(k, [seg]);
        }
    }
  }

  /** The name of a line within `metres` ('' if it has none), or null when nothing is that close. */
  find(p: Pt, metres: number): string | null {
    const gx = Math.floor(p[0] * PER_DEG), gy = Math.floor(p[1] * PER_DEG), kx = M * Math.cos((p[1] * Math.PI) / 180);
    let hit: string | null = null;
    for (let x = gx - 1; x <= gx + 1; x++) for (let y = gy - 1; y <= gy + 1; y++) for (const { a, b, name } of this.grid.get(key(x, y)) ?? []) {
      const ax = (a[0] - p[0]) * kx, ay = (a[1] - p[1]) * M, dx = (b[0] - a[0]) * kx, dy = (b[1] - a[1]) * M;
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
      if (Math.hypot(ax + t * dx, ay + t * dy) > metres) continue;
      if (name) return name;
      hit = '';
    }
    return hit;
  }
}

export class Areas {
  private grid = new Map<string, { rings: Pt[][]; name: string }[]>();

  /** One polygon: outer ring first, then holes. */
  add(rings: Pt[][], name = '') {
    const xs = rings[0].map((p) => p[0]), ys = rings[0].map((p) => p[1]), poly = { rings, name };
    const min = (v: number[]) => v.reduce((a, b) => Math.min(a, b)), max = (v: number[]) => v.reduce((a, b) => Math.max(a, b));
    for (let x = Math.floor(min(xs) * PER_DEG); x <= max(xs) * PER_DEG; x++)
      for (let y = Math.floor(min(ys) * PER_DEG); y <= max(ys) * PER_DEG; y++) {
        const k = key(x, y), list = this.grid.get(k);
        if (list) list.push(poly); else this.grid.set(k, [poly]);
      }
  }

  find(p: Pt): string | null {
    let hit: string | null = null;
    for (const { rings, name } of this.grid.get(key(Math.floor(p[0] * PER_DEG), Math.floor(p[1] * PER_DEG))) ?? []) {
      let inside = false; // even-odd rule, so holes work without special treatment
      for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const a = r[i], b = r[j];
        if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
      }
      if (!inside) continue;
      if (name) return name;
      hit = '';
    }
    return hit;
  }
}
