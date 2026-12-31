/** "@NatGeo", "natgeo" or "https://www.instagram.com/natgeo/" → "natgeo"; null when it is not a username. */
export function instagramUsername(input: string): string | null {
  const raw = input.trim();
  const fromLink = raw.match(/instagram\.com\/([^/?#]+)/i)?.[1] ?? raw;
  const name = fromLink.replace(/^@/, '').toLowerCase();
  // Dots only ("..") would also change the request path.
  return /^[a-z0-9._]{1,30}$/.test(name) && /[a-z0-9_]/.test(name) ? name : null;
}
