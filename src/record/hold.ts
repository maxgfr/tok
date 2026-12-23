// The launch-time cleanup removes recordings no session points to. A session
// being played, or one thrown away that Undo can still bring back, may have
// such recordings: a lock held by its tab says so to the others, and goes with
// the tab, however it is closed. Locks are shared by the whole origin, so the
// name carries the app's.

import type { SessionRecord } from '../store/db.ts'

const PREFIX = 'tok-film:'

/** Keeps this session's recordings from the cleanup of any tab, until released. */
export function holdRecordings(sessionId: string): () => void {
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  // Shared: the live screen hands over to the Undo offer with both holding it.
  navigator.locks
    ?.request(`${PREFIX}${sessionId}`, { mode: 'shared' }, () => held)
    .catch(() => {
      // Refused (site data blocked): there is no recording to keep either.
    })
  return () => release()
}

/** The same, for a session no longer played: taken up again, it has films made under earlier ids. */
export function holdFilms({ id, videos = [] }: Pick<SessionRecord, 'id' | 'videos'>): () => void {
  const ids = new Set([id, ...videos.map(({ file }) => file.replace(/-\d+\.\w+$/, ''))])
  const releases = [...ids].map(holdRecordings)
  return () => {
    for (const release of releases) release()
  }
}

/** The sessions whose recordings are held, by this tab or another. */
export async function heldSessions(): Promise<string[]> {
  try {
    const locks = await navigator.locks?.query()
    return [...(locks?.held ?? []), ...(locks?.pending ?? [])].flatMap(({ name }) =>
      name?.startsWith(PREFIX) ? [name.slice(PREFIX.length)] : [],
    )
  } catch {
    return []
  }
}
