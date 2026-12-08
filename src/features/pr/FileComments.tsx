// Comments on a whole file: yours not sent yet, and the box to write one.
import { useState } from 'react'
import type { Draft, PrId } from '@/lib/api'
import { Composer, PendingComment } from './DiffView'
import { useAddDraft } from './drafts'

/**
 * Under a file's header: your comments on the whole file, and the box to add one when `composing`. They go with your
 * review: on GitHub each is posted on its own right after it, on GitLab as a discussion on the file.
 */
export function FileComments({ id, path, drafts, composing, onClose }: { id: PrId; path: string; drafts: Draft[]; composing: boolean; onClose: () => void }) {
  const add = useAddDraft(id)
  const [text, setText] = useState('')
  const mine = drafts.filter((d) => d.path === path && !d.line)
  if (!composing && mine.length === 0) return null
  return (
    <div className="flex flex-col gap-2 border-b px-3 py-2 font-sans">
      {mine.map((d) => (
        <PendingComment key={d.id} id={id} draft={d} />
      ))}
      {composing && (
        <Composer
          label={`Comment on the whole of ${path}`}
          text={text}
          setText={setText}
          suggestion={null}
          canComment
          canAsk={false}
          busy={add.isPending}
          error={add.error}
          onAdd={() =>
            add.mutate(
              { path, line: null, body: text.trim(), finding: null },
              {
                onSuccess: () => {
                  setText('')
                  onClose()
                },
              },
            )
          }
          onAsk={() => {}}
          onCancel={onClose}
        />
      )}
    </div>
  )
}
