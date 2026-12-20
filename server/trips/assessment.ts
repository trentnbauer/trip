import type { RouteLeg, Stop, TripPreferences } from './model.ts';

export type DayPlanWarningCode = 'above_daily_target' | 'above_daily_maximum' | 'invalid_driving_duration' | 'invalid_stop_duration';

export interface DayPlanAssessment {
  feasible: boolean;
  drivingMinutes: number;
  stopMinutes: number;
  warnings: Array<{ code: DayPlanWarningCode; message: string }>;
}

/**
 * Assess one day's supplied route legs and stops against the trip's driving preferences.
 * The caller must supply the complete set of legs for the day; this function does not
 * calculate routes or infer missing legs.
 */
export function assessDayPlan(
  preferences: Pick<TripPreferences, 'dailyDrivingTargetMinutes' | 'dailyDrivingMaxMinutes'>,
  routeLegs: readonly Pick<RouteLeg, 'durationSeconds'>[],
  stops: readonly Pick<Stop, 'durationMinutes'>[],
): DayPlanAssessment {
  const warnings: DayPlanAssessment['warnings'] = [];
  const validDrivingSeconds = routeLegs.reduce((total, leg) => {
    if (!Number.isFinite(leg.durationSeconds) || leg.durationSeconds < 0) {
      warnings.push({ code: 'invalid_driving_duration', message: 'A route leg has an invalid driving duration.' });
      return total;
    }
    return total + leg.durationSeconds;
  }, 0);
  const validStopMinutes = stops.reduce((total, stop) => {
    if (!Number.isInteger(stop.durationMinutes) || stop.durationMinutes < 0) {
      warnings.push({ code: 'invalid_stop_duration', message: 'A stop has an invalid visit duration.' });
      return total;
    }
    return total + stop.durationMinutes;
  }, 0);
  const drivingMinutes = Math.ceil(validDrivingSeconds / 60);

  if (drivingMinutes > preferences.dailyDrivingTargetMinutes) {
    warnings.push({
      code: 'above_daily_target',
      message: `Driving time is ${drivingMinutes} minutes, above the ${preferences.dailyDrivingTargetMinutes}-minute daily target.`,
    });
  }
  if (drivingMinutes > preferences.dailyDrivingMaxMinutes) {
    warnings.push({
      code: 'above_daily_maximum',
      message: `Driving time is ${drivingMinutes} minutes, above the ${preferences.dailyDrivingMaxMinutes}-minute daily maximum.`,
    });
  }

  const invalidInput = warnings.some(({ code }) => code === 'invalid_driving_duration' || code === 'invalid_stop_duration');
  return {
    feasible: !invalidInput && drivingMinutes <= preferences.dailyDrivingMaxMinutes,
    drivingMinutes,
    stopMinutes: validStopMinutes,
    warnings,
  };
}
