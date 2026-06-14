'use strict';

/**
 * Parses an amount string from the CSV into a JavaScript number.
 * Handles: commas ("1,200"), leading/trailing whitespace, excess decimals.
 * Returns { value: number, anomalies: string[] }
 */
function parseAmount(raw) {
  const anomalies = [];

  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return { value: null, anomalies: ['amount is empty'] };
  }

  let s = String(raw).trim();

  // Detect and strip leading/trailing whitespace (already trimmed, but flag it)
  if (String(raw) !== String(raw).trim()) {
    anomalies.push('amount had leading/trailing whitespace — stripped');
  }

  // Detect thousands-separator comma: "1,200" → "1200"
  if (/,/.test(s)) {
    anomalies.push(`amount "${s}" contained comma — stripped to "${s.replace(/,/g, '')}"`);
    s = s.replace(/,/g, '');
  }

  const num = parseFloat(s);

  if (isNaN(num)) {
    return { value: null, anomalies: [`amount "${raw}" is not a valid number`] };
  }

  // Detect excess decimal precision (more than 2 d.p.)
  const decimalPart = s.includes('.') ? s.split('.')[1] : '';
  if (decimalPart.length > 2) {
    const rounded = Math.round(num * 100) / 100;
    anomalies.push(
      `amount ${s} had ${decimalPart.length} decimal places — rounded to ${rounded.toFixed(2)}`
    );
    return { value: rounded, anomalies };
  }

  return { value: num, anomalies };
}

module.exports = { parseAmount };
