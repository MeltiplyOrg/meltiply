export interface JobContextData {
  readonly jobId: string;
  readonly queue?: string;
  readonly requestId?: string;
  readonly source: "queue" | "scheduled" | "workflow" | "direct";
  readonly traceId: string;
  readonly workflowId?: string;
}
