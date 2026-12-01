import { openUrl } from '@tauri-apps/plugin-opener'
import { useMemo, type MouseEvent } from 'react'
import { inTauri } from '@/lib/api'
import { renderMarkdown } from '@/lib/markdown'
import { cn } from '@/lib/utils'

/** Sanitized Markdown. A link opens in the browser rather than in the app's window. */
export function Markdown({ text, className }: { text: string; className?: string }) {
  const html = useMemo(() => renderMarkdown(text), [text])
  const onClick = (e: MouseEvent) => {
    const link = (e.target as HTMLElement).closest('a')
    if (!link) return
    e.preventDefault()
    const href = link.getAttribute('href')
    if (href && inTauri) void openUrl(href)
    else if (href) window.open(href, '_blank', 'noreferrer')
  }
  // The HTML is sanitized by renderMarkdown
  return <div className={cn('answer text-sm', className)} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
}
