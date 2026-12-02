const DAY_MS = 24 * 60 * 60 * 1000;

export const isDateOnly = (value: string): boolean => value.length === 10;

export const rangeStart = (value: string): Date =>
  new Date(isDateOnly(value) ? `${value}T00:00:00.000Z` : value);

export const rangeEnd = (value: string): Date =>
  isDateOnly(value)
    ? new Date(rangeStart(value).getTime() + DAY_MS)
    : rangeStart(value);
