/**
 * Whether a pseudonym can be written as a DICOM Patient's Name and Patient ID: a PN component
 * group and an LO value hold at most 64 characters, without the delimiters `\`, `^` and `=` or
 * control characters, and without leading or trailing spaces (they are padding in DICOM).
 */
export function dicomPseudonym(pseudonym: string): boolean {
  return /^[^\\^=\p{Cc}]{1,64}$/u.test(pseudonym) && pseudonym.trim() === pseudonym;
}
