// Whether Fix is offered on the pull request shown, for the cards that carry its button (a finding, a thread).
import { createContext, useContext } from 'react'
import type { Fix, PrDetail } from '@/lib/api'

export interface FixOffer {
  pr: PrDetail
  /** Sprocket's workflow that Fix starts */
  workflow: string
  /** Why a fix can't be asked now; the button is then off and says so */
  off: string | undefined
  /** The fix going on or waiting on this pull request */
  fix: Fix | null
}

/** None where Fix isn't offered: no Sprocket, or no workflow of its that runs what is asked on a pull request */
export const FixContext = createContext<FixOffer | null>(null)

export function useFixOffer(): FixOffer | null {
  return useContext(FixContext)
}
