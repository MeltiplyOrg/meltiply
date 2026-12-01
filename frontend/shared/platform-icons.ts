const platformIconEntries = [
  ["threads", "threads"],
  ["pinterest", "pinterest"],
  ["reddit", "reddit"],
  ["telegram", "telegram"],
  ["bluesky", "bluesky"],
  ["mastodon", "mastodon"],
  ["discord", "discord"],
  ["medium", "medium"],
  ["wordpress", "wordpress"],
  ["facebook", "facebook"],
  ["instagram", "instagram"],
  ["tiktok", "tiktok"],
  ["youtube", "youtube"],
  ["twitter", "x"],
  ["x", "x"],
  ["linkedin", "linkedin"],
] as const;

export interface PlatformIconSpec {
  slug: string;
  lightSrc: string;
  darkSrc: string | null;
  invertInDark: boolean;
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
    invertInDark: slug === "x" || slug === "medium",
  };
}
