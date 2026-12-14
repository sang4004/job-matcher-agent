export const MAX_DEEP: 3;
export const MAX_POOL: 20;
export const MAX_CALLS: number;
export function wantedUrl(value: string): string | null;
export function eligibility(text: string, applyVisible: boolean, titleVisible: boolean): "open" | "closed" | "unknown";
export function chargedUsage(items: {model: string; input: number; output: number; usageKnown: boolean}[],
  rates: Record<string, {input: number; output: number}>): {
  calls: number; input: number; output: number; estimatedUsd: number | null;
};
type Job = { id: string; url: string };
type Pick = { jobId: string };
type Detail = { score: number; decision: string };
export function coordinate<J extends Job, P extends Pick, D extends Detail>(adapters: {
  collect(): Promise<J[]>;
  screen(jobs: J[]): Promise<P[]>;
  verify(job: J): Promise<string>;
  analyze(job: J, pick: P): Promise<D>;
  draft(job: J, detail: D): Promise<string>;
}): Promise<{
  status: string;
  candidates: { job: J; verification: string; decision: string; detail: D | null }[];
  draft: { jobId: string; text: string } | null;
  failures: number;
}>;
