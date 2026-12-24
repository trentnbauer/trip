import type { Stop, TripDayStop } from '../trips/model.ts';

export interface KmlExportStop {
  association: Pick<TripDayStop, 'order' | 'plannedArrival' | 'plannedDeparture'>;
  stop: Pick<Stop, 'id' | 'name' | 'category' | 'location' | 'description' | 'durationMinutes' | 'notes'>;
}

export interface KmlExportDay {
  dayNumber: number;
  stops: readonly KmlExportStop[];
}

export interface KmlExportOptions {
  /** When omitted, all supplied days are exported. */
  selectedDayNumbers?: readonly number[];
}

function xmlEscape(value: string): string {
  // XML can't hold control characters, not even escaped.
  return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function validate(stop: KmlExportStop['stop']): void {
  const { latitude, longitude } = stop.location;
  if (!stop.name.trim()) throw new TypeError('Every exported stop must have a name.');
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90
    || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw new TypeError(`Stop "${stop.name}" has invalid coordinates.`);
  }
  if (!Number.isInteger(stop.durationMinutes) || stop.durationMinutes < 0) {
    throw new TypeError(`Stop "${stop.name}" has an invalid visit duration.`);
  }
}

/** Create a KML document containing ordered stop pins grouped into itinerary days. */
export function exportKml(days: readonly KmlExportDay[], options: KmlExportOptions = {}): string {
  const selected = options.selectedDayNumbers === undefined ? undefined : new Set(options.selectedDayNumbers);
  const folders: string[] = [];
  for (const day of [...days].sort((a, b) => a.dayNumber - b.dayNumber)) {
    if (!Number.isInteger(day.dayNumber) || day.dayNumber < 1) {
      throw new TypeError('Every exported day must have a positive whole-number day number.');
    }
    if (selected && !selected.has(day.dayNumber)) continue;
    const placemarks = [...day.stops]
      .sort((a, b) => a.association.order - b.association.order || a.stop.id.localeCompare(b.stop.id))
      .map((item, index) => {
        validate(item.stop);
        const description = [item.stop.description, item.stop.notes].filter(Boolean).join('\n');
        const data = [
          ['stopOrder', String(index + 1)],
          ['category', item.stop.category],
          ['visitDurationMinutes', String(item.stop.durationMinutes)],
          ['plannedArrival', item.association.plannedArrival ?? ''],
          ['plannedDeparture', item.association.plannedDeparture ?? ''],
        ].map(([name, value]) => `<Data name="${name}"><value>${xmlEscape(value)}</value></Data>`).join('');
        return `<Placemark><name>${xmlEscape(item.stop.name.trim())}</name><description>${xmlEscape(description)}</description><ExtendedData>${data}</ExtendedData><Point><coordinates>${item.stop.location.longitude},${item.stop.location.latitude},0</coordinates></Point></Placemark>`;
      }).join('');
    folders.push(`<Folder><name>Day ${day.dayNumber}</name>${placemarks}</Folder>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Trip itinerary</name>${folders.join('')}</Document></kml>\n`;
}
