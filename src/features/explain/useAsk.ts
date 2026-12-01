// Asking an agent about an item of the pull request, from the Explain panel or from a line of the diff.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type PrId } from '@/lib/api'
import { excerpt } from '@/lib/diff'
import { agentFor, buildContext, itemKey, type Item } from '@/lib/items'
import { prKey, useSettings } from '@/lib/queries'
import { prRef, useLogin, usePr } from '@/features/pr/usePr'

/** The agent type asked about threads, files and lines when Settings names none */
export const DEFAULT_EXPLAIN_AGENT = 'code-reviewer'

function lineOf(item: Item): { path: string; line: number } | null {
  if (item.kind === 'finding' && item.finding.file && item.finding.line) return { path: item.finding.file, line: item.finding.line }
  if (item.kind === 'line') return { path: item.path, line: item.line }
  return null
}

/** The agent type an item is asked to */
export function useAgentFor(item: Item): string {
  const settings = useSettings()
  return agentFor(item, settings.data?.explainAgent ?? DEFAULT_EXPLAIN_AGENT)
}

export function useAsk(prId: PrId) {
  const state = usePr(prId)
  const settings = useSettings()
  const login = useLogin(prId.connector)
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ item, question, fromJob = null }: { item: Item; question: string; fromJob?: string | null }) => {
      const pr = state.detail.data
      if (!pr) throw new Error('The pull request is still loading')
      const at = lineOf(item)
      const rows = at ? state.diffs.get(at.path) : undefined
      return api.ask({
        item: itemKey(item),
        agentType: agentFor(item, settings.data?.explainAgent ?? DEFAULT_EXPLAIN_AGENT),
        context: buildContext(pr, item, at && rows ? excerpt(rows, at.line) : null),
        question,
        pullRequest: prRef(pr),
        fromJob,
        askedBy: login,
      })
    },
    onSuccess: (q) => {
      queryClient.setQueryData(['question', q.id], q)
      void queryClient.invalidateQueries({ queryKey: ['item-questions', ...prKey(prId)] })
    },
  })
}
