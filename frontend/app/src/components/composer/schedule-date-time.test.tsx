// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { useLayoutEffect } from "react";
import { I18nProvider, useI18n } from "@/lib/i18n";
import { SideDialog } from "@meltiply/ui/side-dialog";
import { ScheduleDateTime } from "./schedule-date-time";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

function picker(value: string, onChange: (value: string) => void) {
  return (
    <I18nProvider>
      <ScheduleDateTime value={value} onChange={onChange} />
    </I18nProvider>
  );
}

function dateName(year: number, month: number, day: number): string {
  return new Intl.DateTimeFormat("en", { dateStyle: "full" }).format(
    new Date(year, month, day, 12),
  );
}

function InGerman({ children }: { children: React.ReactNode }) {
  const { language, setLanguage } = useI18n();
  useLayoutEffect(() => setLanguage("de"), [setLanguage]);
  return language === "de" ? children : null;
}

function weekdayHeaders(): (string | null)[] {
  return screen
    .getAllByRole("columnheader", { hidden: true })
    .map((header) => header.getAttribute("aria-label"));
}

describe("ScheduleDateTime", () => {
  it("starts the English week on Sunday", () => {
    render(picker("2028-01-31T23:47", () => {}));
    fireEvent.click(screen.getByRole("button", { name: /^Date / }));
    expect(weekdayHeaders()).toEqual([
      "Sunday",
      "Monday",
      "Tuesday",
      "Wednesday",
      "Thursday",
      "Friday",
      "Saturday",
    ]);
  });

  it("starts the German week on Monday", async () => {
    render(
      <I18nProvider>
        <InGerman>
          <ScheduleDateTime value="2028-01-31T23:47" onChange={() => {}} />
        </InGerman>
      </I18nProvider>,
    );
    fireEvent.click((await screen.findAllByRole("button"))[0]);
    await screen.findByText("Januar 2028");
    expect(weekdayHeaders()).toEqual([
      "Montag",
      "Dienstag",
      "Mittwoch",
      "Donnerstag",
      "Freitag",
      "Samstag",
      "Sonntag",
    ]);
  });

  it.each(
    ["America/New_York", "America/Havana"].flatMap((zone) =>
      [
        [2, 11, "2028-03-11T02:30"],
        [2, 12, "2028-03-12T02:30"],
        [2, 13, "2028-03-13T02:30"],
        [10, 4, "2028-11-04T01:30"],
        [10, 5, "2028-11-05T01:30"],
        [10, 6, "2028-11-06T01:30"],
      ].map(([month, day, expected]) => ({
        zone,
        month: Number(month),
        day: Number(day),
        expected: String(expected),
      })),
    ),
  )("selects $expected on that calendar day in $zone", ({ zone, month, day, expected }) => {
    vi.stubEnv("TZ", zone);
    expect(new Date(2028, 0, 1).getTimezoneOffset()).not.toBe(
      new Date(2028, 6, 1).getTimezoneOffset(),
    );
    const onChange = vi.fn();
    const time = expected.slice(11);
    const view = render(picker(`2028-${expected.slice(5, 7)}-20T${time}`, onChange));
    const trigger = screen.getByRole("button", { name: /^Date / });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: dateName(2028, month, day) }));
    expect(onChange).toHaveBeenCalledWith(expected);

    view.rerender(picker(expected, onChange));
    fireEvent.click(trigger);
    expect(screen.getByRole("gridcell", { selected: true })).toHaveAttribute(
      "data-day",
      expected.slice(0, 10),
    );
  });

  it("keeps focus in the calendar when the focused date is replaced", () => {
    const onChange = vi.fn();
    const view = render(picker("2028-01-31T23:47", onChange));
    fireEvent.click(screen.getByRole("button", { name: /^Date / }));
    expect(screen.getByRole("button", { name: dateName(2028, 0, 31) })).toHaveFocus();
    view.rerender(picker("2029-06-08T14:22", onChange));
    expect(screen.getByRole("button", { name: dateName(2029, 5, 8) })).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("names calendar months in the active language", async () => {
    render(
      <I18nProvider>
        <InGerman>
          <ScheduleDateTime value="2028-01-31T23:47" onChange={() => {}} />
        </InGerman>
      </I18nProvider>,
    );
    fireEvent.click((await screen.findAllByRole("button"))[0]);
    expect(await screen.findByText("Januar 2028")).toBeInTheDocument();
  });

  it("browses into leap February without committing and preserves time when a day is chosen", async () => {
    const onChange = vi.fn();
    render(picker("2028-01-31T23:47", onChange));
    const trigger = screen.getByRole("button", { name: /^Date / });
    fireEvent.click(trigger);
    const january31 = screen.getByRole("button", { name: dateName(2028, 0, 31) });
    january31.focus();

    fireEvent.keyDown(january31, { key: "PageDown" });
    const february29 = screen.getByRole("button", { name: dateName(2028, 1, 29) });
    expect(february29).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(february29);

    expect(onChange).toHaveBeenCalledWith("2028-02-29T23:47");
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
  });

  it("edits hour and exact minute independently without moving the local date", () => {
    const onChange = vi.fn();
    const view = render(picker("2028-03-12T23:59", onChange));
    fireEvent.keyDown(screen.getByRole("spinbutton", { name: /hour/i }), { key: "ArrowUp" });
    expect(onChange).toHaveBeenLastCalledWith("2028-03-12T00:59");
    view.rerender(picker("2028-03-12T00:59", onChange));
    fireEvent.keyDown(screen.getByRole("spinbutton", { name: /minute/i }), { key: "ArrowUp" });
    expect(onChange).toHaveBeenLastCalledWith("2028-03-12T00:00");
  });

  it("starts editing hours when the time field background is clicked without changing the schedule", () => {
    const onChange = vi.fn();
    render(picker("2028-03-12T07:17", onChange));
    fireEvent.click(screen.getByRole("group", { name: "Time" }));
    expect(screen.getByRole("spinbutton", { name: /hour/i })).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("moves across the year boundary without committing until a day is chosen", () => {
    const onChange = vi.fn();
    render(picker("2028-12-31T09:26", onChange));
    fireEvent.click(screen.getByRole("button", { name: /^Date / }));
    const december31 = screen.getByRole("button", { name: dateName(2028, 11, 31) });
    december31.focus();
    fireEvent.keyDown(december31, { key: "ArrowRight" });
    const january1 = screen.getByRole("button", { name: dateName(2029, 0, 1) });
    expect(january1).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(january1);
    expect(onChange).toHaveBeenCalledWith("2029-01-01T09:26");
  });

  it("shows a recovered date after browsing without changing or focusing it", () => {
    const onChange = vi.fn();
    const view = render(picker("2028-01-31T23:47", onChange));
    fireEvent.click(screen.getByRole("button", { name: /^Date / }));
    const nextMonth = screen.getByRole("button", { name: "Next month" });
    nextMonth.focus();
    fireEvent.click(nextMonth);
    expect(onChange).not.toHaveBeenCalled();
    view.rerender(picker("2029-06-08T14:22", onChange));
    const recovered = screen.getByRole("button", { name: dateName(2029, 5, 8) });
    expect(recovered.closest("[aria-selected]")).toHaveAttribute("aria-selected", "true");
    expect(recovered).not.toHaveFocus();
    expect(screen.getByRole("spinbutton", { name: /hour/i })).toHaveAttribute(
      "aria-valuenow",
      "14",
    );
    expect(screen.getByRole("spinbutton", { name: /minute/i })).toHaveAttribute(
      "aria-valuenow",
      "22",
    );
    expect(onChange).not.toHaveBeenCalled();
  });

  it("dismisses the calendar without closing the composer or committing a schedule", async () => {
    const onChange = vi.fn();
    const onDrawerChange = vi.fn();
    render(
      <I18nProvider>
        <SideDialog open onOpenChange={onDrawerChange} title="Schedule post">
          <ScheduleDateTime value="2028-12-31T09:26" onChange={onChange} />
        </SideDialog>
      </I18nProvider>,
    );
    const trigger = screen.getByRole("button", { name: /^Date / });
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole("button", { name: dateName(2028, 11, 31) }), {
      key: "Escape",
    });
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
    expect(onDrawerChange).not.toHaveBeenCalled();
  });

  it("chooses an exact time from the clock picker without moving the local date", async () => {
    const onChange = vi.fn();
    const view = render(picker("2028-03-12T07:17", onChange));
    const clock = screen.getByRole("button", { name: "Choose time" });
    fireEvent.click(clock);
    fireEvent.click(screen.getByRole("combobox", { name: "Hour" }));
    fireEvent.click(screen.getByRole("option", { name: "14" }));
    expect(onChange).toHaveBeenLastCalledWith("2028-03-12T14:17");
    view.rerender(picker("2028-03-12T14:17", onChange));
    fireEvent.click(screen.getByRole("combobox", { name: "Minute" }));
    fireEvent.click(screen.getByRole("option", { name: "43" }));
    expect(onChange).toHaveBeenLastCalledWith("2028-03-12T14:43");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(clock).toHaveFocus());
    expect(screen.queryByRole("dialog", { name: "Choose time" })).not.toBeInTheDocument();
  });
});
