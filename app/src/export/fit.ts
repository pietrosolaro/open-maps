// FIT course files, which Garmin, Wahoo and COROS devices follow natively.
import { Encoder, Profile } from '@garmin/fitsdk';
import type { CourseMesg, EventMesg, FileIdMesg, LapMesg, RecordMesg } from '@garmin/fitsdk';
import { type Coord, haversineM } from '../walks/types.ts';

const semi = (deg: number) => Math.round((deg * 2 ** 31) / 180);

export function toFitCourse(name: string, coords: Coord[], info: { up: number; down: number; minutes: number }, now = new Date()): Uint8Array {
  const dist = [0];
  for (let i = 1; i < coords.length; i++) dist.push(dist[i - 1] + haversineM(coords[i - 1], coords[i]));
  const total = dist[dist.length - 1], seconds = Math.max(60, info.minutes * 60);
  const start = new Date(Math.floor(now.getTime() / 1000) * 1000);
  // A course needs a time at every point; spread the estimated duration evenly over the distance.
  const at = (i: number) => new Date(start.getTime() + Math.round((dist[i] / (total || 1)) * seconds) * 1000);
  const end = at(coords.length - 1), first = coords[0], last = coords[coords.length - 1];

  const enc = new Encoder();
  enc.onMesg(Profile.MesgNum.FILE_ID, { type: 'course', manufacturer: 'development', product: 1, serialNumber: 1, timeCreated: start } as FileIdMesg);
  enc.onMesg(Profile.MesgNum.COURSE, { name: name.slice(0, 40), sport: 'hiking' } as CourseMesg);
  enc.onMesg(Profile.MesgNum.LAP, {
    timestamp: end, startTime: start, startPositionLat: semi(first[1]), startPositionLong: semi(first[0]),
    endPositionLat: semi(last[1]), endPositionLong: semi(last[0]), totalDistance: total,
    totalElapsedTime: seconds, totalTimerTime: seconds, totalAscent: info.up, totalDescent: info.down,
  } as LapMesg);
  enc.onMesg(Profile.MesgNum.EVENT, { timestamp: start, event: 'timer', eventType: 'start', eventGroup: 0 } as EventMesg);
  coords.forEach((c, i) => enc.onMesg(Profile.MesgNum.RECORD, {
    timestamp: at(i), positionLat: semi(c[1]), positionLong: semi(c[0]), distance: dist[i], ...(c[2] !== undefined ? { altitude: c[2] } : {}),
  } as RecordMesg));
  enc.onMesg(Profile.MesgNum.EVENT, { timestamp: end, event: 'timer', eventType: 'stopDisableAll', eventGroup: 0 } as EventMesg);
  return enc.close();
}
