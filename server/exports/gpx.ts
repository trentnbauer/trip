import type { Stop, TripDayRouteLeg, TripDayStop } from '../trips/model.ts';

export interface GpxExportStop {
  association: Pick<TripDayStop, 'order' | 'plannedArrival' | 'plannedDeparture'>;
  stop: Pick<Stop, 'id' | 'name' | 'category' | 'location' | 'description' | 'durationMinutes' | 'notes'>;
}

export interface GpxExportDay {
  dayNumber: number;
  stops: readonly GpxExportStop[];
  routeLegs?: readonly Pick<TripDayRouteLeg, 'order' | 'geometry'>[];
}

export interface GpxExportOptions {
  name?: string;
  selectedDayNumbers?: readonly number[];
}

function xmlEscape(value: string): string {
  // XML can't hold control characters, not even escaped.
  return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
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

/** Decode an encoded-polyline (precision 5) geometry as latitude/longitude pairs. */
export function decodePolyline(encoded: string): Array<{ latitude: number; longitude: number }> {
  if (encoded.length > 2_000_000) throw new RangeError('Route geometry is too large to export.');
  const points: Array<{ latitude: number; longitude: number }> = [];
  let index = 0;
  let latitude = 0;
  let longitude = 0;
  const readDelta = (): number => {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      if (index >= encoded.length) throw new TypeError('Route geometry is truncated.');
      byte = encoded.charCodeAt(index++) - 63;
      if (byte < 0 || byte > 63) throw new TypeError('Route geometry contains an invalid character.');
      result |= (byte & 0x1f) << shift;
      shift += 5;
      if (shift > 30) throw new TypeError('Route geometry contains an invalid coordinate delta.');
    } while (byte >= 0x20);
    return (result & 1) ? ~(result >> 1) : (result >> 1);
  };
  while (index < encoded.length) {
    latitude += readDelta();
    longitude += readDelta();
    const point = { latitude: latitude / 100_000, longitude: longitude / 100_000 };
    if (!Number.isFinite(point.latitude) || point.latitude < -90 || point.latitude > 90
      || !Number.isFinite(point.longitude) || point.longitude < -180 || point.longitude > 180) {
      throw new TypeError('Route geometry contains invalid coordinates.');
    }
    points.push(point);
  }
  return points;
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
    const trackSegments = [...(day.routeLegs ?? [])]
      .sort((a, b) => a.order - b.order)
      .flatMap(leg => leg.geometry ? [decodePolyline(leg.geometry)] : [])
      .filter(segment => segment.length > 0)
      .map(segment => '<trkseg>' + segment.map(point =>
        `<trkpt lat="${point.latitude}" lon="${point.longitude}"/>`).join('') + '</trkseg>')
      .join('');
    if (trackSegments) routes.push(`<trk><name>Day ${day.dayNumber} driving route</name>${trackSegments}</trk>`);
  }
  const name = xmlEscape(options.name?.trim() || 'Trip itinerary');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Trip" xmlns="http://www.topografix.com/GPX/1/1"><metadata><name>${name}</name></metadata>${routes.join('')}</gpx>\n`;
}
