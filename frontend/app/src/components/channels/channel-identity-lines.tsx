import { cn } from "@meltiply/ui/utils";

export interface ChannelIdentityLinesProps {
  name: string;
  platformLabel?: string;
  profileName?: string;
  usernameLabel?: string;
  idLabel?: string;
  mutedClassName?: string;
  nameClassName?: string;
  inlineMetadata?: boolean;
}

export function ChannelIdentityLines({
  name,
  platformLabel,
  profileName,
  usernameLabel,
  idLabel,
  mutedClassName = "text-ink-3",
  nameClassName,
  inlineMetadata = false,
}: ChannelIdentityLinesProps): React.ReactElement {
  if (inlineMetadata) {
    const metadata = [usernameLabel, idLabel].filter(Boolean).join(" · ");
    return (
      <div className="min-w-0 flex-1">
        <p className={cn("truncate text-sm font-semibold text-ink", nameClassName)}>{name}</p>
        {metadata && <p className={cn("break-words text-xs", mutedClassName)}>{metadata}</p>}
      </div>
    );
  }

  return (
    <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
      <span className="flex w-full min-w-0 items-baseline gap-2">
        <span className={cn("min-w-0 flex-1 truncate text-left font-medium", nameClassName)}>
          {name}
        </span>
        {platformLabel && (
          <span className={cn("shrink-0 text-(length:--font-size-micro)", mutedClassName)}>
            {platformLabel}
          </span>
        )}
      </span>
      {usernameLabel && (
        <span
          className={cn(
            "w-full whitespace-normal break-all text-left text-(length:--font-size-micro)",
            mutedClassName,
          )}
        >
          {usernameLabel}
        </span>
      )}
      {profileName && (
        <span className="text-left text-(length:--font-size-micro)">{profileName}</span>
      )}
      {idLabel && (
        <span
          className={cn(
            "w-full whitespace-normal break-all text-left font-mono text-(length:--font-size-micro)",
            mutedClassName,
          )}
        >
          {idLabel}
        </span>
      )}
    </span>
  );
}
