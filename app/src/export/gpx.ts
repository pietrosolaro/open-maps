import type { Coord } from '../walks/types.ts';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

/** GPX 1.1 with one track: the format every watch, phone app and website reads. */
export function toGpx(name: string, coords: Coord[]): string {
  const pts = coords.map((c) => `<trkpt lat="${c[1].toFixed(6)}" lon="${c[0].toFixed(6)}">${c[2] !== undefined ? `<ele>${c[2]}</ele>` : ''}</trkpt>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="OpenTrails" xmlns="http://www.topografix.com/GPX/1/1">
<metadata><name>${esc(name)}</name><copyright author="OpenStreetMap contributors"><license>https://www.openstreetmap.org/copyright</license></copyright></metadata>
<trk><name>${esc(name)}</name><type>hiking</type><trkseg>
${pts}
</trkseg></trk>
</gpx>
`;
}
