export type Unit = 'minutes' | 'hours' | 'days';
export const UNIT_MINUTES: Record<Unit, number> = { minutes: 1, hours: 60, days: 60 * 24 };

/** A number of minutes as the biggest unit that divides it evenly: 120 -> 2 hours. */
export function splitMinutes(minutes: number): { amount: string; unit: Unit } {
  if (minutes % UNIT_MINUTES.days === 0) return { amount: String(minutes / UNIT_MINUTES.days), unit: 'days' };
  if (minutes % UNIT_MINUTES.hours === 0) return { amount: String(minutes / UNIT_MINUTES.hours), unit: 'hours' };
  return { amount: String(minutes), unit: 'minutes' };
}

export function toMinutes(amount: string, unit: Unit): number {
  return Math.round(Number(amount) * UNIT_MINUTES[unit]);
}
