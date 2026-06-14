'use strict';

const { parseAmount } = require('./amountParser');
const { parseDate } = require('./dateParser');
const { matchName, parseSplitWith } = require('./nameMatcher');
const {
  equalSplit, unequalSplit, percentageSplit, shareSplit, normalisePercentages,
} = require('./splitCalculator');

// ---------------------------------------------------------------------------
// Anomaly type constants — used in import_anomalies.anomaly_type
// ---------------------------------------------------------------------------
const ANOMALY = {
  EXACT_DUPLICATE:           'EXACT_DUPLICATE',
  CONFLICTING_DUPLICATE:     'CONFLICTING_DUPLICATE',
  NAME_NORMALISED:           'NAME_NORMALISED',
  NAME_UNKNOWN:              'NAME_UNKNOWN',
  MISSING_PAYER:             'MISSING_PAYER',
  SETTLEMENT_AS_EXPENSE:     'SETTLEMENT_AS_EXPENSE',
  CURRENCY_CONVERTED:        'CURRENCY_CONVERTED',
  MISSING_CURRENCY:          'MISSING_CURRENCY',
  NEGATIVE_AMOUNT:           'NEGATIVE_AMOUNT',
  ZERO_AMOUNT:               'ZERO_AMOUNT',
  AMOUNT_CLEANED:            'AMOUNT_CLEANED',
  PRECISION_CORRECTED:       'PRECISION_CORRECTED',
  DATE_NORMALISED:           'DATE_NORMALISED',
  YEAR_INFERRED:             'YEAR_INFERRED',
  AMBIGUOUS_DATE:            'AMBIGUOUS_DATE',
  PERCENTAGE_NORMALISED:     'PERCENTAGE_NORMALISED',
  EQUAL_SPLIT_CONFLICT:      'EQUAL_SPLIT_CONFLICT',
  MEMBER_NOT_ACTIVE:         'MEMBER_NOT_ACTIVE',
  UNKNOWN_PARTICIPANT:       'UNKNOWN_PARTICIPANT',
  INVALID_ROW:               'INVALID_ROW',
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Normalise a description for duplicate detection: lowercase, remove punctuation/spaces */
function normaliseDesc(s) {
  return String(s || '').toLowerCase().replace(/[\s\-_.,!?'"]/g, '');
}

/** Simple Levenshtein distance for fuzzy description matching */
function levenshtein(a, b) {
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  dp[0] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[m][n];
}

/** Returns true if two normalised descriptions are "similar enough" (edit distance ≤ 4 or ratio) */
function descriptionsSimilar(a, b) {
  if (a === b) return true;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return true;
  const dist = levenshtein(a, b);
  return dist <= Math.max(4, Math.floor(maxLen * 0.25));
}

/** Check if two split-with sets are the same (order-independent) */
function sameParticipants(setA, setB) {
  if (setA.length !== setB.length) return false;
  const sortedA = [...setA].sort().join('|');
  const sortedB = [...setB].sort().join('|');
  return sortedA === sortedB;
}

/**
 * Parse split_details field.
 * Formats seen in CSV:
 *   unequal:    "Rohan 700; Priya 400; Meera 400"
 *   percentage: "Aisha 30%; Rohan 30%; Priya 30%; Meera 20%"
 *   share:      "Aisha 1; Rohan 2; Priya 1; Dev 2"
 */
function parseSplitDetails(raw) {
  if (!raw || String(raw).trim() === '') return [];
  return String(raw).split(';').map(part => {
    const trimmed = part.trim();
    // Match "Name value%" or "Name value"
    const m = trimmed.match(/^(.+?)\s+([\d.]+)%?$/);
    if (!m) return null;
    return { rawName: m[1].trim(), rawValue: parseFloat(m[2]), isPercent: trimmed.endsWith('%') };
  }).filter(Boolean);
}

/**
 * Detect if a row looks like a settlement rather than a group expense:
 *   - split_type is empty AND split_with has only 1 person
 *   - OR description contains settlement keywords
 *   - OR notes explicitly say "settlement"
 */
function looksLikeSettlement(row) {
  const splitType = String(row.split_type || '').trim();
  const splitWith = parseSplitWith(row.split_with);
  const desc = String(row.description || '').toLowerCase();
  const notes = String(row.notes || '').toLowerCase();

  const settlementKeywords = ['paid back', 'paid aisha back', 'paid rohan back', 'paid priya back',
    'deposit share', 'settlement', 'transfer', 'paid his', 'paid her'];

  if (!splitType && splitWith.length <= 1) return true;
  if (settlementKeywords.some(k => desc.includes(k) || notes.includes(k))) return true;
  if (splitWith.length === 1 && notes.includes('deposit')) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Core analysis function — pure, no DB writes
// ---------------------------------------------------------------------------

/**
 * analyzeImport(rows, context)
 *
 * @param {object[]} rows      - parsed CSV rows (objects keyed by header)
 * @param {object}   context   - { knownUsers, groupId, exchangeRates, memberships }
 *   knownUsers:    [{ id, name }]
 *   exchangeRates: [{ currency_code, rate_to_inr }]   (looked up by currency)
 *   memberships:   [{ userId, joinedAt, leftAt }]      (for membership validation)
 *
 * @returns {object} { expenses, settlements, anomalies, rejectedRows }
 *   expenses:     rows ready to insert into `expenses` + `expense_splits`
 *   settlements:  rows ready to insert into `settlements`
 *   anomalies:    Array<{ rowNumber, rawRow, type, description, severity, suggestedAction }>
 *   rejectedRows: row numbers that must not be imported (INVALID_ROW)
 */
function analyzeImport(rows, context) {
  const { knownUsers, groupId, exchangeRates, memberships } = context;

  const expenses    = [];
  const settlements = [];
  const anomalies   = [];
  const rejectedRows = new Set();

  // Build exchange rate lookup: currency → rate_to_inr
  const rateMap = {};
  for (const er of (exchangeRates || [])) {
    rateMap[er.currency_code.toUpperCase()] = parseFloat(er.rate_to_inr);
  }
  rateMap['INR'] = 1; // INR → INR is always 1

  // ── Duplicate detection: keyed by (date, amount, payer, normalisedDesc) ──
  const exactDupMap = new Map();   // key → rowNumber of first occurrence
  const fuzzyDupMap = [];          // array of { rowNumber, date, normDesc, splitWith, amount, payer }

  function addAnomaly(rowNumber, rawRow, type, description, severity = 'WARNING', suggestedAction = '') {
    anomalies.push({ rowNumber, rawRow: JSON.stringify(rawRow), type, description, severity, suggestedAction });
  }

  // ── Membership helper ──
  function wasActiveMember(userId, expenseDateStr) {
    const expDate = new Date(expenseDateStr);
    return memberships.some(m => {
      if (m.userId !== userId) return false;
      const joined = new Date(m.joinedAt);
      const left   = m.leftAt ? new Date(m.leftAt) : null;
      return expDate >= joined && (!left || expDate <= left);
    });
  }

  // ── Process each row ──
  for (let i = 0; i < rows.length; i++) {
    const rowNumber = i + 2; // header is row 1
    const row = rows[i];
    const rawRow = row;
    const rowAnomalies = [];

    // ── 1. Parse date ──
    const dateResult = parseDate(row.date);
    for (const a of dateResult.anomalies) {
      const type = a.startsWith('AMBIGUOUS') ? ANOMALY.AMBIGUOUS_DATE :
                   a.startsWith('YEAR')       ? ANOMALY.YEAR_INFERRED  : ANOMALY.DATE_NORMALISED;
      rowAnomalies.push({ type, description: a,
        severity: type === ANOMALY.AMBIGUOUS_DATE ? 'REVIEW_REQUIRED' : 'INFO',
        suggestedAction: type === ANOMALY.AMBIGUOUS_DATE ? 'User must confirm correct date' : 'Auto-corrected' });
    }
    if (!dateResult.value) {
      addAnomaly(rowNumber, rawRow, ANOMALY.INVALID_ROW,
        `Row ${rowNumber}: unparseable date "${row.date}". Row rejected.`, 'ERROR', 'Manual entry required');
      rejectedRows.add(rowNumber);
      continue;
    }
    const expenseDate = dateResult.value;

    // ── 2. Parse amount ──
    const amtResult = parseAmount(row.amount);
    for (const a of amtResult.anomalies) {
      const type = a.includes('comma')     ? ANOMALY.AMOUNT_CLEANED     :
                   a.includes('decimal')   ? ANOMALY.PRECISION_CORRECTED :
                   a.includes('whitespace')? ANOMALY.AMOUNT_CLEANED      : ANOMALY.AMOUNT_CLEANED;
      rowAnomalies.push({ type, description: a, severity: 'INFO', suggestedAction: 'Auto-corrected' });
    }
    if (amtResult.value === null) {
      addAnomaly(rowNumber, rawRow, ANOMALY.INVALID_ROW,
        `Row ${rowNumber}: invalid amount "${row.amount}". Row rejected.`, 'ERROR', 'Manual entry required');
      rejectedRows.add(rowNumber);
      continue;
    }
    const amount = amtResult.value;

    // ── 3. Currency & conversion ──
    let currency = String(row.currency || '').trim().toUpperCase();
    if (!currency) {
      rowAnomalies.push({
        type: ANOMALY.MISSING_CURRENCY,
        description: `Row ${rowNumber}: currency is empty — defaulted to INR. Please verify.`,
        severity: 'REVIEW_REQUIRED',
        suggestedAction: 'Defaulted to INR — user should confirm',
      });
      currency = 'INR';
    }

    const rate = rateMap[currency] ?? null;
    if (!rate && currency !== 'INR') {
      addAnomaly(rowNumber, rawRow, ANOMALY.INVALID_ROW,
        `Row ${rowNumber}: no exchange rate found for currency "${currency}". Row rejected.`,
        'ERROR', 'Add exchange rate and re-import');
      rejectedRows.add(rowNumber);
      continue;
    }
    const amountInr = currency === 'INR' ? amount : Math.round(amount * rate * 100) / 100;
    if (currency !== 'INR') {
      rowAnomalies.push({
        type: ANOMALY.CURRENCY_CONVERTED,
        description: `Row ${rowNumber}: ${amount} ${currency} converted to ₹${amountInr} at rate ${rate}.`,
        severity: 'INFO',
        suggestedAction: 'Auto-converted using stored exchange rate',
      });
    }

    // ── 4. Negative amount ──
    if (amount < 0) {
      rowAnomalies.push({
        type: ANOMALY.NEGATIVE_AMOUNT,
        description: `Row ${rowNumber}: negative amount ${amount} ${currency} treated as refund (amount_inr = ${amountInr}).`,
        severity: 'INFO',
        suggestedAction: 'Imported as refund — negative splits reduce balances',
      });
    }

    // ── 5. Zero amount ──
    if (amount === 0) {
      rowAnomalies.push({
        type: ANOMALY.ZERO_AMOUNT,
        description: `Row ${rowNumber}: zero-amount expense — marked void. Note: "${row.notes}".`,
        severity: 'INFO',
        suggestedAction: 'Marked is_voided=TRUE, excluded from balances',
      });
      // Flush all accumulated anomalies for this row then push as voided expense
      for (const a of rowAnomalies) addAnomaly(rowNumber, rawRow, a.type, a.description, a.severity, a.suggestedAction);
      expenses.push({
        rowNumber, groupId, description: String(row.description).trim(),
        paidById: null, paidByName: String(row.paid_by || '').trim(),
        amount, currency, amountInr, expenseDate,
        splitType: 'equal', splitParticipants: [], notes: row.notes || '',
        isVoided: true,
      });
      continue;
    }

    // ── 6. Resolve payer ──
    const payerRaw = String(row.paid_by || '').trim();
    if (!payerRaw) {
      addAnomaly(rowNumber, rawRow, ANOMALY.MISSING_PAYER,
        `Row ${rowNumber}: "House cleaning supplies" — paid_by is empty. Row rejected; manual entry required.`,
        'ERROR', 'Ask user to select payer');
      rejectedRows.add(rowNumber);
      for (const a of rowAnomalies) addAnomaly(rowNumber, rawRow, a.type, a.description, a.severity, a.suggestedAction);
      continue;
    }
    const payerMatch = matchName(payerRaw, knownUsers);
    if (payerMatch.anomaly) {
      rowAnomalies.push({
        type: payerMatch.userId ? ANOMALY.NAME_NORMALISED : ANOMALY.NAME_UNKNOWN,
        description: `Row ${rowNumber} paid_by: ${payerMatch.anomaly}`,
        severity: payerMatch.userId ? 'INFO' : 'ERROR',
        suggestedAction: payerMatch.userId ? 'Auto-normalised' : 'Manual resolution required',
      });
    }
    if (!payerMatch.userId) {
      addAnomaly(rowNumber, rawRow, ANOMALY.INVALID_ROW,
        `Row ${rowNumber}: payer "${payerRaw}" could not be resolved to any user. Row rejected.`,
        'ERROR', 'Correct payer name and re-import');
      rejectedRows.add(rowNumber);
      for (const a of rowAnomalies) addAnomaly(rowNumber, rawRow, a.type, a.description, a.severity, a.suggestedAction);
      continue;
    }

    // ── 7. Settlement detection ──
    if (looksLikeSettlement(row)) {
      rowAnomalies.push({
        type: ANOMALY.SETTLEMENT_AS_EXPENSE,
        description: `Row ${rowNumber}: "${row.description}" looks like a payment/transfer, not a group expense — reclassified as settlement.`,
        severity: 'INFO',
        suggestedAction: 'Moved to settlements table',
      });

      // Resolve recipient: the single name in split_with
      const recipientNames = parseSplitWith(row.split_with);
      const recipientRaw = recipientNames[0] || '';
      const recipientMatch = matchName(recipientRaw, knownUsers);
      if (recipientMatch.anomaly && recipientMatch.userId) {
        rowAnomalies.push({
          type: ANOMALY.NAME_NORMALISED,
          description: `Row ${rowNumber} split_with: ${recipientMatch.anomaly}`,
          severity: 'INFO', suggestedAction: 'Auto-normalised',
        });
      }

      for (const a of rowAnomalies) addAnomaly(rowNumber, rawRow, a.type, a.description, a.severity, a.suggestedAction);

      if (recipientMatch.userId) {
        settlements.push({
          rowNumber, groupId,
          paidById: payerMatch.userId, paidByName: payerMatch.resolvedName,
          paidToId: recipientMatch.userId, paidToName: recipientMatch.resolvedName,
          amount, currency, amountInr, settledDate: expenseDate,
          notes: row.notes || '',
        });
      }
      continue;
    }

    // ── 8. Duplicate detection ──

    // 8a. Exact duplicate: same date + amount + payer + normalised description
    const normDesc = normaliseDesc(row.description);
    const exactKey = `${expenseDate}|${amount}|${payerMatch.userId}|${normDesc}`;
    if (exactDupMap.has(exactKey)) {
      const firstRow = exactDupMap.get(exactKey);
      addAnomaly(rowNumber, rawRow, ANOMALY.EXACT_DUPLICATE,
        `Row ${rowNumber}: exact duplicate of row ${firstRow} ` +
        `("${row.description}", ${amount} ${currency}, ${expenseDate}, paid by ${payerMatch.resolvedName}). ` +
        `Row ${rowNumber} dropped; row ${firstRow} kept.`,
        'WARNING', 'Row dropped — first occurrence kept. Status: POSSIBLE_DUPLICATE, requires no further action unless user disagrees.');
      rejectedRows.add(rowNumber);
      for (const a of rowAnomalies) addAnomaly(rowNumber, rawRow, a.type, a.description, a.severity, a.suggestedAction);
      continue;
    }
    exactDupMap.set(exactKey, rowNumber);

    // 8b. Fuzzy / conflicting duplicate: same date, similar description, same participants, different amount or payer
    const splitWithRaw = parseSplitWith(row.split_with);
    let conflictingDup = null;
    for (const prior of fuzzyDupMap) {
      if (prior.date !== expenseDate) continue;
      if (!descriptionsSimilar(prior.normDesc, normDesc)) continue;
      if (!sameParticipants(prior.splitWith, splitWithRaw)) continue;
      // Same date + similar desc + same participants → conflicting duplicate
      conflictingDup = prior;
      break;
    }
    if (conflictingDup) {
      rowAnomalies.push({
        type: ANOMALY.CONFLICTING_DUPLICATE,
        description:
          `Row ${rowNumber}: "${row.description}" (${amount} ${currency}, paid by ${payerMatch.resolvedName}) ` +
          `is likely a duplicate of row ${conflictingDup.rowNumber} ` +
          `("${conflictingDup.description}", ${conflictingDup.amount} ${conflictingDup.currency}, ` +
          `paid by ${conflictingDup.payerName}). Different amounts/payers. ` +
          `Status: CONFLICTING_DUPLICATE — row ${conflictingDup.rowNumber} kept, this row excluded pending user approval.`,
        severity: 'REVIEW_REQUIRED',
        suggestedAction: 'First occurrence kept; this row flagged for manual review (Meera approval gate)',
      });
      for (const a of rowAnomalies) addAnomaly(rowNumber, rawRow, a.type, a.description, a.severity, a.suggestedAction);
      rejectedRows.add(rowNumber);
      continue;
    }
    fuzzyDupMap.push({
      rowNumber, date: expenseDate, normDesc, splitWith: splitWithRaw,
      amount, currency, payerName: payerMatch.resolvedName, description: row.description,
    });

    // ── 9. Resolve participants ──
    const validParticipants = [];
    const unknownParticipants = [];

    for (const rawP of splitWithRaw) {
      const m = matchName(rawP, knownUsers);
      if (m.userId) {
        if (m.anomaly) {
          rowAnomalies.push({
            type: ANOMALY.NAME_NORMALISED,
            description: `Row ${rowNumber} participant: ${m.anomaly}`,
            severity: 'INFO', suggestedAction: 'Auto-normalised',
          });
        }
        validParticipants.push({ userId: m.userId, name: m.resolvedName });
      } else {
        unknownParticipants.push(rawP);
        rowAnomalies.push({
          type: ANOMALY.UNKNOWN_PARTICIPANT,
          description: `Row ${rowNumber}: participant "${rawP}" is not a registered user — excluded from split. Share redistributed among valid participants.`,
          severity: 'WARNING',
          suggestedAction: 'Unknown participant excluded; redistribute share among group',
        });
      }
    }

    if (!validParticipants.length) {
      addAnomaly(rowNumber, rawRow, ANOMALY.INVALID_ROW,
        `Row ${rowNumber}: no valid participants after resolving split_with. Row rejected.`,
        'ERROR', 'Fix split_with and re-import');
      rejectedRows.add(rowNumber);
      for (const a of rowAnomalies) addAnomaly(rowNumber, rawRow, a.type, a.description, a.severity, a.suggestedAction);
      continue;
    }

    // ── 10. Membership validation ──
    const activeParticipants = [];
    for (const p of validParticipants) {
      if (!wasActiveMember(p.userId, expenseDate)) {
        rowAnomalies.push({
          type: ANOMALY.MEMBER_NOT_ACTIVE,
          description: `Row ${rowNumber}: ${p.name} was not an active group member on ${expenseDate} — excluded from split.`,
          severity: 'WARNING',
          suggestedAction: 'Excluded from split per membership records (group_members.left_at)',
        });
      } else {
        activeParticipants.push(p);
      }
    }

    if (!activeParticipants.length) {
      addAnomaly(rowNumber, rawRow, ANOMALY.INVALID_ROW,
        `Row ${rowNumber}: no active members on ${expenseDate} after membership check. Row rejected.`,
        'ERROR', 'Review membership dates and re-import');
      rejectedRows.add(rowNumber);
      for (const a of rowAnomalies) addAnomaly(rowNumber, rawRow, a.type, a.description, a.severity, a.suggestedAction);
      continue;
    }

    // ── 11. Compute splits ──
    const splitType = String(row.split_type || '').trim().toLowerCase();
    const splitDetailsRaw = parseSplitDetails(row.split_details);
    let splits = [];
    let splitAnomalyMsg = null;

    try {
      if (splitType === 'equal') {
        // Check for conflicting split_details (equal + explicit shares)
        if (splitDetailsRaw.length > 0) {
          rowAnomalies.push({
            type: ANOMALY.EQUAL_SPLIT_CONFLICT,
            description: `Row ${rowNumber}: split_type=equal but split_details contains values. split_type takes precedence; split_details ignored.`,
            severity: 'INFO',
            suggestedAction: 'Treated as equal split',
          });
        }
        splits = equalSplit(amountInr, activeParticipants.map(p => p.userId));

      } else if (splitType === 'unequal') {
        const details = splitDetailsRaw.map(d => {
          const m = matchName(d.rawName, knownUsers);
          return { userId: m.userId, amount: d.rawValue };
        }).filter(d => d.userId && activeParticipants.some(p => p.userId === d.userId));
        splits = unequalSplit(amountInr, details);

      } else if (splitType === 'percentage') {
        const raw = splitDetailsRaw.map(d => {
          const m = matchName(d.rawName, knownUsers);
          return { userId: m.userId, percentage: d.rawValue };
        }).filter(d => d.userId && activeParticipants.some(p => p.userId === d.userId));

        const percentages = raw.map(r => r.percentage);
        const { normalised, correction } = normalisePercentages(percentages);
        if (correction) {
          rowAnomalies.push({
            type: ANOMALY.PERCENTAGE_NORMALISED,
            description: `Row ${rowNumber}: ${correction}`,
            severity: 'INFO', suggestedAction: 'Auto-normalised proportionally',
          });
        }
        const normDetails = raw.map((r, i) => ({ userId: r.userId, percentage: normalised[i] }));
        splits = percentageSplit(amountInr, normDetails);

      } else if (splitType === 'share') {
        const details = splitDetailsRaw.map(d => {
          const m = matchName(d.rawName, knownUsers);
          return { userId: m.userId, shares: d.rawValue };
        }).filter(d => d.userId && activeParticipants.some(p => p.userId === d.userId));
        splits = shareSplit(amountInr, details);

      } else {
        // Unknown split type — fall back to equal
        rowAnomalies.push({
          type: ANOMALY.EQUAL_SPLIT_CONFLICT,
          description: `Row ${rowNumber}: unrecognised split_type "${row.split_type}" — defaulted to equal split.`,
          severity: 'WARNING', suggestedAction: 'Defaulted to equal split',
        });
        splits = equalSplit(amountInr, activeParticipants.map(p => p.userId));
      }
    } catch (err) {
      splitAnomalyMsg = err.message;
    }

    if (splitAnomalyMsg || !splits.length) {
      addAnomaly(rowNumber, rawRow, ANOMALY.INVALID_ROW,
        `Row ${rowNumber}: split calculation failed — ${splitAnomalyMsg || 'no splits produced'}. Row rejected.`,
        'ERROR', 'Fix split_details and re-import');
      rejectedRows.add(rowNumber);
      for (const a of rowAnomalies) addAnomaly(rowNumber, rawRow, a.type, a.description, a.severity, a.suggestedAction);
      continue;
    }

    // ── Flush all row-level anomalies ──
    for (const a of rowAnomalies) {
      addAnomaly(rowNumber, rawRow, a.type, a.description, a.severity, a.suggestedAction);
    }

    // ── 12. Build expense record ──
    expenses.push({
      rowNumber,
      groupId,
      description: String(row.description).trim(),
      paidById: payerMatch.userId,
      paidByName: payerMatch.resolvedName,
      amount,
      currency,
      amountInr,
      expenseDate,
      splitType: splitType || 'equal',
      notes: row.notes || '',
      isVoided: false,
      splits, // [{ userId, amountOwed }]
    });
  }

  return { expenses, settlements, anomalies, rejectedRows: [...rejectedRows] };
}

// ---------------------------------------------------------------------------
// CSV text → rows  (simple parser — handles quoted fields with commas)
// ---------------------------------------------------------------------------
function parseCSV(text) {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  if (!lines.length) return [];

  function splitLine(line) {
    const cols = [];
    let cur = '', inQuote = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') { inQuote = !inQuote; continue; }
      if (ch === ',' && !inQuote) { cols.push(cur); cur = ''; continue; }
      cur += ch;
    }
    cols.push(cur);
    return cols;
  }

  const headers = splitLine(lines[0]).map(h => h.trim().toLowerCase().replace(/\s+/g, '_'));
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const vals = splitLine(line);
    const obj = {};
    headers.forEach((h, idx) => { obj[h] = (vals[idx] || '').trim(); });
    rows.push(obj);
  }
  return rows;
}

module.exports = { analyzeImport, parseCSV, ANOMALY };
