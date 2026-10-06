// ICC profiles (ICC.1), as JPEG (APP2) and PNG (iCCP) embed them: what "parses as an ICC profile"
// means for de-identification (review finding L3).

const ACSP = [0x61, 0x63, 0x73, 0x70];

/**
 * Whether `profile` is a well-formed ICC profile with nothing hidden in it: its declared size is
 * its length, it carries the `acsp` signature, its reserved header bytes are zero, its tag table
 * fits, every tag lies inside the profile after the table, and every byte no tag covers is zero.
 * The tags' own contents (such as the profile description) are kept as they are.
 */
export function isIccProfile(profile: Uint8Array): boolean {
  if (profile.length < 132) return false;
  const view = new DataView(profile.buffer, profile.byteOffset, profile.byteLength);
  if (view.getUint32(0) !== profile.length) return false;
  if (!ACSP.every((byte, i) => profile[36 + i] === byte)) return false;
  if (profile.subarray(100, 128).some((byte) => byte !== 0)) return false;
  const count = view.getUint32(128);
  const tableEnd = 132 + 12 * count;
  if (count > 1000 || tableEnd > profile.length) return false;
  const covered = new Uint8Array(profile.length);
  covered.fill(1, 0, tableEnd);
  for (let i = 0; i < count; i++) {
    const offset = view.getUint32(136 + 12 * i);
    const size = view.getUint32(140 + 12 * i);
    if (offset < tableEnd || offset + size > profile.length) return false;
    covered.fill(1, offset, offset + size);
  }
  return profile.every((byte, i) => covered[i] === 1 || byte === 0);
}
