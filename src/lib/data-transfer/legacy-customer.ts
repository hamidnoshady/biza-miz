/**
 * Pure name rules for a legacy customer export.
 *
 * The source mixes Arabic yeh/kaf with their Persian forms, carries
 * zero-width marks from a copy-paste, and sometimes doubles a space. Two rows
 * that name the same person must fold to the same key, or the migration
 * creates the same customer twice. Case is preserved for display; callers that
 * compare lower-case both sides.
 */
export function legacyPartyName(value: unknown): string | null {
  const normalized = String(value ?? "")
    .normalize("NFKC")
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/ە|ہ|ۀ/g, "ه")
    .replace(/[\u200c\u200d\u200e\u200f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return normalized === "" ? null : normalized;
}

/** The display/matching form, lower-cased for a comparison key. */
export function legacyPartyNameKey(value: unknown): string | null {
  return legacyPartyName(value)?.toLowerCase() ?? null;
}
