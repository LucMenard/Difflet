// Reading a Sprocket run: its steps as they stand, and what its last agent wrote.
import type { Job, Run } from './api'

export const JOB_COLORS: Record<string, string> = {
  done: 'var(--ok)',
  running: 'var(--brand)',
  preparing: 'var(--brand)',
  queued: 'var(--muted-foreground)',
  waiting: 'var(--sev-medium)',
  failed: 'var(--sev-high)',
  interrupted: 'var(--sev-high)',
  stopped: 'var(--muted-foreground)',
}

/** Each step's latest attempt, in the order they started */
export function stepsOf(run: Run): Job[] {
  const latest = new Map<string, Job>()
  for (const job of run.jobs) if (!job.superseded && job.kind !== 'ask') latest.set(`${job.scope}${job.stepId}`, job)
  return [...latest.values()]
}

/** What the last agent step that ended wrote */
export function lastOutput(run: Run): string | null {
  const agents = stepsOf(run).filter((j) => j.kind === 'agent' && j.state === 'done' && j.output)
  return agents[agents.length - 1]?.output ?? null
}
