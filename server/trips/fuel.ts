/** Fuel estimates are calculations from user-supplied vehicle and fuel data, not provider facts. */
export interface FuelEstimateInput {
  distanceMetres: number;
  consumptionLitresPer100Km: number;
  fuelPricePerLitre: number;
}

export interface FuelEstimate {
  distanceKm: number;
  estimatedLitres: number;
  estimatedCost: number;
}

/** Calculate approximate fuel use and cost for a route distance. */
export function estimateFuel(input: FuelEstimateInput): FuelEstimate {
  const { distanceMetres, consumptionLitresPer100Km, fuelPricePerLitre } = input;
  if (!Number.isFinite(distanceMetres) || distanceMetres < 0) {
    throw new RangeError('Distance must be a finite non-negative number of metres.');
  }
  if (!Number.isFinite(consumptionLitresPer100Km) || consumptionLitresPer100Km <= 0) {
    throw new RangeError('Fuel consumption must be a finite positive number of litres per 100 km.');
  }
  if (!Number.isFinite(fuelPricePerLitre) || fuelPricePerLitre < 0) {
    throw new RangeError('Fuel price must be a finite non-negative amount per litre.');
  }

  const distanceKm = distanceMetres / 1000;
  const estimatedLitres = distanceKm * consumptionLitresPer100Km / 100;
  const estimatedCost = Math.round(estimatedLitres * fuelPricePerLitre * 100) / 100;
  return { distanceKm, estimatedLitres, estimatedCost };
}
