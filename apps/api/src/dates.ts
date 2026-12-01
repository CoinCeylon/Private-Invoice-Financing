// Calendar days as `YYYY-MM-DD` strings in UTC, the format the web app and the commitment use.

const dayMs = 86_400_000;

export function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function isValidDay(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(date.valueOf()) && isoDay(date) === value;
}

/** UTC midnight of a `YYYY-MM-DD` day, for `@db.Date` columns. */
export function dayToDate(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

export function addDays(day: string, days: number): string {
  return isoDay(new Date(dayToDate(day).getTime() + days * dayMs));
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((dayToDate(to).getTime() - dayToDate(from).getTime()) / dayMs);
}
