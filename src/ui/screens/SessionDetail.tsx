import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Film, Pencil, Trash2 } from 'lucide-react'
import { matchPoints } from '../../engine/live.ts'
import { replay } from '../../engine/scoring/index.ts'
import { sport } from '../../engine/sports.ts'
import { isPlayerCount, MAX_COUNT, rallyCount, tempo } from '../../engine/stats.ts'
import type { Rally } from '../../engine/types.ts'
import { deleteVideo } from '../../record/videoStore.ts'
import { deleteSession, getSession, updateSession, type SessionRecord } from '../../store/db.ts'
import { RallyBars } from '../components/RallyBars.tsx'
import { StorageBlocked } from '../components/StorageBlocked.tsx'
import { capital, fmtDate, fmtDuration, fmtTime, plural } from '../format.ts'
import { go } from '../router.ts'

export function SessionDetail({ id }: { id: string }) {
  const [session, setSession] = useState<SessionRecord | null | undefined>(undefined)
  const [blocked, setBlocked] = useState(false)
  // null until asked once: after "Keep it", the focus goes back to the button.
  const [confirmDelete, setConfirmDelete] = useState<boolean | null>(null)
  const [deleteFailed, setDeleteFailed] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  // The rally being corrected, and the count typed so far.
  const [editing, setEditing] = useState<{ index: number; draft: string } | null>(null)
  // The last rally deleted, as it was, and the place it had on screen, for Undo.
  const [deleted, setDeleted] = useState<{ index: number; rally: Rally } | null>(null)
  const pencils = useRef<(HTMLButtonElement | null)[]>([])

  useEffect(() => {
    getSession(id).then(
      (s) => setSession(s ?? null),
      () => setBlocked(true),
    )
  }, [id])

  if (blocked) return <StorageBlocked />
  if (session === undefined) return <main className="flex-1" />
  if (session === null) {
    return (
      <main className="safe-x safe-top mx-auto flex w-full max-w-xl flex-1 flex-col justify-center gap-3">
        <h1 className="figures text-4xl font-extrabold">This session is gone</h1>
        <p className="text-chalk-dim">It was deleted, or it belongs to another device.</p>
        <a href="#/history" className="font-semibold text-chalk">
          Back to history
        </a>
      </main>
    )
  }

  const preset = sport(session.sportId)
  const counts = session.rallies.map((r) => rallyCount(r, preset.soundsPerHit))
  const hitRallies = session.rallies.filter((r) => r.hits.length > 0)
  const best = Math.max(0, ...counts)
  const total = counts.reduce((a, b) => a + b, 0)
  const films = session.videos ?? []
  // Nothing of it was saved: there is nothing to watch.
  const watchable = films.some((v) => v.bytes > 0 || !v.incomplete)
  const span =
    (session.endedAt ?? session.rallies.at(-1)?.endedAt ?? session.startedAt) - session.startedAt
  const match =
    session.match && preset.scoring
      ? replay(session.match.rules, matchPoints(session.rallies), session.match.firstServer)
      : null

  // Detection is experimental: the player has the last word on every rally.
  // Applied to the session as stored now: another tab may have corrected it too.
  const keep = async (change: (rallies: Rally[]) => Rally[]) => {
    let next: SessionRecord | undefined
    try {
      next = await updateSession(id, (s) => ({ ...s, rallies: change(s.rallies) }))
    } catch {
      // Storage refused (full: it is shared with every app of this site): nothing changed.
      setSaveFailed(true)
      return false
    }
    setSaveFailed(false)
    setSession(next ?? null)
    setEditing(null)
    setDeleted(null)
    return true
  }
  const stopEditing = (index: number) => {
    setEditing(null)
    pencils.current[index]?.focus()
  }
  /** Where the rally shown at `index` is now: another tab may have deleted one before it. */
  const placeOf = (all: Rally[], index: number) => {
    const at = session.rallies[index]?.startedAt
    return all[index]?.startedAt === at ? index : all.findIndex((r) => r.startedAt === at)
  }
  const correct = async (index: number, count: number) => {
    const change = (all: Rally[]) => {
      const place = placeOf(all, index)
      return all.map((r, i) => (i === place ? { ...r, count } : r))
    }
    if (await keep(change)) {
      pencils.current[index]?.focus()
    }
  }
  const removeRally = async (index: number) => {
    // The one really deleted: another tab may have corrected it, or deleted it already.
    let rally: Rally | undefined
    const without = (all: Rally[]) => {
      const place = placeOf(all, index)
      rally = all[place]
      return all.filter((_, i) => i !== place)
    }
    if ((await keep(without)) && rally) setDeleted({ index, rally })
  }
  /** Puts the rally back in its place by time: others may have gone since. */
  const undoRemove = (rally: Rally) =>
    keep((all) => {
      if (all.some((r) => r.startedAt === rally.startedAt)) return all
      const after = all.findIndex((r) => r.startedAt > rally.startedAt)
      return after < 0 ? [...all, rally] : [...all.slice(0, after), rally, ...all.slice(after)]
    })

  const remove = async () => {
    try {
      // No longer there: another tab deleted it, or goes on with it under another id, films included.
      const there = await getSession(session.id)
      if (there) {
        // The session first: if that fails, its videos are still there.
        await deleteSession(session.id)
        await Promise.all((there.videos ?? []).map(deleteVideo))
      }
    } catch {
      setDeleteFailed(true)
      return
    }
    go('/history')
  }

  return (
    <main className="safe-x safe-top mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 pb-6">
      <header className="flex items-center gap-2 pt-1">
        <a
          href="#/history"
          aria-label="Back to history"
          className="grid size-11 place-items-center rounded-lg text-chalk-dim hover:text-chalk"
        >
          <ArrowLeft size={24} aria-hidden="true" />
        </a>
        <div className="flex-1">
          <h1 className="figures text-4xl font-extrabold">{preset.name}</h1>
          <p className="text-sm text-chalk-dim">
            {fmtDate(session.startedAt)} · {fmtTime(session.startedAt)} · {fmtDuration(span)}
          </p>
        </div>
      </header>

      {match && session.match && (
        <section aria-label="Final score" className="flex flex-col gap-1">
          <p className="figures flex items-baseline gap-4 text-6xl font-extrabold">
            <span className="text-side-a">{match.setsWon.A}</span>
            <span className="text-3xl text-chalk-faint">–</span>
            <span className="text-side-b">{match.setsWon.B}</span>
          </p>
          <p className="text-lg">
            <bdi className="text-side-a">{session.match.names.A}</bdi> vs{' '}
            <bdi className="text-side-b">{session.match.names.B}</bdi>
            {match.winner ? ` · ${session.match.names[match.winner]} won` : ' · unfinished'}
          </p>
          {match.sets.length > 0 && (
            <p className="figures text-2xl text-chalk-dim">
              {match.sets.map((s) => `${s.A}–${s.B}`).join('   ')}
            </p>
          )}
        </section>
      )}

      {saveFailed && (
        <p role="alert" className="rounded-xl bg-side-b px-4 py-2 font-semibold text-slate">
          Could not save to this phone. Storage may be full.
        </p>
      )}

      <p className="text-lg text-chalk-dim">
        <strong className="figures text-3xl font-extrabold text-best">{best}</strong> best ·{' '}
        <strong className="figures text-2xl font-semibold text-chalk">{counts.length}</strong>{' '}
        {plural(counts.length, 'rally', 'rallies')} ·{' '}
        <strong className="figures text-2xl font-semibold text-chalk">{total}</strong> {preset.unit}{' '}
        in all
      </p>

      {films.some((v) => v.incomplete) && (
        <p className="font-semibold text-side-b">
          {watchable ? 'The end of the film' : 'The film'} could not be saved. Storage may be full.
        </p>
      )}
      {watchable ? (
        <a
          href={`#/replay/${encodeURIComponent(session.id)}`}
          className="flex min-h-12 items-center gap-2 self-start rounded-xl bg-chalk px-4 font-semibold text-slate no-underline"
        >
          <Film size={20} aria-hidden="true" /> Watch the replay
        </a>
      ) : null}

      {hitRallies.length > 0 && <RallyBars counts={counts} label="Each rally, in order" />}

      <section aria-labelledby="rallies-h" className="flex flex-col gap-2">
        <h2 id="rallies-h" className="text-sm font-semibold text-chalk-dim">
          Rallies
        </h2>
        {deleted && (
          <output className="flex items-center gap-3 rounded-lg bg-slate-2 px-3">
            <span className="flex-1">Rally {deleted.index + 1} deleted.</span>
            <button
              type="button"
              autoFocus
              onClick={() => void undoRemove(deleted.rally)}
              className="min-h-11 font-semibold text-chalk underline underline-offset-4"
            >
              Undo
            </button>
          </output>
        )}
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-rule text-xs text-chalk-dim">
              <th scope="col" className="py-2 pr-2 font-semibold">
                #
              </th>
              <th scope="col" className="py-2 pr-2 text-right font-semibold">
                {capital(preset.unit)}
              </th>
              <th scope="col" className="py-2 pr-2 text-right font-semibold">
                Length
              </th>
              <th scope="col" className="py-2 pr-2 text-right font-semibold">
                Per min
              </th>
              {match && (
                <th scope="col" className="py-2 text-right font-semibold">
                  Point
                </th>
              )}
              <th scope="col" className="w-11">
                <span className="sr-only">Correct</span>
              </th>
            </tr>
          </thead>
          <tbody className="figures text-xl">
            {session.rallies.map((r, i) => {
              const pace = tempo(r, preset.soundsPerHit)
              const columns = match ? 6 : 5
              return [
                <tr key={r.startedAt} className="border-b border-rule">
                  <td className="py-2 pr-2 text-chalk-dim">{i + 1}</td>
                  <td
                    className={`pr-2 text-right font-extrabold ${counts[i] === best && best > 0 ? 'text-best' : ''}`}
                  >
                    {counts[i]}
                  </td>
                  <td className="pr-2 text-right text-chalk-dim">
                    {fmtDuration(r.endedAt - r.startedAt)}
                  </td>
                  <td className="pr-2 text-right text-chalk-dim">
                    {pace ? Math.round(pace) : '—'}
                  </td>
                  {match && session.match && (
                    <td
                      className={`text-right ${r.winner === 'A' ? 'text-side-a' : r.winner === 'B' ? 'text-side-b' : 'text-chalk-faint'}`}
                    >
                      {r.winner ? session.match.names[r.winner] : '—'}
                    </td>
                  )}
                  <td className="text-right">
                    <button
                      ref={(el) => {
                        pencils.current[i] = el
                      }}
                      type="button"
                      onClick={() => setEditing({ index: i, draft: String(counts[i]) })}
                      aria-label={`Correct rally ${i + 1}`}
                      className="grid size-11 place-items-center rounded-lg text-chalk-dim hover:text-chalk"
                    >
                      <Pencil size={18} aria-hidden="true" />
                    </button>
                  </td>
                </tr>,
                editing?.index === i && (
                  <tr key={`${r.startedAt}-edit`} className="border-b border-rule bg-slate-2">
                    <td colSpan={columns} className="py-2">
                      <form
                        className="flex flex-wrap items-center gap-2 font-sans text-base"
                        onSubmit={(e) => {
                          e.preventDefault()
                          // Number, not parseInt: "1e3" is a thousand, not 1.
                          const n = Number(editing.draft)
                          if (editing.draft && isPlayerCount(n)) {
                            void correct(i, n)
                          }
                        }}
                      >
                        <input
                          type="number"
                          min={0}
                          max={MAX_COUNT}
                          required
                          autoFocus
                          inputMode="numeric"
                          value={editing.draft}
                          onChange={(e) => setEditing({ index: i, draft: e.target.value })}
                          aria-label={`${capital(preset.unit)} in rally ${i + 1}`}
                          className="figures min-h-11 w-24 rounded-lg border border-rule bg-slate px-3 text-right text-xl text-chalk"
                        />
                        <button
                          type="submit"
                          className="min-h-11 rounded-lg bg-chalk px-4 font-semibold text-slate"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => stopEditing(i)}
                          className="min-h-11 rounded-lg px-3 font-semibold text-chalk-dim hover:text-chalk"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => void removeRally(i)}
                          className="ml-auto min-h-11 rounded-lg px-3 font-semibold text-chalk-dim hover:text-side-b"
                        >
                          Delete rally
                        </button>
                      </form>
                    </td>
                  </tr>
                ),
              ]
            })}
          </tbody>
        </table>
      </section>

      {deleteFailed && (
        <p role="alert" className="rounded-xl bg-side-b px-4 py-2 font-semibold text-slate">
          Could not delete this session. Reload, then try again.
        </p>
      )}
      <div className="mt-auto flex justify-end gap-2 pt-4">
        {confirmDelete ? (
          <>
            <button
              type="button"
              autoFocus
              onClick={() => setConfirmDelete(false)}
              className="min-h-11 rounded-lg px-4 font-semibold text-chalk-dim"
            >
              Keep it
            </button>
            <button
              type="button"
              onClick={() => void remove()}
              className="min-h-11 rounded-lg bg-side-b px-4 font-semibold text-slate"
            >
              Delete for good
            </button>
          </>
        ) : (
          <button
            type="button"
            autoFocus={confirmDelete === false}
            onClick={() => setConfirmDelete(true)}
            className="flex min-h-11 items-center gap-2 rounded-lg px-4 font-semibold text-chalk-dim hover:text-side-b"
          >
            <Trash2 size={18} aria-hidden="true" /> Delete session
          </button>
        )}
      </div>
    </main>
  )
}
