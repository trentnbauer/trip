# Garage fuel summary

`server/garage-fuel.ts` summarises Garage's read-only fuel history. Garage stores its volume field in litres when its distance units are kilometres, and in gallons when its distance units are miles. The helper calculates weighted economy only between consecutive full-tank fills with increasing odometer readings, and returns the exact fill-up record IDs used.

It also calculates the last paid price per grade from the most recent valid fill-up, including partial fills, and reports the most recently used grade. It does not write back to Garage or guess a currency. The caller must obtain Garage's distance-unit setting before using the summary.
