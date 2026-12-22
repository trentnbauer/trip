export interface GarageFuelRecord {
  id?: string;
  type?: string;
  fuelMode?: boolean;
  date?: string;
  odo?: string | number;
  gallons?: string | number;
  cost?: string | number;
  title?: string;
  partial?: boolean;
  missed?: boolean;
}
export interface GarageFuelSummary {
  distanceUnit: 'km' | 'mi';
  volumeUnit: 'L' | 'gal';
  economy: null | { value: number; unit: 'L/100km' | 'mpg'; fillupRecordIds: string[] };
  usualGrade?: string;
  lastPriceByGrade: Array<{ grade: string; pricePerUnit: number; recordId?: string; date: string }>;
}
const numberValue = (value: unknown): number | undefined => {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) && number >= 0 ? number : undefined;
};
const validDate = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));

/** Summarises Garage Fuel records. Garage stores volume in gallons for both units: litres when units=km, gallons when units=mi. */
export function summariseGarageFuel(records: readonly GarageFuelRecord[], units: 'km' | 'mi'): GarageFuelSummary {
  const fuel = records.filter(r => r.type === 'Fuel' && r.fuelMode !== false && !r.missed
    && numberValue(r.gallons) !== undefined && numberValue(r.gallons)! > 0
    && validDate(r.date));
  const ordered = [...fuel].sort((a, b) => Date.parse(a.date!) - Date.parse(b.date!));
  const full = ordered.filter(r => !r.partial && numberValue(r.odo) !== undefined);
  let totalDistance = 0, totalVolume = 0;
  const fillupRecordIds: string[] = [];
  for (let i = 1; i < full.length; i++) {
    const previous = numberValue(full[i - 1].odo)!, current = numberValue(full[i].odo)!;
    const volume = numberValue(full[i].gallons)!;
    if (current <= previous) continue;
    totalDistance += current - previous;
    totalVolume += volume;
    if (full[i].id) fillupRecordIds.push(full[i].id!);
  }
  const volumeUnit = units === 'km' ? 'L' : 'gal';
  const economyValue = totalDistance > 0 && totalVolume > 0
    ? units === 'km' ? totalVolume / totalDistance * 100 : totalDistance / totalVolume
    : undefined;
  const prices = new Map<string, { grade: string; pricePerUnit: number; recordId?: string; date: string }>();
  for (const record of [...ordered].reverse()) {
    const volume = numberValue(record.gallons)!, cost = numberValue(record.cost);
    if (cost === undefined) continue;
    const grade = (record.title || 'Unknown').trim() || 'Unknown';
    if (!prices.has(grade)) prices.set(grade, {
      grade, pricePerUnit: Math.round(cost / volume * 10000) / 10000,
      ...(record.id ? { recordId: record.id } : {}), date: record.date!,
    });
  }
  const latest = ordered.at(-1);
  return {
    distanceUnit: units, volumeUnit,
    economy: economyValue === undefined ? null : {
      value: Math.round(economyValue * 100) / 100,
      unit: units === 'km' ? 'L/100km' : 'mpg', fillupRecordIds,
    },
    ...(latest?.title ? { usualGrade: latest.title } : {}),
    lastPriceByGrade: [...prices.values()].sort((a, b) => a.grade.localeCompare(b.grade)),
  };
}

/** A car's fuel figures: Garage's own economy where its API gives one in the same units, or worked out from the fill-ups. */
export function garageCarFuel(car: Record<string, unknown>, units: 'km' | 'mi'): GarageFuelSummary {
  const summary = summariseGarageFuel(Array.isArray(car.history) ? car.history as GarageFuelRecord[] : [], units);
  const own = (car.fuel as { economy?: { value?: unknown; unit?: unknown } | null } | null | undefined)?.economy;
  const unit = units === 'km' ? 'L/100km' : 'mpg';
  if (own?.unit !== unit || typeof own.value !== 'number' || !(own.value > 0) || !Number.isFinite(own.value)) return summary;
  return { ...summary, economy: { value: own.value, unit, fillupRecordIds: summary.economy?.fillupRecordIds ?? [] } };
}
