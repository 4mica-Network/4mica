export function clientIp(
  forwardedFor: string | null,
  remoteAddress: string | undefined,
  trustedHops: number
): string {
  const fallback = remoteAddress ?? 'unknown'
  if (trustedHops < 1 || forwardedFor === null) return fallback
  const hops = forwardedFor
    .split(',')
    .map((hop) => hop.trim())
    .filter((hop) => hop.length > 0)
  return hops[hops.length - trustedHops] ?? fallback
}
