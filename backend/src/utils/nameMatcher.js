'use strict';

/**
 * Normalises a name from the CSV to match a registered user.
 *
 * Strategy (in order):
 *   1. Exact match (case-sensitive) — fastest path, no anomaly
 *   2. Case-insensitive + trim match
 *   3. Prefix match: a known user's name is a prefix of the raw value
 *      e.g. "Priya S" → "Priya"  (safe only when exactly ONE user matches)
 *
 * Returns { userId: number | null, resolvedName: string | null, anomaly: string | null }
 */
function matchName(rawName, knownUsers) {
  // knownUsers: Array<{ id: number, name: string }>

  if (!rawName || String(rawName).trim() === '') {
    return { userId: null, resolvedName: null, anomaly: 'name is empty' };
  }

  const trimmed = String(rawName).trim();

  // 1. Exact match
  const exact = knownUsers.find(u => u.name === trimmed);
  if (exact) {
    return { userId: exact.id, resolvedName: exact.name, anomaly: null };
  }

  // 2. Case-insensitive + trim
  const lower = trimmed.toLowerCase();
  const caseMatch = knownUsers.find(u => u.name.toLowerCase() === lower);
  if (caseMatch) {
    return {
      userId: caseMatch.id,
      resolvedName: caseMatch.name,
      anomaly: `name "${rawName}" normalised to "${caseMatch.name}" (case/whitespace correction)`,
    };
  }

  // 3. Prefix match: known user name is a prefix of the raw value
  //    e.g. rawName = "Priya S", user = "Priya"  → "Priya" is a prefix of "Priya S"
  const prefixMatches = knownUsers.filter(u =>
    lower.startsWith(u.name.toLowerCase())
  );

  if (prefixMatches.length === 1) {
    const m = prefixMatches[0];
    return {
      userId: m.id,
      resolvedName: m.name,
      anomaly: `name "${rawName}" normalised to "${m.name}" (prefix match)`,
    };
  }

  if (prefixMatches.length > 1) {
    // Ambiguous prefix — report all candidates, do not resolve
    const candidates = prefixMatches.map(u => u.name).join(', ');
    return {
      userId: null,
      resolvedName: null,
      anomaly: `name "${rawName}" is ambiguous — matches multiple users: ${candidates}. Manual resolution required.`,
    };
  }

  return {
    userId: null,
    resolvedName: null,
    anomaly: `name "${rawName}" does not match any registered user`,
  };
}

/**
 * Parses a semicolon-separated split_with string into an array of raw name strings.
 * e.g. "Aisha;Rohan;Priya;Dev's friend Kabir" → ["Aisha", "Rohan", "Priya", "Dev's friend Kabir"]
 */
function parseSplitWith(raw) {
  if (!raw || String(raw).trim() === '') return [];
  return String(raw).split(';').map(s => s.trim()).filter(Boolean);
}

module.exports = { matchName, parseSplitWith };
