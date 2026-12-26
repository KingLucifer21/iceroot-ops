const ADDRESS_RE = /^(?:tice|ice)1[0-9a-z]{58}$/;
const MAX_BATCH_RECIPIENTS = 256;
const MAX_U128 = (1n << 128n) - 1n;

/**
 * Parse an amount string into base units (BigInt) for the given decimals.
 * Rejects scientific notation, negatives, zero, or excess decimal places.
 */
export function parseAmountToUnits(raw, decimals) {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new RangeError('decimals must be an integer between 0 and 18');
  }
  const value = String(raw ?? '').trim();
  if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value)) {
    throw new Error(`Invalid amount "${value}"`);
  }
  const [whole, fraction = ''] = value.split('.');
  if (fraction.length > decimals) {
    throw new Error(`Amount "${value}" exceeds ${decimals} decimal places`);
  }
  const units = BigInt(whole + fraction.padEnd(decimals, '0'));
  if (units === 0n || units > MAX_U128) {
    throw new Error(`Amount "${value}" is out of range`);
  }
  return units;
}

/**
 * Format base units (BigInt) back into a human-readable decimal string.
 */
export function formatUnits(units, decimals) {
  const digits = BigInt(units).toString().padStart(decimals + 1, '0');
  if (decimals === 0) return digits;
  return (digits.slice(0, -decimals) + '.' + digits.slice(-decimals)).replace(/\.?0+$/, '');
}

/**
 * Validate a Seedbed batch distribution CSV (address,amount per line).
 * Enforces IceRoot's 256-recipient limit, address format, uniqueness, and decimal precision.
 */
export function validateSeedbedCsv(csvText, { decimals = 18, expectedPrefix = 'tice' } = {}) {
  const errors = [];
  const warnings = [];
  const seen = new Map();
  const entries = [];
  let totalUnits = 0n;

  const lines = String(csvText ?? '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (entries.length === 0 && /^address\s*,/i.test(trimmed)) continue;

    const parts = trimmed.split(',').map((p) => p.trim());
    if (parts.length !== 2) {
      errors.push(`Line ${lineNum}: expected "address,amount", got ${parts.length} columns`);
      continue;
    }

    const [address, amountStr] = parts;
    if (!ADDRESS_RE.test(address)) {
      errors.push(`Line ${lineNum}: invalid IceRoot address "${address}"`);
      continue;
    }
    if (expectedPrefix && !address.startsWith(expectedPrefix + '1')) {
      warnings.push(`Line ${lineNum}: address "${address}" does not match expected prefix "${expectedPrefix}1"`);
    }

    let units;
    try {
      units = parseAmountToUnits(amountStr, decimals);
    } catch (err) {
      errors.push(`Line ${lineNum}: ${err.message}`);
      continue;
    }

    if (seen.has(address)) {
      errors.push(`Line ${lineNum}: duplicate recipient "${address}" (first seen on line ${seen.get(address)})`);
      continue;
    }

    seen.set(address, lineNum);
    totalUnits += units;
    entries.push({ line: lineNum, address, amount: amountStr, units });
  }

  if (entries.length === 0 && errors.length === 0) {
    errors.push('CSV contains no distribution rows');
  }
  if (entries.length > MAX_BATCH_RECIPIENTS) {
    errors.push(`Recipient count (${entries.length}) exceeds IceRoot batch limit of ${MAX_BATCH_RECIPIENTS}`);
  }

  return {
    valid: errors.length === 0,
    recipientCount: entries.length,
    totalUnits: totalUnits.toString(),
    totalFormatted: formatUnits(totalUnits, decimals),
    errors,
    warnings,
    entries,
  };
}
