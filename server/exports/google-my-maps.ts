import type { Stop, TripDayStop } from '../trips/model.ts';

export interface ExportStop {
  association: Pick<TripDayStop, 'order' | 'plannedArrival' | 'plannedDeparture'>;
  stop: Pick<Stop, 'id' | 'name' | 'category' | 'location' | 'description' | 'durationMinutes' | 'notes'>;
}

export interface ExportDay {
  dayNumber: number;
  stops: readonly ExportStop[];
}

export interface GoogleMyMapsExportOptions {
  /** When omitted, all supplied days are exported. */
  selectedDayNumbers?: readonly number[];
}

const HEADERS = [
  'Name',
  'Description',
  'Latitude',
  'Longitude',
  'Day',
  'Stop order',
  'Category',
  'Visit duration (minutes)',
  'Planned arrival',
  'Planned departure',
] as const;

function safeText(value: string): string {
  // Prefix spreadsheet formula-leading text to reduce CSV formula-injection risk.
  return /^[\s]*[=+@-]/.test(value) ? `'${value}` : value;
}

function csvCell(value: string | number): string {
  const text = typeof value === 'number' ? String(value) : safeText(value);
  return `"${text.replace(/"/g, '""')}"`;
}

function assertValidStop(stop: ExportStop['stop']): void {
  if (typeof stop.name !== 'string' || !stop.name.trim()) throw new TypeError('Every exported stop must have a name.');
  const { latitude, longitude } = stop.location;
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90
    || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw new TypeError(`Stop "${stop.name}" has invalid coordinates.`);
  }
  if (!Number.isInteger(stop.durationMinutes) || stop.durationMinutes < 0) {
    throw new TypeError(`Stop "${stop.name}" has an invalid visit duration.`);
  }
}

/**
 * Serialize supplied, already-resolved itinerary stops for Google My Maps.
 * This function does not geocode, calculate routes, or imply that pins form a navigable route.
 */
export function exportGoogleMyMapsCsv(
  days: readonly ExportDay[],
  options: GoogleMyMapsExportOptions = {},
): string {
  const selected = options.selectedDayNumbers === undefined
    ? undefined
    : new Set(options.selectedDayNumbers);
  const rows: string[][] = [];

  const orderedDays = [...days].sort((a, b) => a.dayNumber - b.dayNumber);
  for (const day of orderedDays) {
    if (!Number.isInteger(day.dayNumber) || day.dayNumber < 1) {
      throw new TypeError('Every exported day must have a positive whole-number day number.');
    }
    if (selected && !selected.has(day.dayNumber)) continue;
    const orderedStops = [...day.stops].sort((a, b) =>
      a.association.order - b.association.order || a.stop.id.localeCompare(b.stop.id));
    for (const [index, item] of orderedStops.entries()) {
      assertValidStop(item.stop);
      const description = [item.stop.description, item.stop.notes].filter(Boolean).join('\n');
      rows.push([
        item.stop.name.trim(),
        description,
        String(item.stop.location.latitude),
        String(item.stop.location.longitude),
        String(day.dayNumber),
        String(index + 1),
        item.stop.category,
        String(item.stop.durationMinutes),
        item.association.plannedArrival ?? '',
        item.association.plannedDeparture ?? '',
      ]);
    }
  }

  return [HEADERS, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
