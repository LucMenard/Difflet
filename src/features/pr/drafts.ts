// Adding a draft comment to your review.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type NewDraft, type PrId } from '@/lib/api'
import { prKey } from '@/lib/queries'

export function useAddDraft(id: PrId) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (draft: NewDraft) => api.draftAdd(id, draft),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['drafts', ...prKey(id)] }),
  })
}
