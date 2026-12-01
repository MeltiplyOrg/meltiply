import * as React from "react";
import {
  createPopoverController,
  Popover as PopoverRoot,
  PopoverContent as PopoverContentPrimitive,
  PopoverTrigger as PopoverTriggerPrimitive,
  type PopoverController,
} from "@ui-sdk/react/popover";
import { cn } from "@meltiply/ui/utils";
import { useLegacyDialogEscapeBridge } from "../primitives/legacy-dialog-escape";
import { useForwardedRef } from "../primitives/use-forwarded-ref";

const PopoverControllerContext = React.createContext<PopoverController | null>(null);

type PopoverRootProps = React.ComponentPropsWithoutRef<typeof PopoverRoot>;

export interface PopoverProps extends Omit<PopoverRootProps, "onOpenChange"> {
  onOpenChange?: (open: boolean) => void;
}

export function Popover({ onOpenChange, controller, children, ...props }: PopoverProps) {
  const [fallbackController] = React.useState(() => createPopoverController());
  const activeController = controller ?? fallbackController;
  return (
    <PopoverControllerContext.Provider value={activeController}>
      <PopoverRoot
        controller={activeController}
        onOpenChange={onOpenChange ? (open) => onOpenChange(open) : undefined}
        {...props}
      >
        {children}
      </PopoverRoot>
    </PopoverControllerContext.Provider>
  );
}

type PopoverTriggerProps = Omit<
  React.ComponentPropsWithoutRef<typeof PopoverTriggerPrimitive>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
  asChild?: boolean;
};

export const PopoverTrigger = React.forwardRef<HTMLButtonElement, PopoverTriggerProps>(
  ({ asChild = false, children, render, ...props }, ref) => {
    if (asChild && React.isValidElement(children)) {
      return <PopoverTriggerPrimitive ref={ref} render={children} {...props} />;
    }
    return (
      <PopoverTriggerPrimitive ref={ref} render={render} {...props}>
        {children}
      </PopoverTriggerPrimitive>
    );
  },
);
PopoverTrigger.displayName = "PopoverTrigger";

type PopoverContentProps = Omit<
  React.ComponentPropsWithoutRef<typeof PopoverContentPrimitive>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
};

export const PopoverContent = React.forwardRef<HTMLDivElement, PopoverContentProps>(
  ({ className, sideOffset = 6, collisionPadding = 16, ...props }, ref) => {
    const [contentRef, setRefs] = useForwardedRef(ref);
    const controller = React.useContext(PopoverControllerContext);
    useLegacyDialogEscapeBridge(contentRef, controller);
    return (
      <PopoverContentPrimitive
        ref={setRefs}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        render={(contentProps, state) => (
          <div {...contentProps} data-state={state.open ? "open" : "closed"} />
        )}
        data-menu-surface=""
        className={cn("z-50 max-w-[calc(100vw-2rem)]", className)}
        {...props}
      />
    );
  },
);
PopoverContent.displayName = "PopoverContent";
