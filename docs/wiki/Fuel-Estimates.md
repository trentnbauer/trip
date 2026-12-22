# Fuel estimates

**Get ready › Fuel** works out how much fuel or electricity a trip needs and what it costs, before the trip starts. It needs routes between your stops.

1. Pick a vehicle from [Settings](Settings), or the trip's [Garage](Garage) car, which fills in its economy and the last price paid.
2. Check the economy and enter the price per litre, per US gallon when the economy is in US MPG, or per kWh for an electric vehicle.
3. Press **Estimate fuel**.

What you enter is remembered for that trip, in this browser. Switching the unit between litres and US gallons converts the price.

- **Town and highway economy:** if a vehicle has both, each leg is weighed by its average speed. Under 60 km/h counts as town.
- **Economy units:** litres per 100 km, miles per gallon (US or UK), or a kWh unit for electric vehicles.
- **It is an estimate.** It uses the planned route's distance and leaves out traffic, hills, load, driving style and idling. Trip doesn't look up fuel prices.

What you really spent goes in the [Journal](Trip-Journal) as fuel costs.

## The sum

```
litres = distance in km × litres per 100 km ÷ 100
cost   = litres × price per litre, rounded to 2 decimals
```

Apps can use `POST /api/trips/{id}/fuel-estimate`; see [API](API).
