// CSV injection (Prompt 36, ASVS 5.3.10): a cell a spreadsheet would run as a formula. Every CSV the server or the
// app writes passes its text cells through this, so a name typed as "=HYPERLINK(...)" opens as text.

/**
 * Whether a cell would start a formula in Excel, LibreOffice or Sheets: = + - @ (or the full-width ＝ ＋ － ＠ some
 * of them also accept), also behind leading whitespace, or a leading tab or carriage return.
 */
export function startsLikeFormula(text: string): boolean {
  return /^\s*[=+\-@\uff1d\uff0b\uff0d\uff20]|^[\t\r]/.test(text)
}
