// What a pull request's checks (CI) say, in words and colours, wherever they show.

export const CHECKS: Record<string, { label: string; ci: string; color: string }> = {
  SUCCESS: { label: 'Passing', ci: 'CI passed', color: 'var(--ok)' },
  FAILURE: { label: 'Failing', ci: 'CI failed', color: 'var(--sev-high)' },
  ERROR: { label: 'Failing', ci: 'CI failed', color: 'var(--sev-high)' },
  PENDING: { label: 'Running', ci: 'CI running', color: 'var(--sev-medium)' },
  EXPECTED: { label: 'Waiting', ci: 'CI waiting', color: 'var(--sev-medium)' },
}
