import { useEffect, useState } from 'react'
import { heldSessions } from '../../record/hold.ts'
import { listUnfinished, onSessionsChanged, type SessionRecord } from '../../store/db.ts'

/** A page being reloaded may not have let go of its session yet: look once more after this. */
const LOOK_AGAIN_MS = 2000

/**
 * The sessions a closed tab, a reload or a crash cut short, newest first. Looked for once, as tok
 * opens; the ones another tab is playing are left to it.
 */
export function useUnfinished(): SessionRecord[] {
  const [sessions, setSessions] = useState<SessionRecord[]>([])
  useEffect(() => {
    let alive = true
    let timer = 0
    const look = async (again: boolean) => {
      const [found, held] = await Promise.all([listUnfinished(), heldSessions()])
      if (!alive) return
      const free = found.filter((s) => !held.includes(s.id))
      setSessions(free)
      if (again && free.length < found.length) {
        timer = window.setTimeout(() => look(false).catch(() => {}), LOOK_AGAIN_MS)
      }
    }
    // No storage: nothing was kept, and the setup screen opens all the same.
    look(true).catch(() => {})
    // Taken up, corrected or deleted since, here or in another tab.
    const stop = onSessionsChanged(() => {
      listUnfinished().then(
        (found) => {
          if (!alive) return
          setSessions((offered) =>
            offered.flatMap(({ id }) => found.find((s) => s.id === id) ?? []),
          )
        },
        () => {},
      )
    })
    return () => {
      alive = false
      window.clearTimeout(timer)
      stop()
    }
  }, [])
  return sessions
}
