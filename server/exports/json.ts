import type { Stop, Trip, TripDay, TripDayRouteLeg, TripDayStop } from '../trips/model.ts';

export interface JsonExportDay {
  day: TripDay;
  stops: readonly { association: TripDayStop; stop: Stop }[];
  routeLegs: readonly TripDayRouteLeg[];
}
export interface JsonExportOptions {
  selectedDayNumbers?: readonly number[];
  now?: Date;
}

/** Export a portable, versioned JSON representation of one saved trip and its itinerary. */
export function exportTripJson(trip: Trip, days: readonly JsonExportDay[], options: JsonExportOptions = {}): string {
  const now = options.now ?? new Date();
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new TypeError('Export timestamp must be a valid date.');
  const selected = options.selectedDayNumbers === undefined ? undefined : new Set(options.selectedDayNumbers);
  const exportedDays = [...days]
    .filter(item => !selected || selected.has(item.day.dayNumber))
    .sort((a, b) => a.day.dayNumber - b.day.dayNumber)
    .map(({ day, stops, routeLegs }) => ({
      dayNumber: day.dayNumber,
      ...(day.date ? { date: day.date } : {}),
      ...(day.startTime ? { startTime: day.startTime } : {}),
      ...(day.arriveTime ? { arriveTime: day.arriveTime } : {}),
      ...(day.startLocation ? { startLocation: day.startLocation } : {}),
      ...(day.endLocation ? { endLocation: day.endLocation } : {}),
      notes: day.notes,
      stops: [...stops]
        .sort((a, b) => a.association.order - b.association.order || a.stop.id.localeCompare(b.stop.id))
        .map(({ association, stop }) => ({
          association: {
            order: association.order,
            ...(association.plannedArrival ? { plannedArrival: association.plannedArrival } : {}),
            ...(association.plannedDeparture ? { plannedDeparture: association.plannedDeparture } : {}),
            ...(association.visitedAt ? { visitedAt: association.visitedAt } : {}),
            locked: association.locked,
          },
          stop,
        })),
      routeLegs: [...routeLegs].sort((a, b) => a.order - b.order).map(leg => ({
        order: leg.order,
        ...(leg.fromStopId ? { fromStopId: leg.fromStopId } : {}),
        ...(leg.toStopId ? { toStopId: leg.toStopId } : {}),
        fromLocation: leg.fromLocation,
        toLocation: leg.toLocation,
        distanceMetres: leg.distanceMetres,
        durationSeconds: leg.durationSeconds,
        provider: leg.provider,
        calculatedAt: leg.calculatedAt,
        ...(leg.geometry ? { geometry: leg.geometry } : {}),
        ...(leg.tollMetres !== undefined ? { tollMetres: leg.tollMetres } : {}),
      })),
    }));
  return JSON.stringify({
    format: 'trip-itinerary',
    formatVersion: 1,
    exportedAt: now.toISOString(),
    trip: {
      name: trip.name,
      status: trip.status,
      ...(trip.startDate ? { startDate: trip.startDate } : {}),
      ...(trip.endDate ? { endDate: trip.endDate } : {}),
      startLocation: trip.startLocation,
      ...(trip.endLocation ? { endLocation: trip.endLocation } : {}),
      preferences: trip.preferences,
    },
    days: exportedDays,
  }, null, 2) + '\n';
}
