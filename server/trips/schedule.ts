import type { Stop, TripDayStop, TripPreferences } from './model.ts';

export interface ScheduleStopInput {
  association: Pick<TripDayStop, 'order'>;
  stop: Pick<Stop, 'id' | 'name' | 'category' | 'durationMinutes'>;
}

export interface ScheduleDrivingLeg {
  /** The stop reached by this leg; include the leg from the day's start location to the first stop. */
  toStopId: string;
  durationSeconds: number;
}

export interface DaySchedulePreferences extends Pick<
  TripPreferences,
  'dailyDrivingTargetMinutes' | 'dailyDrivingMaxMinutes' | 'lunchWindow' | 'dinnerWindow'
> {}

export type ScheduleWarning =
  | { code: 'daily_driving_target_exceeded'; actualMinutes: number; limitMinutes: number }
  | { code: 'daily_driving_maximum_exceeded'; actualMinutes: number; limitMinutes: number }
  | { code: 'meal_window_missed'; stopId: string; arrivalTime: string; windowStart: string; windowEnd: string }
  | { code: 'meal_stop_missing'; meal: 'lunch' | 'dinner'; windowStart: string; windowEnd: string };

export interface ScheduledStop {
  stopId: string;
  name: string;
  order: number;
  drivingMinutesFromPrevious: number;
  arrivalTime: string;
  departureTime: string;
  visitDurationMinutes: number;
}

export interface DaySchedule {
  startTime: string;
  finishTime: string;
  totalDrivingMinutes: number;
  totalStopMinutes: number;
  stops: ScheduledStop[];
  warnings: ScheduleWarning[];
}

function parseTime(value: string): number {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new TypeError('Schedule times must use valid 24-hour HH:mm format.');
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

function formatTime(minutes: number): string {
  if (minutes < 0 || minutes >= 1440) throw new RangeError('The calculated day schedule extends beyond midnight.');
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function validateWindow(window: { start: string; end: string }): { start: number; end: number } {
  const start = parseTime(window.start);
  const end = parseTime(window.end);
  if (start >= end) throw new TypeError('Meal windows must start before they end.');
  return { start, end };
}

/**
 * Calculate stop arrival/departure times from routing-provider durations.
 * It does not calculate routes, account for opening hours, or insert meal stops.
 */
export function buildDaySchedule(
  startTime: string,
  stops: readonly ScheduleStopInput[],
  drivingLegs: readonly ScheduleDrivingLeg[],
  preferences: DaySchedulePreferences,
  finalDrivingSeconds = 0,
): DaySchedule {
  let currentMinutes = parseTime(startTime);
  const dayStartMinutes = currentMinutes;
  if (!Number.isInteger(preferences.dailyDrivingTargetMinutes) || preferences.dailyDrivingTargetMinutes < 0
    || !Number.isInteger(preferences.dailyDrivingMaxMinutes) || preferences.dailyDrivingMaxMinutes < preferences.dailyDrivingTargetMinutes) {
    throw new TypeError('Daily driving preferences must be whole minutes with target no greater than maximum.');
  }
  const lunch = validateWindow(preferences.lunchWindow);
  const dinner = validateWindow(preferences.dinnerWindow);

  const orderedStops = [...stops].sort((a, b) => a.association.order - b.association.order);
  const stopIds = orderedStops.map(item => item.stop.id);
  if (new Set(stopIds).size !== stopIds.length) throw new TypeError('A day schedule cannot contain duplicate stop IDs.');
  if (orderedStops.some(item => !Number.isInteger(item.association.order) || item.association.order < 1)) {
    throw new TypeError('Stop order must use positive whole numbers.');
  }
  if (new Set(orderedStops.map(item => item.association.order)).size !== orderedStops.length) {
    throw new TypeError('A day schedule cannot contain duplicate stop order values.');
  }
  if (drivingLegs.length !== orderedStops.length) {
    throw new RangeError('Supply exactly one driving leg for each scheduled stop.');
  }
  const legsByStop = new Map<string, number>();
  for (const leg of drivingLegs) {
    if (!stopIds.includes(leg.toStopId) || legsByStop.has(leg.toStopId)) {
      throw new RangeError('Driving legs must reference each scheduled stop exactly once.');
    }
    if (!Number.isFinite(leg.durationSeconds) || leg.durationSeconds < 0) {
      throw new TypeError('Driving leg durations must be finite non-negative seconds.');
    }
    legsByStop.set(leg.toStopId, leg.durationSeconds);
  }

  if (!Number.isFinite(finalDrivingSeconds) || finalDrivingSeconds < 0) {
    throw new TypeError('Final driving duration must be finite non-negative seconds.');
  }

  const warnings: ScheduleWarning[] = [];
  const scheduled: ScheduledStop[] = [];
  let totalDrivingMinutes = 0;
  let totalStopMinutes = 0;

  for (const item of orderedStops) {
    const duration = item.stop.durationMinutes;
    if (!Number.isInteger(duration) || duration < 0 || duration > 1440) {
      throw new TypeError('Stop visit durations must be whole minutes between 0 and 1440.');
    }
    const drivingMinutes = Math.ceil(legsByStop.get(item.stop.id)! / 60);
    totalDrivingMinutes += drivingMinutes;
    currentMinutes += drivingMinutes;
    const arrivalTime = formatTime(currentMinutes);

    const mealWindow = item.stop.category === 'lunch' ? lunch : item.stop.category === 'dinner' ? dinner : undefined;
    if (mealWindow && (currentMinutes < mealWindow.start || currentMinutes > mealWindow.end)) {
      const window = item.stop.category === 'lunch' ? preferences.lunchWindow : preferences.dinnerWindow;
      warnings.push({
        code: 'meal_window_missed', stopId: item.stop.id, arrivalTime,
        windowStart: window.start, windowEnd: window.end,
      });
    }

    currentMinutes += duration;
    const departureTime = formatTime(currentMinutes);
    totalStopMinutes += duration;
    scheduled.push({
      stopId: item.stop.id,
      name: item.stop.name,
      order: item.association.order,
      drivingMinutesFromPrevious: drivingMinutes,
      arrivalTime,
      departureTime,
      visitDurationMinutes: duration,
    });
  }

  if (finalDrivingSeconds > 0) {
    const finalDrivingMinutes = Math.ceil(finalDrivingSeconds / 60);
    totalDrivingMinutes += finalDrivingMinutes;
    currentMinutes += finalDrivingMinutes;
  }

  // A café is a meal when the visit is 45 minutes or more and its middle is at mealtime; a shorter one is a coffee. The same as in the planner's own warning (web/app.js, isMealAt).
  const cafes = new Set(orderedStops.filter(item => item.stop.category === 'cafe' && item.stop.durationMinutes >= 45).map(item => item.stop.id));
  const cafeDuring = (window: { start: number; end: number }) => scheduled.some(stop => {
    const middle = (parseTime(stop.arrivalTime) + parseTime(stop.departureTime)) / 2;
    return cafes.has(stop.stopId) && middle >= window.start && middle <= window.end;
  });
  if (dayStartMinutes < lunch.end && currentMinutes > lunch.start && !orderedStops.some(item => item.stop.category === 'lunch') && !cafeDuring(lunch)) {
    warnings.push({ code: 'meal_stop_missing', meal: 'lunch', windowStart: preferences.lunchWindow.start, windowEnd: preferences.lunchWindow.end });
  }
  if (dayStartMinutes < dinner.end && currentMinutes > dinner.start && !orderedStops.some(item => item.stop.category === 'dinner') && !cafeDuring(dinner)) {
    warnings.push({ code: 'meal_stop_missing', meal: 'dinner', windowStart: preferences.dinnerWindow.start, windowEnd: preferences.dinnerWindow.end });
  }

  if (totalDrivingMinutes > preferences.dailyDrivingTargetMinutes) {
    warnings.push({
      code: 'daily_driving_target_exceeded',
      actualMinutes: totalDrivingMinutes,
      limitMinutes: preferences.dailyDrivingTargetMinutes,
    });
  }
  if (totalDrivingMinutes > preferences.dailyDrivingMaxMinutes) {
    warnings.push({
      code: 'daily_driving_maximum_exceeded',
      actualMinutes: totalDrivingMinutes,
      limitMinutes: preferences.dailyDrivingMaxMinutes,
    });
  }

  return {
    startTime,
    finishTime: formatTime(currentMinutes),
    totalDrivingMinutes,
    totalStopMinutes,
    stops: scheduled,
    warnings,
  };
}
