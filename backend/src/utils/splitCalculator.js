'use strict';

/**
 * Computes per-person amounts for an expense given split type and total amount (in INR).
 *
 * All functions return: Array<{ userId, amountOwed }>
 * Rounding policy: last participant absorbs any remainder (see DECISIONS.md D9).
 *
 * @param {number} totalInr   - total expense amount in INR
 * @param {number[]} userIds  - ordered list of participant user IDs
 */

function roundTo2(n) {
  return Math.round(n * 100) / 100;
}

/**
 * Equal split: total / n, last person absorbs rounding remainder.
 */
function equalSplit(totalInr, userIds) {
  if (!userIds.length) return [];
  const n = userIds.length;
  const base = Math.floor((totalInr * 100) / n) / 100; // floor to 2 d.p.
  const baseSum = roundTo2(base * n);
  const remainder = roundTo2(totalInr - baseSum);

  return userIds.map((uid, i) => ({
    userId: uid,
    amountOwed: i === n - 1 ? roundTo2(base + remainder) : base,
  }));
}

/**
 * Unequal split: explicit amounts per person.
 * splitDetails: Array<{ userId, amount }>  (amounts are already in INR)
 * Validates that sum matches total (within ₹1 tolerance for data-entry slop).
 */
function unequalSplit(totalInr, splitDetails) {
  const sum = splitDetails.reduce((acc, s) => acc + s.amount, 0);
  const diff = Math.abs(roundTo2(sum - totalInr));
  if (diff > 1) {
    throw new Error(
      `Unequal split amounts (${sum}) do not match expense total (${totalInr}), diff = ${diff}`
    );
  }
  return splitDetails.map(s => ({ userId: s.userId, amountOwed: roundTo2(s.amount) }));
}

/**
 * Percentage split: each person owes (their% / 100) * total.
 * Percentages must sum to 100 after normalisation (caller normalises before passing in).
 * splitDetails: Array<{ userId, percentage }>
 */
function percentageSplit(totalInr, splitDetails) {
  const n = splitDetails.length;
  const shares = splitDetails.map(s => roundTo2((s.percentage / 100) * totalInr));
  const sharesSum = shares.reduce((a, b) => a + b, 0);
  const remainder = roundTo2(totalInr - sharesSum);

  return splitDetails.map((s, i) => ({
    userId: s.userId,
    amountOwed: i === n - 1 ? roundTo2(shares[i] + remainder) : shares[i],
  }));
}

/**
 * Share-based split: each person's weight / totalWeight * total.
 * splitDetails: Array<{ userId, shares }>
 */
function shareSplit(totalInr, splitDetails) {
  const totalShares = splitDetails.reduce((acc, s) => acc + s.shares, 0);
  if (totalShares === 0) throw new Error('Total shares cannot be 0');

  const n = splitDetails.length;
  const rawAmounts = splitDetails.map(s => (s.shares / totalShares) * totalInr);
  const floored = rawAmounts.map(a => Math.floor(a * 100) / 100);
  const flooredSum = floored.reduce((a, b) => a + b, 0);
  const remainder = roundTo2(totalInr - flooredSum);

  return splitDetails.map((s, i) => ({
    userId: s.userId,
    amountOwed: i === n - 1 ? roundTo2(floored[i] + remainder) : floored[i],
  }));
}

/**
 * Normalises a percentage array that doesn't sum to 100.
 * Returns normalised array and a description of the correction.
 */
function normalisePercentages(rawPercentages) {
  const sum = rawPercentages.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 100) < 0.01) return { normalised: rawPercentages, correction: null };

  const normalised = rawPercentages.map(p => roundTo2((p / sum) * 100));
  // Fix any floating-point drift in the normalised array itself
  const normSum = normalised.reduce((a, b) => a + b, 0);
  const drift = roundTo2(100 - normSum);
  normalised[normalised.length - 1] = roundTo2(normalised[normalised.length - 1] + drift);

  return {
    normalised,
    correction: `percentages summed to ${sum}% — normalised proportionally to 100%`,
  };
}

module.exports = { equalSplit, unequalSplit, percentageSplit, shareSplit, normalisePercentages };
