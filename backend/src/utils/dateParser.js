'use strict';

/**
 * Parses a date string from the CSV into YYYY-MM-DD format.
 *
 * Handles all formats seen in expenses_export.csv:
 *   DD-MM-YYYY   → "01-02-2026"  (dominant format)
 *   DD/MM/YYYY   → "01/03/2026"  (variant)
 *   MMM-DD       → "Mar-14"      (no year — inferred)
 *   MMM DD       → "8 Feb"       (no year — inferred)
 *   YYYY-MM-DD   → ISO, pass-through
 *
 * Ambiguous cases (e.g. 04-05-2026 which could be Apr 5 or May 4):
 *   Always interpreted as DD-MM-YYYY (dominant file format).
 *   Caller receives an AMBIGUOUS_DATE anomaly flag so the user can review.
 *
 * Returns { value: 'YYYY-MM-DD' | null, anomalies: string[] }
 */

const MONTH_NAMES = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const INFERRED_YEAR = 2026;

function pad(n) {
  return String(n).padStart(2, '0');
}

function toISO(year, month, day) {
  return `${year}-${pad(month)}-${pad(day)}`;
}

/**
 * Returns true if a date string is potentially ambiguous under DD-MM vs MM-DD.
 * e.g. "04-05-2026": day=4, month=5 (Apr 5) OR month=4, day=5 (May 4) — both valid calendar dates.
 */
function isAmbiguous(day, month) {
  // Ambiguous when both values ≤ 12 (i.e., could be either field)
  return day <= 12 && month <= 12 && day !== month;
}

function parseDate(raw) {
  const anomalies = [];

  if (!raw || String(raw).trim() === '') {
    return { value: null, anomalies: ['date is empty'] };
  }

  const s = String(raw).trim();

  // 1. Already ISO: YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return { value: s, anomalies: [] };
  }

  // 2. DD-MM-YYYY or DD/MM/YYYY (dominant CSV format)
  const dmyMatch = s.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})$/);
  if (dmyMatch) {
    const [, d, m, y] = dmyMatch.map(Number);
    if (isAmbiguous(d, m)) {
      anomalies.push(
        `AMBIGUOUS_DATE: "${s}" could be ${pad(m)}-${pad(d)}-${y} or ${pad(d)}-${pad(m)}-${y}. ` +
        `Interpreted as DD-MM-YYYY = ${toISO(y, m, d)} (dominant file format). User review recommended.`
      );
    } else {
      anomalies.push(`date format normalised: "${s}" → ${toISO(y, m, d)}`);
    }
    return { value: toISO(y, m, d), anomalies };
  }

  // 3. MMM-DD (e.g. "Mar-14") — no year
  const mmmDdMatch = s.match(/^([A-Za-z]{3})-(\d{1,2})$/);
  if (mmmDdMatch) {
    const month = MONTH_NAMES[mmmDdMatch[1].toLowerCase()];
    const day = parseInt(mmmDdMatch[2], 10);
    if (!month) {
      return { value: null, anomalies: [`unrecognised month abbreviation in "${s}"`] };
    }
    anomalies.push(
      `YEAR_INFERRED: date "${s}" had no year — inferred ${INFERRED_YEAR}. ` +
      `Result: ${toISO(INFERRED_YEAR, month, day)}`
    );
    return { value: toISO(INFERRED_YEAR, month, day), anomalies };
  }

  // 4. DD MMM or D Mon (e.g. "8 Feb")
  const dMmmMatch = s.match(/^(\d{1,2})\s+([A-Za-z]{3,})$/);
  if (dMmmMatch) {
    const day = parseInt(dMmmMatch[1], 10);
    const month = MONTH_NAMES[dMmmMatch[2].toLowerCase().slice(0, 3)];
    if (!month) {
      return { value: null, anomalies: [`unrecognised month name in "${s}"`] };
    }
    anomalies.push(
      `YEAR_INFERRED: date "${s}" had no year — inferred ${INFERRED_YEAR}. ` +
      `Result: ${toISO(INFERRED_YEAR, month, day)}`
    );
    return { value: toISO(INFERRED_YEAR, month, day), anomalies };
  }

  // 5. MMM DD YYYY or similar verbose formats
  const verboseMatch = s.match(/^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/);
  if (verboseMatch) {
    const month = MONTH_NAMES[verboseMatch[1].toLowerCase().slice(0, 3)];
    const day = parseInt(verboseMatch[2], 10);
    const year = parseInt(verboseMatch[3], 10);
    if (!month) {
      return { value: null, anomalies: [`unrecognised month name in "${s}"`] };
    }
    anomalies.push(`date format normalised: "${s}" → ${toISO(year, month, day)}`);
    return { value: toISO(year, month, day), anomalies };
  }

  return { value: null, anomalies: [`unrecognised date format: "${s}"`] };
}

module.exports = { parseDate };
