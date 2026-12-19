import { Encoder, Profile } from '@garmin/fitsdk';
import type { FileIdMesg, RecordMesg, SessionMesg } from '@garmin/fitsdk';
import { gzipSync, strToU8, zipSync } from 'fflate';

const DEG_TO_SEMI = 2 ** 31 / 180;

/** Short walk up towards Vega de Urriellu. */
export const POINTS: [number, number, number][] = [
  [-4.8400, 43.2200, 1100],
  [-4.8350, 43.2150, 1250],
  [-4.8300, 43.2100, 1400],
  [-4.8250, 43.2050, 1600],
];

export function gpx(name = 'Bulnes to Urriellu', type = 'hiking'): string {
  const pts = POINTS.map(([lon, lat, ele], i) =>
    `<trkpt lat="${lat}" lon="${lon}"><ele>${ele}</ele><time>2026-07-01T08:0${i}:00Z</time></trkpt>`).join('');
  return `
<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1">
  <trk><name>${name}</name><type>${type}</type><trkseg>${pts}</trkseg></trk>
</gpx>`;
}

export function fit(sport = 'hiking'): Uint8Array {
  const enc = new Encoder();
  const start = new Date('2026-07-02T07:30:00Z');
  enc.onMesg(Profile.MesgNum.FILE_ID, { manufacturer: 'development', product: 1, timeCreated: start, type: 'activity' } as FileIdMesg);
  POINTS.forEach(([lon, lat, ele], i) => {
    enc.onMesg(Profile.MesgNum.RECORD, {
      timestamp: new Date(start.getTime() + i * 60_000),
      positionLat: Math.round(lat * DEG_TO_SEMI),
      positionLong: Math.round(lon * DEG_TO_SEMI),
      enhancedAltitude: ele,
    } as RecordMesg);
  });
  enc.onMesg(Profile.MesgNum.SESSION, { timestamp: new Date(start.getTime() + 300_000), startTime: start, sport, totalElapsedTime: 300 } as SessionMesg);
  return enc.close();
}

/** A Strava "Download your account" archive with a mix of activities. */
export function stravaArchive(): Uint8Array {
  const csv = [
    'Activity ID,Activity Date,Activity Name,Activity Type,Activity Description,Elapsed Time,Distance,Filename',
    '101,"Jul 1, 2026, 8:00:00 AM",Urriellu morning,Hike,"Windy, clear\nGreat views",3600,4.2,activities/101.gpx',
    '102,"Jul 2, 2026, 7:30:00 AM",Fuente Dé loop,Walk,,300,1.1,activities/102.fit.gz',
    '103,"Jul 3, 2026, 7:00:00 AM",Morning run,Run,,1800,5,activities/103.gpx',
    '104,"Jul 4, 2026, 9:00:00 AM",Treadmill walk,Walk,,1200,2,',
    '105,"Jul 5, 2026, 9:00:00 AM",Lost file,Hike,,1200,2,activities/105.gpx',
  ].join('\n');
  return zipSync({
    'activities.csv': strToU8(csv),
    'activities/101.gpx': strToU8(gpx('ignored name')),
    'activities/102.fit.gz': gzipSync(fit('walking')),
    'activities/103.gpx': strToU8(gpx('run', 'running')),
    'media/photo.jpg': new Uint8Array(1000),
  });
}
