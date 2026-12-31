// Enrollment/reset only. Count Unicode code points; never transform the input.
export function validNewPassword(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  let points = 0;
  let bytes = 0;
  for (const character of value) {
    const point = character.codePointAt(0)!;
    if (point >= 0xd800 && point <= 0xdfff) return false;
    points++;
    bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    if (points > 64 || bytes > 72) return false;
  }
  return points >= 8;
}
