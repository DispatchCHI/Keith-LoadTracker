/** Strip a trailing US-style extension so it is not baked into the tel: href. */
function stripExtension(raw: string): string {
  return raw.replace(/(?:ext\.?|ex|x)\s*\d+\s*$/i, "").trim();
}

/**
 * Build a click-to-dial href from a stored roster phone.
 * Stored values are free-typed ((312)585-1111, 312-720-0844, etc.);
 * the href is always E.164 (`tel:+1XXXXXXXXXX` for US/Canada 10-digit numbers).
 * Returns null when the value is not a complete dialable number.
 */
export function phoneToTelHref(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = stripExtension(raw.replace(/\s+/g, " ").trim());
  if (!trimmed) return null;
  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  if (hasPlus) {
    if (digits.length >= 8 && digits.length <= 15) return `tel:+${digits}`;
    return null;
  }
  if (digits.length === 11 && digits.startsWith("1")) return `tel:+${digits}`;
  if (digits.length === 10) return `tel:+1${digits}`;
  return null;
}
