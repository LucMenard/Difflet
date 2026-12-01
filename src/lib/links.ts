import { openUrl } from '@tauri-apps/plugin-opener'
import { inTauri } from './api'

/** Opens an https page in the browser, never in the app's window */
export function openLink(url: string) {
  if (!/^https:\/\//i.test(url)) return
  if (inTauri) void openUrl(url)
  else window.open(url, '_blank', 'noreferrer')
}
