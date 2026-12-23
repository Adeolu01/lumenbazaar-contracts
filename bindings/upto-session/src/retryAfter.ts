// SPDX-License-Identifier: MIT OR Apache-2.0
// Hand-written helper copied into the generated binding by
// scripts/generate-bindings.mjs. Edit this template, not the copy in
// bindings/upto-session/src.
//
// Parses the HTTP Retry-After header (RFC 9110 sections 5.6.7 and 10.2.3). It
// only computes a delay: it never sleeps, retries or submits anything.

export const DEFAULT_MAX_RETRY_AFTER_MS = 300_000;

export type RetryAfterResult =
  /** Safe to wait `delayMs` before retrying. */
  | { status: "delay"; delayMs: number; source: "delay_seconds" | "http_date" }
  /** The server asked for longer than `maxDelayMs`. Do not retry early. */
  | { status: "exceeds_limit"; delayMs: number; source: "delay_seconds" | "http_date" }
  /** No header. Apply your own backoff. */
  | { status: "absent" }
  /** Present but not a Retry-After value. Apply your own backoff. */
  | { status: "invalid" };

export interface RetryAfterOptions {
  /** Current time in Unix milliseconds. Default `Date.now()`. */
  nowMs?: number;
  /** Longest delay reported as `delay`. Default 5 minutes. */
  maxDelayMs?: number;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const LONG_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const MONTH = `(${MONTHS.join("|")})`;
const TIME = "(\\d{2}):(\\d{2}):(\\d{2})";
const IMF_FIXDATE = new RegExp(`^(${DAYS.join("|")}), (\\d{2}) ${MONTH} (\\d{4}) ${TIME} GMT$`);
const RFC_850 = new RegExp(`^(${LONG_DAYS.join("|")}), (\\d{2})-${MONTH}-(\\d{2}) ${TIME} GMT$`);
const ASCTIME = new RegExp(`^(${DAYS.join("|")}) ${MONTH} (\\d{2}| \\d) ${TIME} (\\d{4})$`);

function toUnixMs(
  weekday: number,
  day: string,
  month: string,
  year: number,
  hour: string,
  minute: string,
  second: string,
): number | undefined {
  const [d, h, m, s] = [day, hour, minute, second].map(Number);
  if (h > 23 || m > 59 || s > 60) return undefined;
  const date = new Date(0);
  date.setUTCFullYear(year, MONTHS.indexOf(month), d);
  // Rejects impossible dates such as 31 Feb, and a weekday that disagrees.
  if (date.getUTCDate() !== d || date.getUTCDay() !== weekday) return undefined;
  date.setUTCHours(h, m, s);
  return date.getTime();
}

function parseHttpDate(value: string, nowMs: number): number | undefined {
  let match = IMF_FIXDATE.exec(value);
  if (match) {
    const [, weekday, day, month, year, hour, minute, second] = match;
    return toUnixMs(DAYS.indexOf(weekday), day, month, Number(year), hour, minute, second);
  }
  match = RFC_850.exec(value);
  if (match) {
    const [, weekday, day, month, shortYear, hour, minute, second] = match;
    // A two-digit year more than 50 years ahead means the previous century.
    const currentYear = new Date(nowMs).getUTCFullYear();
    let year = currentYear - (currentYear % 100) + Number(shortYear);
    if (year > currentYear + 50) year -= 100;
    return toUnixMs(LONG_DAYS.indexOf(weekday), day, month, year, hour, minute, second);
  }
  match = ASCTIME.exec(value);
  if (match) {
    const [, weekday, month, day, hour, minute, second, year] = match;
    return toUnixMs(DAYS.indexOf(weekday), day, month, Number(year), hour, minute, second);
  }
  return undefined;
}

/**
 * Parses a `Retry-After` header value. Malformed header text is returned as
 * `invalid` rather than thrown; only bad `options` throw.
 */
export function parseRetryAfter(
  value: string | null | undefined,
  options: RetryAfterOptions = {},
): RetryAfterResult {
  const nowMs = options.nowMs ?? Date.now();
  const maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_RETRY_AFTER_MS;
  if (!Number.isFinite(nowMs) || !Number.isSafeInteger(maxDelayMs) || maxDelayMs < 0) {
    throw new RangeError("nowMs must be finite and maxDelayMs a non-negative safe integer");
  }
  if (value === null || value === undefined) return { status: "absent" };
  if (typeof value !== "string") return { status: "invalid" };

  const text = value.replace(/^[ \t]+|[ \t]+$/g, "");
  let delayMs: number;
  let source: "delay_seconds" | "http_date";
  if (/^\d+$/.test(text)) {
    delayMs = Math.min(Number(text) * 1_000, Number.MAX_SAFE_INTEGER);
    source = "delay_seconds";
  } else {
    const at = parseHttpDate(text, nowMs);
    if (at === undefined) return { status: "invalid" };
    delayMs = Math.max(0, Math.ceil(at - nowMs));
    source = "http_date";
  }
  return { status: delayMs > maxDelayMs ? "exceeds_limit" : "delay", delayMs, source };
}
