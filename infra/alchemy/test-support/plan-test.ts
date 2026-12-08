import type { ScratchStack } from "@alchemy.run/test/Bun";
import * as Output from "alchemy/Output";
import type * as Effect from "effect/Effect";

export type TestPlanNode = {
  readonly action?: unknown;
  readonly downstream?: unknown;
};

export type TestPlan = {
  readonly resources: Record<string, TestPlanNode>;
  readonly bindings: Record<string, unknown>;
  readonly cycleMembers: { readonly has: (value: string) => boolean };
};

// ScratchStack.plan exposes `any` in its error channel; this test-only adapter preserves the current test services.
const planMethod = (value: unknown) => {
  if (typeof value !== "object" || value === null || !("plan" in value)) {
    throw new TypeError("expected a scratch stack with a plan method");
  }
  const plan = value.plan;
  if (typeof plan !== "function") {
    throw new TypeError("expected scratch stack plan to be a function");
  }
  return plan.bind(value) as (program: unknown) => Effect.Effect<TestPlan, never, never>;
};

export const planForTest = (stack: ScratchStack, program: unknown) => planMethod(stack)(program);

export const propsOf = (node: unknown) => {
  if (typeof node !== "object" || node === null || !("props" in node)) {
    throw new TypeError("expected an apply plan node with props");
  }
  return node.props as {
    name?: string;
    crons?: string[];
    limits?: { cpuMs?: number };
    dev?: { mode?: string };
    env?: Record<string, unknown>;
    [key: string]: unknown;
  };
};

export const resourceFqn = (value: unknown) =>
  Output.isResourceExpr(value) ? value.src.FQN : undefined;

export const wireBindingType = (node: unknown, name: string) => {
  if (typeof node !== "object" || node === null || !("bindings" in node)) return undefined;
  const bindings = (node as { bindings?: unknown }).bindings;
  if (!Array.isArray(bindings)) return undefined;
  const row = bindings.find(
    (binding) =>
      typeof binding === "object" &&
      binding !== null &&
      (binding as { sid?: unknown }).sid === name,
  );
  if (typeof row !== "object" || row === null || !("data" in row)) return undefined;
  const data = (row as { data?: unknown }).data;
  if (typeof data !== "object" || data === null || !("bindings" in data)) return undefined;
  const wireRows = (data as { bindings?: unknown }).bindings;
  if (!Array.isArray(wireRows)) return undefined;
  const wireRow = wireRows[0];
  return typeof wireRow === "object" && wireRow !== null && "type" in wireRow
    ? (wireRow as { type?: unknown }).type
    : undefined;
};
