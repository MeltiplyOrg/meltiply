import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ListBox, ListBoxItem } from "react-aria-components";
import { Check, ChevronsUpDown, Search } from "lucide-react";
import { Button } from "@meltiply/ui/button";
import { Input } from "@meltiply/ui/input";
import { SlidingHighlight } from "@meltiply/ui/sliding-highlight";
import { useI18n } from "@/lib/i18n";

const nonAlphanumericPattern = /[^a-z0-9]/g;

const TIMEZONES = ["UTC", ...Intl.supportedValuesOf("timeZone")];

function timezoneScore(zone: string, query: string): number | null {
  const text = zone.toLowerCase().replace(nonAlphanumericPattern, "");
  const needle = query.toLowerCase().replace(nonAlphanumericPattern, "");
  if (!needle) return 0;
  const exact = text.indexOf(needle);
  if (exact >= 0) return exact;
  let cursor = 0;
  let gaps = 0;
  for (const character of needle) {
    const next = text.indexOf(character, cursor);
    if (next < 0) return null;
    gaps += next - cursor;
    cursor = next + 1;
  }
  return 100 + gaps;
}

export function QueueTimezonePicker({
  value,
  onChange,
  onOpenChange,
  disabled,
  label,
}: {
  value: string;
  onChange: (zone: string) => void;
  onOpenChange?: (open: boolean) => void;
  disabled: boolean;
  label?: string;
}) {
  const { t } = useI18n();
  const fieldLabel = label ?? t("Queue timezone");
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  useEffect(() => {
    onOpenChange?.(open);
  }, [open, onOpenChange]);
  useEffect(() => () => onOpenChange?.(false), [onOpenChange]);
  const zones = useMemo(() => [...new Set([value, ...TIMEZONES])].sort(), [value]);
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      const container = scrollRef.current;
      const selected = container?.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!container || !selected) return;
      container.scrollTop =
        selected.offsetTop - (container.clientHeight - selected.offsetHeight) / 2;
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [search]);
  const matches = useMemo(
    () =>
      zones
        .flatMap((zone) => {
          const score = timezoneScore(zone, search);
          return score === null ? [] : [{ id: zone, score }];
        })
        .sort((a, b) => a.score - b.score || a.id.localeCompare(b.id)),
    [zones, search],
  );
  function close() {
    setOpen(false);
    setSearch("");
    triggerRef.current?.focus();
  }
  return (
    <div className="grid min-w-0 gap-1.5">
      <span className="text-sm">{fieldLabel}</span>
      <Button
        ref={triggerRef}
        type="button"
        variant="outline"
        disabled={disabled}
        aria-label={`${fieldLabel}: ${value}`}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        className="min-w-0 justify-between font-normal"
        onClick={() => (open ? close() : setOpen(true))}
      >
        <span className="truncate">{value}</span>
        <ChevronsUpDown className="size-3.5 shrink-0 text-ink-3" />
      </Button>
      {open && (
        <div
          id={panelId}
          data-menu-surface=""
          data-state="open"
          className="w-full max-h-none overflow-visible p-2"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            close();
          }}
        >
          <div className="relative mb-2">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-3" />
            <Input
              autoFocus
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              aria-label={t("Search timezones…")}
              placeholder={t("Search timezones…")}
              className="pl-8"
              onKeyDown={(event) => {
                if (event.key === "Enter") event.preventDefault();
                if (event.key !== "ArrowDown") return;
                event.preventDefault();
                listRef.current?.querySelector<HTMLElement>('[role="option"]')?.focus();
              }}
            />
          </div>
          <div ref={scrollRef} className="relative h-60 overflow-y-auto overscroll-contain">
            <SlidingHighlight
              containerRef={scrollRef}
              itemSelector="[data-menu-item]"
              activeSelector=":is([data-focused], [data-hovered], [aria-selected='true'])"
              deferUntilInteraction
            />
            <ListBox
              ref={listRef}
              aria-label={fieldLabel}
              selectionMode="single"
              selectedKeys={[value]}
              items={matches}
              className="outline-none"
              onSelectionChange={(keys) => {
                if (keys === "all") return;
                const zone = keys.values().next().value;
                if (typeof zone === "string" && zones.includes(zone)) {
                  onChange(zone);
                  close();
                }
              }}
              renderEmptyState={() => (
                <p className="px-2 py-4 text-sm text-ink-3">{t("No timezones found.")}</p>
              )}
            >
              {(zone) => (
                <ListBoxItem
                  id={zone.id}
                  textValue={zone.id}
                  data-menu-item=""
                  className="cursor-default pr-8"
                >
                  <span className="truncate">{zone.id.replaceAll("_", " ")}</span>
                  <span data-menu-indicator="">
                    {zone.id === value && <Check className="size-3.5" aria-hidden="true" />}
                  </span>
                </ListBoxItem>
              )}
            </ListBox>
          </div>
        </div>
      )}
    </div>
  );
}
