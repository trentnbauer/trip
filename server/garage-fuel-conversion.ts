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
