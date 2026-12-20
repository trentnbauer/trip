# Fuel estimates

The backend exposes a pure fuel-estimation function for calculating approximate fuel use and cost from a route distance and user-supplied vehicle and fuel inputs.

## Inputs

- `distanceMetres`: route distance in metres, normally summed from stored route legs.
- `consumptionLitresPer100Km`: the vehicle's average fuel consumption in litres per 100 km.
- `fuelPricePerLitre`: the assumed fuel price per litre, in the currency selected by the caller.

All inputs must be finite and non-negative. Consumption must be greater than zero.

## Calculation

```
distanceKm = distanceMetres / 1000
estimatedLitres = distanceKm * consumptionLitresPer100Km / 100
estimatedCost = round(estimatedLitres * fuelPricePerLitre, 2)
```

The calculation does not fetch vehicle data from Garage or current fuel prices. Callers must supply the values, and should present the result as an estimate rather than a quote. It does not account for traffic, terrain, load, driving style, idling, fuel reserve or changes in fuel price.

The function returns the unrounded distance and fuel volume, with cost rounded to two decimal places.
