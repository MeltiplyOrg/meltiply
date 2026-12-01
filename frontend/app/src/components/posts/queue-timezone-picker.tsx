import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronsUpDown, Search } from "lucide-react";
import { Button } from "@meltiply/ui/button";
import { Input } from "@meltiply/ui/input";
import { Listbox, ListboxItem, ListboxItemIndicator } from "@meltiply/ui/listbox";
import { SlidingHighlight } from "@meltiply/ui/sliding-highlight";
import { useI18n } from "@/lib/i18n";

const nonAlphanumericPattern = /[^a-z0-9]/g;

interface TimezoneEntry {
  id: string;
  label: string;
  normalized: string;
}

function normalizeQuery(value: string): string {
  return value.toLowerCase().replace(nonAlphanumericPattern, "");
}

function toTimezoneEntry(id: string): TimezoneEntry {
  return {
    id,
    label: id.replaceAll("_", " "),
    normalized: normalizeQuery(id),
  };
}

const BASE_TIMEZONES: readonly TimezoneEntry[] = [
  ...new Set(["UTC", ...Intl.supportedValuesOf("timeZone")]),
]
  .sort((a, b) => a.localeCompare(b))
  .map(toTimezoneEntry);

const BASE_TIMEZONE_SET = new Set(BASE_TIMEZONES.map((entry) => entry.id));

function timezoneScore(normalized: string, needle: string): number | null {
  const exact = normalized.indexOf(needle);
  if (exact >= 0) return exact;
  let cursor = 0;
  let gaps = 0;
  for (const character of needle) {
    const next = normalized.indexOf(character, cursor);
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
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  useEffect(() => {
    onOpenChange?.(open);
  }, [open, onOpenChange]);
  useEffect(() => () => onOpenChange?.(false), [onOpenChange]);
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      const panel = panelRef.current;
      const trigger = triggerRef.current;
      if (
        !panel ||
        !(event.target instanceof Node) ||
        (!panel.contains(event.target) && !trigger?.contains(event.target))
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      setSearch("");
      triggerRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open]);
  const zones = useMemo(
    () =>
      BASE_TIMEZONE_SET.has(value)
        ? BASE_TIMEZONES
        : [...BASE_TIMEZONES, toTimezoneEntry(value)].sort((a, b) => a.id.localeCompare(b.id)),
    [value],
  );
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      const container = listRef.current;
      const selected = container?.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!container || !selected) return;
      container.scrollTop =
        selected.offsetTop - (container.clientHeight - selected.offsetHeight) / 2;
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [search]);
  const matches = useMemo(() => {
    const needle = normalizeQuery(search);
    if (!needle) return zones;
    const scored: { entry: TimezoneEntry; score: number }[] = [];
    for (const entry of zones) {
      const score = timezoneScore(entry.normalized, needle);
      if (score !== null) scored.push({ entry, score });
    }
    scored.sort((a, b) => a.score - b.score);
    return scored.map((item) => item.entry);
  }, [zones, search]);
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
          ref={panelRef}
          id={panelId}
          data-menu-surface=""
          data-state="open"
          className="w-full max-h-none overflow-visible p-2"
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
          <div className="relative overflow-hidden">
            {matches.length === 0 ? (
              <p className="px-2 py-4 text-sm text-ink-3">{t("No timezones found.")}</p>
            ) : (
              <>
                <SlidingHighlight
                  containerRef={listRef}
                  itemSelector="[data-menu-item]"
                  activeSelector="[data-highlighted], [aria-selected='true']"
                  deferUntilInteraction
                />
                <Listbox
                  ref={listRef}
                  aria-label={fieldLabel}
                  activation="manual"
                  value={value}
                  className="h-60 overflow-y-auto overscroll-contain outline-none"
                  onValueChange={(zone) => {
                    if (zone && (zone === value || BASE_TIMEZONE_SET.has(zone))) {
                      onChange(zone);
                      close();
                    }
                  }}
                >
                  {matches.map((zone) => (
                    <ListboxItem key={zone.id} value={zone.id} label={zone.id}>
                      <span className="truncate">{zone.label}</span>
                      <ListboxItemIndicator>
                        <Check className="size-3.5" aria-hidden="true" />
                      </ListboxItemIndicator>
                    </ListboxItem>
                  ))}
                </Listbox>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
