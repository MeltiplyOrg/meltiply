import type { ComponentProps } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { Button } from "@meltiply/ui/button";
import { cn } from "@meltiply/ui/utils";

export function Table({
  variant = "spreadsheet",
  className,
  ...props
}: ComponentProps<"table"> & { variant?: "spreadsheet" | "directory" }) {
  return (
    <table
      data-variant={variant}
      className={cn(
        "group/table w-full table-fixed border-separate border-spacing-0 text-(length:--font-size-control)",
        variant === "spreadsheet" && "[&_th]:border-r [&_td]:border-r [&_td]:border-line-soft",
        className,
      )}
      {...props}
    />
  );
}

export function TableHeader(props: ComponentProps<"thead">) {
  return <thead {...props} />;
}

export function TableBody(props: ComponentProps<"tbody">) {
  return <tbody {...props} />;
}

export function TableRow({ className, ...props }: ComponentProps<"tr">) {
  return (
    <tr
      className={cn("group/row hover:bg-hover data-[selected=true]:bg-accent-tint", className)}
      {...props}
    />
  );
}

export function TableHead({ className, ...props }: ComponentProps<"th">) {
  return (
    <th
      scope="col"
      className={cn(
        "sticky top-0 z-10 h-8 border-b border-line bg-surface px-2 text-left text-xs font-medium text-ink-3 first:pl-4 sm:first:pl-6 group-data-[variant=directory]/table:h-10 group-data-[variant=directory]/table:border-t",
        className,
      )}
      {...props}
    />
  );
}

export function SortableTableHead({
  children,
  sorted = false,
  align = "left",
  className,
  buttonClassName,
  onSort,
  "aria-label": ariaLabel,
  ...props
}: Omit<ComponentProps<"th">, "onClick"> & {
  sorted?: false | "ascending" | "descending";
  align?: "left" | "right";
  buttonClassName?: string;
  onSort: () => void;
}) {
  const Icon = sorted === "ascending" ? ArrowUp : sorted === "descending" ? ArrowDown : ArrowUpDown;
  return (
    <TableHead
      aria-sort={sorted === false ? "none" : sorted}
      className={cn(
        "whitespace-nowrap pointer-coarse:h-11",
        align === "right" && "text-right",
        className,
      )}
      {...props}
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onSort}
        aria-label={ariaLabel}
        className={cn(
          "h-6 gap-1 whitespace-nowrap px-1 text-xs font-medium text-ink-3 hover:text-ink pointer-coarse:min-h-11",
          align === "left" ? "-ml-1 justify-start" : "-mr-1 ml-auto",
          sorted !== false && "text-ink",
          buttonClassName,
        )}
      >
        {children}
        <Icon
          className={cn("size-3 shrink-0", sorted === false && "opacity-60")}
          aria-hidden="true"
        />
      </Button>
    </TableHead>
  );
}

export function TableCell({ className, ...props }: ComponentProps<"td">) {
  return (
    <td
      className={cn(
        "h-10 border-b border-line-soft px-2 text-ink-2 first:pl-4 sm:first:pl-6 group-data-[variant=spreadsheet]/table:h-9 group-data-[variant=directory]/table:h-16 group-data-[variant=directory]/table:py-2.5",
        className,
      )}
      {...props}
    />
  );
}
