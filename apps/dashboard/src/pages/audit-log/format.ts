import { formatDate } from "@utils/format";
import { currentLocale } from "@/i18n/locale";

export const readableAction = (action: string): string => {
  const words = action.split(/[._]/).filter(Boolean).join(" ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];

export const relativeTime = (iso: string, now = Date.now()): string => {
  const elapsed = new Date(iso).getTime() - now;
  if (Math.abs(elapsed) >= 7 * 86_400_000) {
    return formatDate(iso);
  }
  const format = new Intl.RelativeTimeFormat(currentLocale(), {
    numeric: "auto",
  });
  for (const [unit, size] of UNITS) {
    if (Math.abs(elapsed) >= size) {
      return format.format(Math.round(elapsed / size), unit);
    }
  }
  return format.format(0, "minute");
};
