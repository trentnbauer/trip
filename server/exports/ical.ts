import type { Stop, TripDayStop } from '../trips/model.ts';

export interface IcalExportStop {
  association: Pick<TripDayStop, 'order' | 'plannedArrival' | 'plannedDeparture'>;
  stop: Pick<Stop, 'id' | 'name' | 'category' | 'location' | 'description' | 'durationMinutes' | 'notes'>;
}
export interface IcalExportDay {
  dayNumber: number;
  date?: string;
  stops: readonly IcalExportStop[];
}
export interface IcalExportOptions {
  name?: string;
  selectedDayNumbers?: readonly number[];
  now?: Date;
}

function escapeText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n')
    .replace(/,/g, '\\,').replace(/;/g, '\\;');
}

function foldLine(value: string): string {
  const chunks: string[] = [];
  let current = '';
  let bytes = 0;
  for (const character of value) {
    const length = Buffer.byteLength(character, 'utf8');
    if (bytes + length > 75) {
      chunks.push(current);
      current = ' ' + character;
      bytes = 1 + length;
    } else {
      current += character;
      bytes += length;
    }
  }
  chunks.push(current);
  return chunks.join('\r\n');
}

function validDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !Number.isNaN(Date.parse(value + 'T00:00:00.000Z'))
    && new Date(value + 'T00:00:00.000Z').toISOString().slice(0, 10) === value;
}

function parseTime(value: string): number {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new TypeError('Planned times must use valid 24-hour HH:mm format.');
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

function formatDate(value: string): string { return value.replace(/-/g, ''); }
function formatDateTime(date: string, minutes: number): string {
  if (!Number.isInteger(minutes) || minutes < 0 || minutes >= 1440) throw new RangeError('Calendar event times must remain within the same trip day.');
  return formatDate(date) + 'T' + String(Math.floor(minutes / 60)).padStart(2, '0') + String(minutes % 60).padStart(2, '0') + '00';
}
function nextDate(value: string): string {
  const date = new Date(value + 'T00:00:00.000Z');
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}
function stamp(value: Date): string {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw new TypeError('Calendar export timestamp must be a valid date.');
  return value.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/** Export trip stops as RFC 5545 calendar events using floating local times. */
export function exportIcal(days: readonly IcalExportDay[], options: IcalExportOptions = {}): string {
  const selected = options.selectedDayNumbers === undefined ? undefined : new Set(options.selectedDayNumbers);
  const timestamp = stamp(options.now ?? new Date());
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Trip//Road Trip Planner//EN',
    'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:' + escapeText(options.name?.trim() || 'Trip itinerary'),
  ];
  for (const day of [...days].sort((a, b) => a.dayNumber - b.dayNumber)) {
    if (!Number.isInteger(day.dayNumber) || day.dayNumber < 1) throw new TypeError('Every exported day must have a positive whole-number day number.');
    if (selected && !selected.has(day.dayNumber)) continue;
    if (day.stops.length === 0) continue;
    if (!day.date || !validDate(day.date)) throw new TypeError('Every selected trip day must have a valid calendar date.');
    for (const { association, stop } of [...day.stops].sort((a, b) => a.association.order - b.association.order || a.stop.id.localeCompare(b.stop.id))) {
      if (!stop.name.trim() || !Number.isFinite(stop.location.latitude) || stop.location.latitude < -90 || stop.location.latitude > 90
        || !Number.isFinite(stop.location.longitude) || stop.location.longitude < -180 || stop.location.longitude > 180
        || !Number.isInteger(stop.durationMinutes) || stop.durationMinutes < 0 || stop.durationMinutes > 1440) {
        throw new TypeError('Every calendar stop must have a name, valid coordinates and a valid visit duration.');
      }
      const arrival = association.plannedArrival;
      const departure = association.plannedDeparture;
      let start: string;
      let end: string;
      if (arrival || departure) {
        const arrivalMinutes = arrival ? parseTime(arrival) : undefined;
        const departureMinutes = departure ? parseTime(departure) : undefined;
        const startMinutes = arrivalMinutes ?? (departureMinutes! - stop.durationMinutes);
        const endMinutes = departureMinutes ?? (startMinutes + stop.durationMinutes);
        if (startMinutes < 0 || endMinutes >= 1440 || endMinutes < startMinutes) {
          throw new RangeError('A scheduled calendar event must fit within its trip day.');
        }
        start = 'DTSTART:' + formatDateTime(day.date, startMinutes);
        end = 'DTEND:' + formatDateTime(day.date, endMinutes);
      } else {
        start = 'DTSTART;VALUE=DATE:' + formatDate(day.date);
        end = 'DTEND;VALUE=DATE:' + formatDate(nextDate(day.date));
      }
      const description = [
        stop.category,
        stop.description,
        stop.notes,
        'Visit duration: ' + stop.durationMinutes + ' minutes',
      ].filter(Boolean).join('\n');
      const uid = Buffer.from(stop.id + ':' + day.dayNumber).toString('base64url') + '@trip.local';
      lines.push(
        'BEGIN:VEVENT',
        'UID:' + uid,
        'DTSTAMP:' + timestamp,
        start,
        end,
        'SUMMARY:' + escapeText(stop.name),
        'DESCRIPTION:' + escapeText(description),
        'LOCATION:' + escapeText(stop.location.label),
        'GEO:' + stop.location.latitude + ';' + stop.location.longitude,
        'END:VEVENT',
      );
    }
  }
  lines.push('END:VCALENDAR');
  return lines.map(foldLine).join('\r\n') + '\r\n';
}
