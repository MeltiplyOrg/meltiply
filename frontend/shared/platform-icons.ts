const platformIconEntries = [
  ["threads", "threads"],
  ["facebook", "facebook"],
  ["instagram", "instagram"],
  ["tiktok", "tiktok"],
  ["youtube", "youtube"],
] as const;

export interface PlatformIconSpec {
  slug: string;
  lightSrc: string;
  darkSrc: string | null;
}

export function resolvePlatformIconSpec(provider: string): PlatformIconSpec | null {
  const normalized = provider.toLowerCase();
  const entry = platformIconEntries.find(([matcher]) => normalized.includes(matcher));
  if (!entry) return null;
  const slug = entry[1];
  const themed = slug === "threads" || slug === "tiktok";
  return {
    slug,
    lightSrc: `/icons/platforms/${slug}${themed ? "-light" : ""}.svg`,
    darkSrc: themed ? `/icons/platforms/${slug}-dark.svg` : null,
  };
}
