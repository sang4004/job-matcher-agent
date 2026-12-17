const MAX_DEEP_ANALYSES = 4;

export async function loadAnalysisPool<T>(
  freshJobs: T[],
  includeRecent: boolean,
  readRecent: () => Promise<T[]>,
): Promise<T[]> {
  return includeRecent ? readRecent() : freshJobs;
}

/** Limit paid analysis even if a configured or model-returned list exceeds the ceiling. */
export async function screenWithinBudget<J extends { id: string }, C extends { jobId: string }>(
  jobs: J[],
  requestedLimit: number,
  screen: (pool: J[], limit: number) => Promise<C[]>,
): Promise<C[]> {
  if (jobs.length === 0) return [];
  const configured = Number.isSafeInteger(requestedLimit) && requestedLimit > 0 ? requestedLimit : MAX_DEEP_ANALYSES;
  const limit = Math.min(MAX_DEEP_ANALYSES, configured, jobs.length);
  const available = new Set(jobs.map((job) => job.id));
  const candidates = await screen(jobs, limit);
  return candidates.filter((candidate) => available.delete(candidate.jobId)).slice(0, limit);
}
