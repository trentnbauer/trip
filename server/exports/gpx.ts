import type { Stop, TripDayStop } from '../trips/model.ts';

export interface GpxExportStop {
  association: Pick<TripDayStop, 'order' | 'plannedArrival' | 'plannedDeparture'>;
  stop: Pick<Stop, 'id' | 'name' | 'category' | 'location' | 'description' | 'durationMinutes' | 'notes'>;
}

export interface GpxExportDay {
  dayNumber: number;
  stops: readonly GpxExportStop[];
}

export interface GpxExportOptions {
  name?: string;
  selectedDayNumbers?: readonly number[];
}

function xmlEscape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function validate(stop: GpxExportStop['stop']): void {
  const { latitude, longitude } = stop.location;
  if (typeof stop.name !== 'string' || !stop.name.trim()) throw new TypeError('Every exported stop must have a name.');
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90
    || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw new TypeError(`Stop "${stop.name}" has invalid coordinates.`);
  }
  if (!Number.isInteger(stop.durationMinutes) || stop.durationMinutes < 0) {
    throw new TypeError(`Stop "${stop.name}" has an invalid visit duration.`);
  }
}

/** Export ordered itinerary stops as GPX 1.1 route points, grouped into one route per day. */
export function exportGpx(days: readonly GpxExportDay[], options: GpxExportOptions = {}): string {
  const selected = options.selectedDayNumbers === undefined ? undefined : new Set(options.selectedDayNumbers);
  const routes: string[] = [];
  for (const day of [...days].sort((a, b) => a.dayNumber - b.dayNumber)) {
    if (!Number.isInteger(day.dayNumber) || day.dayNumber < 1) {
      throw new TypeError('Every exported day must have a positive whole-number day number.');
    }
    if (selected && !selected.has(day.dayNumber)) continue;
    const points = [...day.stops]
      .sort((a, b) => a.association.order - b.association.order || a.stop.id.localeCompare(b.stop.id))
      .map(({ association, stop }) => {
        validate(stop);
        const description = [
          stop.description,
          stop.notes,
          `Visit duration: ${stop.durationMinutes} minutes`,
          association.plannedArrival ? `Planned arrival: ${association.plannedArrival}` : undefined,
          association.plannedDeparture ? `Planned departure: ${association.plannedDeparture}` : undefined,
        ].filter(Boolean).join('\n');
        return `<rtept lat="${stop.location.latitude}" lon="${stop.location.longitude}"><name>${xmlEscape(stop.name.trim())}</name><desc>${xmlEscape(description)}</desc><type>${xmlEscape(stop.category)}</type></rtept>`;
      }).join('');
    routes.push(`<rte><name>Day ${day.dayNumber}</name>${points}</rte>`);
  }
  const name = xmlEscape(options.name?.trim() || 'Trip itinerary');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Trip" xmlns="http://www.topografix.com/GPX/1/1"><metadata><name>${name}</name></metadata>${routes.join('')}</gpx>\n`;
}
