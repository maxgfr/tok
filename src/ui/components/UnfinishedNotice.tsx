import { useState } from 'react'
import { sport } from '../../engine/sports.ts'
import { heldSessions } from '../../record/hold.ts'
import { primeAudio, primeMotion } from '../../sensors/prime.ts'
import { takeUnfinished, type SessionRecord } from '../../store/db.ts'
import { fmtDate, fmtTime, plural } from '../format.ts'
import { go } from '../router.ts'

interface Props {
  session: SessionRecord
  /** The session to go on with, now this tab's alone. */
  onResume: (session: SessionRecord) => void
  /** Deleted: whoever shows Undo now looks after it. */
  onThrownAway: (session: SessionRecord) => void
}

/** Ended when it was last played, not when it was found again. */
function closed({ live: _live, ...session }: SessionRecord): SessionRecord {
  return { ...session, endedAt: session.rallies.at(-1)?.endedAt ?? session.startedAt }
}

/**
 * Its last film was cut short with it, and does not say when it ended: the
 * rallies played from now on are not in it.
 */
function withFilmEnded(session: SessionRecord): SessionRecord {
  const film = session.videos?.at(-1)
  if (!film || film.endedAt !== undefined) return session
  const endedAt = Math.max(film.startedAt, session.rallies.at(-1)?.endedAt ?? 0)
  return { ...session, videos: [...session.videos!.slice(0, -1), { ...film, endedAt }] }
}

/** A session was cut short: go on with it, end it as it stands, or delete it. */
export function UnfinishedNotice({ session, onResume, onThrownAway }: Props) {
  const [problem, setProblem] = useState<'failed' | 'elsewhere' | null>(null)
  const n = session.rallies.length
  /** Another tab may have been faster: what it took is no longer ours to change. */
  const take = async (
    change: (session: SessionRecord) => SessionRecord | undefined,
    then: (taken: SessionRecord) => void,
  ) => {
    try {
      const held = await heldSessions()
      const taken = held.includes(session.id) ? undefined : await takeUnfinished(session.id, change)
      if (taken) then(taken)
      else setProblem('elsewhere')
    } catch {
      setProblem('failed')
    }
  }
  const resume = () => {
    // Inside the tap: iOS only starts audio and motion from a user gesture.
    primeAudio()
    if (session.live?.input === 'auto') void primeMotion()
    // Under a new id: a tab that still has the old one can no longer write over this session, and
    // the films to come do not take the names of those already made.
    void take((s) => ({ ...withFilmEnded(s), id: crypto.randomUUID() }), onResume)
  }
  const end = () => void take(closed, ({ id }) => go(`/history/${encodeURIComponent(id)}`))
  const discard = () =>
    void take(
      () => undefined,
      (taken) => onThrownAway(closed(taken)),
    )
  return (
    <section
      className="safe-x border-t border-rule bg-slate-2 py-2"
      aria-label="Unfinished session"
    >
      <div className="mx-auto flex max-w-xl flex-wrap items-center gap-x-3 gap-y-1">
        <output className="min-w-48 flex-1 text-sm">
          {problem === 'failed'
            ? 'Could not save to this phone. Storage may be full.'
            : problem === 'elsewhere'
              ? 'This session is open in another tab.'
              : `Unfinished session: ${sport(session.sportId).name}, ${fmtDate(session.startedAt)}, ${fmtTime(session.startedAt)}, ${n} ${plural(n, 'rally', 'rallies')}.`}
        </output>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={discard}
            className="min-h-11 rounded-lg px-3 text-sm font-semibold text-chalk-dim hover:text-side-b"
          >
            Delete
          </button>
          <button
            type="button"
            onClick={end}
            className="min-h-11 rounded-lg px-3 text-sm font-semibold text-chalk-dim hover:text-chalk"
          >
            End
          </button>
          <button
            type="button"
            onClick={resume}
            className="min-h-11 rounded-lg bg-chalk px-4 text-sm font-semibold text-slate"
          >
            Keep playing
          </button>
        </div>
      </div>
    </section>
  )
}
