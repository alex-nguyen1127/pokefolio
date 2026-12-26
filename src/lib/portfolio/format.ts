/** Display only: every amount comes from the server and nothing here calculates money. */
const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function money(value: string | null): string {
  return value === null ? "Unavailable" : USD.format(Number(value));
}

/** A sign and a word, so that color is never needed. */
export function profit(value: string | null): string {
  if (value === null) return "Unavailable";
  const amount = Number(value);
  if (amount > 0) return `+${USD.format(amount)} profit`;
  if (amount < 0) return `${USD.format(amount)} loss`;
  return `${USD.format(0)} no change`;
}

const DAY = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

/** A trade date or timestamp as a calendar date. UTC in and out, so it never shifts. */
export function day(value: string | null): string {
  const time = value === null ? NaN : Date.parse(value);
  return Number.isNaN(time) ? "date unavailable" : DAY.format(time);
}

/** Today where the user is, as YYYY-MM-DD. */
export function localToday(now = new Date()): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

export function printingName(value: string | null): string {
  if (value === null) return "Not specified";
  const words = value.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
