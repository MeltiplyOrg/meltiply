export class DurableObject<Env = unknown> {
  protected readonly ctx: DurableObjectState;
  protected readonly env: Env;

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
}

export const tracing = {
  getCurrentContext: () => undefined,
  withSpan: <T>(_name: string, fn: (span: { end(): void }) => T): T => fn({ end: () => {} }),
};
