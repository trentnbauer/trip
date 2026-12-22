import type { GarageFuelSummary } from './garage-fuel.ts';

export type GarageFuelVolumeUnit = 'L' | 'us_gal' | 'imp_gal';
export interface MetricGarageFuelInputs {
  consumptionLitresPer100Km: number | null;
  fuelPricePerLitre: number | null;
  fuelGrade?: string;
  fillupRecordIds: string[];
}
const US_GALLON_LITRES = 3.785411784;
const IMPERIAL_GALLON_LITRES = 4.54609;

/** Converts Garage's stored economy and price units into Trip's metric fuel-estimate inputs. */
export function toMetricGarageFuelInputs(summary: GarageFuelSummary, volumeUnit: GarageFuelVolumeUnit | null): MetricGarageFuelInputs {
  if (summary.distanceUnit === 'km') {
    if (summary.volumeUnit !== 'L' || volumeUnit !== 'L') throw new RangeError('Kilometre-based Garage records must use litres.');
  } else if (summary.volumeUnit !== 'gal' || (volumeUnit !== 'us_gal' && volumeUnit !== 'imp_gal')) {
    throw new RangeError('Mile-based Garage records require an explicit US or Imperial gallon setting.');
  }
  const gallonLitres = volumeUnit === 'us_gal' ? US_GALLON_LITRES : volumeUnit === 'imp_gal' ? IMPERIAL_GALLON_LITRES : 1;
  const economy = summary.economy;
  const consumption = economy
    ? summary.distanceUnit === 'km' ? economy.value : (volumeUnit === 'us_gal' ? 235.214583 : 282.480936) / economy.value
    : null;
  const price = summary.usualGrade ? summary.lastPriceByGrade.find(item => item.grade === summary.usualGrade) : undefined;
  return {
    consumptionLitresPer100Km: consumption !== null && Number.isFinite(consumption) && consumption > 0
      ? Math.round(consumption * 100) / 100 : null,
    fuelPricePerLitre: price ? Math.round(price.pricePerUnit / gallonLitres * 10000) / 10000 : null,
    ...(summary.usualGrade ? { fuelGrade: summary.usualGrade } : {}),
    fillupRecordIds: economy?.fillupRecordIds ?? [],
  };
}

/**
 * The fuel tank from a Garage car's specs, in litres. Garage keeps it as typed text in Specs › Fluids ("55 L", "95 L + 45 L", "14.5 gal"),
 * where a bare number is in the garage's own unit. Null when it's missing or unclear, as a wrong tank would give a wrong range.
 */
export function garageTankLitres(car: Record<string, unknown>, volumeUnit: GarageFuelVolumeUnit): number | null {
  const fluids = (car.specs as { fluids?: unknown } | null | undefined)?.fluids;
  if (!Array.isArray(fluids)) return null;
  const text = fluids.find(row => typeof row?.system === 'string' && /^fuel tank$/i.test(row.system.trim()))?.capacity;
  if (typeof text !== 'string' || text.length > 200 || /kwh|\d\s*[-–]\s*\d/i.test(text)) return null;
  const gallons = /gal/i.test(text), litres = /\d\s*l\b|lit(?:re|er)/i.test(text);
  // Written both ways, such as "55 L (14.5 gal)": only the litres count.
  const amounts = text.match(gallons && litres ? /\d+(?:\.\d+)?(?=\s*l)/gi : /\d+(?:\.\d+)?/g) ?? [];
  const unit = litres ? 'L' : !gallons ? volumeUnit : /\b(?:imp|uk)/i.test(text) ? 'imp_gal' : /\bu\.?s/i.test(text) ? 'us_gal' : volumeUnit;
  // "gal" in a garage that records litres doesn't say which gallon.
  if (gallons && unit === 'L' && !litres) return null;
  const total = amounts.reduce((sum, amount) => sum + Number(amount), 0) * (unit === 'us_gal' ? US_GALLON_LITRES : unit === 'imp_gal' ? IMPERIAL_GALLON_LITRES : 1);
  return total > 0 && total <= 2000 ? Math.round(total * 10) / 10 : null;
}
