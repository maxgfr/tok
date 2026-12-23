import { useEffect, useRef, useState } from 'react'
import { Download, Upload } from 'lucide-react'
import {
  canUndoImport,
  clearAll,
  exportAll,
  importAll,
  requestPersistence,
  storageEstimate,
  undoImport,
} from '../../store/db.ts'
import { clearVideos } from '../../record/videoStore.ts'
import { canSpeak } from '../../device/speech.ts'
import { MicPicker } from '../components/MicPicker.tsx'
import { SportSettings } from '../components/SportSettings.tsx'
import { Toggle } from '../components/Toggle.tsx'
import { loadCoach, saveCoach, type CoachSettings } from '../coach.ts'
import { fmtBytes, localDay, plural } from '../format.ts'
import { download } from '../download.ts'
import { loadMicDevice, saveMicDevice } from '../micDevice.ts'

export function Settings() {
  const [estimate, setEstimate] = useState<{ usage: number; quota: number } | null>(null)
  const [persisted, setPersisted] = useState<boolean | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [undoable, setUndoable] = useState(canUndoImport)
  // null until asked once: after "Keep everything", the focus goes back to the button.
  const [confirmWipe, setConfirmWipe] = useState<boolean | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [coach, setCoach] = useState<CoachSettings | null>(null)
  const [voiceAvailable, setVoiceAvailable] = useState(canSpeak)
  const [mic, setMic] = useState('')
  // Bumped by "Delete everything", Import and its Undo: every setting on screen is read again.
  const [wiped, setWiped] = useState(0)
  useEffect(() => {
    void loadMicDevice().then(setMic)
  }, [wiped])
  useEffect(() => {
    // Voices arrive asynchronously in some browsers.
    const synth = globalThis.speechSynthesis
    if (!synth?.addEventListener) return
    const update = () => setVoiceAvailable(canSpeak())
    synth.addEventListener('voiceschanged', update)
    return () => synth.removeEventListener('voiceschanged', update)
  }, [])

  useEffect(() => {
    void loadCoach().then(setCoach)
  }, [wiped])

  const updateCoach = (patch: Partial<CoachSettings>) => {
    if (!coach) return
    setCoach({ ...coach, ...patch })
    void saveCoach(patch)
  }

  const refresh = () => {
    void storageEstimate().then(setEstimate)
    void navigator.storage?.persisted?.().then(setPersisted)
  }
  useEffect(refresh, [])

  const say = (text: string) => {
    setFailed(null)
    setMessage(text)
  }
  const sayFailed = (text: string) => {
    setMessage(null)
    setFailed(text)
  }

  const doExport = async () => {
    try {
      const data = await exportAll()
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      download(blob, `tok-backup-${localDay(new Date())}.json`)
      say(
        `Saved ${data.sessions.length} ${plural(data.sessions.length, 'session', 'sessions')} to a file.`,
      )
    } catch {
      sayFailed('tok could not read its storage, so nothing was saved to a file.')
    }
  }

  const doImport = async (file: File) => {
    try {
      const { sessions, skipped, replaced, countsDropped, settingsSkipped } = await importAll(
        JSON.parse(await file.text()),
      )
      say(
        [
          `Restored ${sessions} ${plural(sessions, 'session', 'sessions')}.`,
          replaced &&
            `${replaced} of them ${plural(replaced, 'was', 'were')} different here and got replaced.`,
          skipped && `Skipped ${skipped} this version cannot read.`,
          countsDropped &&
            `Left out ${countsDropped} corrected ${plural(countsDropped, 'count', 'counts')} no rally can reach.`,
          settingsSkipped &&
            `Left out ${settingsSkipped} ${plural(settingsSkipped, 'setting', 'settings')} it cannot use.`,
        ]
          .filter(Boolean)
          .join(' '),
      )
      setUndoable(true)
      setWiped((n) => n + 1)
      refresh()
    } catch (error) {
      sayFailed(
        error instanceof SyntaxError
          ? 'That file is not valid JSON.'
          : error instanceof DOMException
            ? 'Could not save to this phone, so nothing was imported. Storage may be full.'
            : (error as Error).message,
      )
    }
  }

  const takeBackImport = async () => {
    let changedSince: number
    try {
      changedSince = await undoImport()
    } catch {
      sayFailed('Could not save to this phone. Storage may be full.')
      return
    }
    setUndoable(false)
    setWiped((n) => n + 1)
    say(
      changedSince
        ? `Import undone, except for ${changedSince} ${plural(changedSince, 'session or setting', 'sessions or settings')} you changed since.`
        : 'Import undone. Everything is as it was before.',
    )
    refresh()
  }

  const wipe = async () => {
    try {
      // Videos first: the sessions say which recordings are this app's.
      await clearVideos()
      await clearAll()
    } catch {
      sayFailed('Could not delete everything. Reload, then try again.')
      return
    }
    setUndoable(false)
    setWiped((n) => n + 1)
    setConfirmWipe(false)
    say('Everything is wiped. Fresh board.')
    refresh()
  }

  const share = estimate && estimate.quota ? estimate.usage / estimate.quota : 0

  return (
    <main className="safe-x safe-top mx-auto flex w-full max-w-xl flex-1 flex-col gap-8 pb-6">
      <h1 className="figures pt-2 text-5xl font-extrabold">Settings</h1>

      <section aria-labelledby="counting-h" className="flex flex-col gap-3">
        <h2 id="counting-h" className="text-xl font-semibold">
          Counting
        </h2>
        <Toggle
          label="Sounds"
          hint="A click for each hit, a chime when a rally ends. Auto never counts them."
          checked={coach?.sounds ?? true}
          disabled={!coach}
          onChange={(sounds) => updateCoach({ sounds })}
        />
        <MicPicker
          value={mic}
          onChange={(id) => {
            setMic(id)
            void saveMicDevice(id)
          }}
        />
      </section>

      <section aria-labelledby="sports-h" className="flex flex-col gap-3">
        <h2 id="sports-h" className="text-xl font-semibold">
          Sports
        </h2>
        <SportSettings key={wiped} />
      </section>

      <section aria-labelledby="coach-h" className="flex flex-col gap-3">
        <h2 id="coach-h" className="text-xl font-semibold">
          Coach
        </h2>
        <Toggle
          label="Call it out loud"
          hint={
            voiceAvailable
              ? 'Each rally’s count, or the score after every point.'
              : 'No on-device voice here — tok won’t use one that sends text away.'
          }
          checked={!!coach?.voice}
          disabled={!coach || !voiceAvailable}
          onChange={(voice) => updateCoach({ voice })}
        />
        <Toggle
          label="Earbuds as a clicker"
          hint="Count with your hands free. Rally: play = +1, next = end rally, previous = undo. Match: next = point A, previous = point B, play = undo. Works with most Bluetooth earbuds and remotes; a few browsers keep the buttons to themselves."
          checked={!!coach?.remote}
          disabled={!coach}
          onChange={(remote) => updateCoach({ remote })}
        />
      </section>

      <section aria-labelledby="backup-h" className="flex flex-col gap-3">
        <h2 id="backup-h" className="text-xl font-semibold">
          Backup
        </h2>
        <p className="text-chalk-dim">
          Your sessions live only on this device. Keep a copy, or move them to another phone.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => void doExport()}
            className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-chalk font-semibold text-slate"
          >
            <Download size={20} aria-hidden="true" /> Export
          </button>
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-slate-2 font-semibold"
          >
            <Upload size={20} aria-hidden="true" /> Import
          </button>
          <input
            ref={fileInput}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) void doImport(file)
              e.target.value = ''
            }}
          />
        </div>
        {message && <output className="text-best">{message}</output>}
        {failed && (
          <p role="alert" className="text-side-b">
            {failed}
          </p>
        )}
        {undoable && (
          <button
            type="button"
            onClick={() => void takeBackImport()}
            className="min-h-12 self-start rounded-xl bg-slate-2 px-4 font-semibold"
          >
            Undo the import
          </button>
        )}
      </section>

      <section aria-labelledby="storage-h" className="flex flex-col gap-3">
        <h2 id="storage-h" className="text-xl font-semibold">
          Storage
        </h2>
        {estimate ? (
          <>
            <div className="h-2 overflow-hidden rounded-full bg-slate-3" aria-hidden="true">
              <div
                className="h-full rounded-full bg-chalk"
                style={{ width: `${Math.max(1, share * 100)}%` }}
              />
            </div>
            <p className="text-chalk-dim">
              <span className="figures text-xl text-chalk">{fmtBytes(estimate.usage)}</span> used of{' '}
              {fmtBytes(estimate.quota)} available
            </p>
          </>
        ) : (
          <p className="text-chalk-dim">This browser does not report storage use.</p>
        )}
        {persisted === false && (
          <button
            type="button"
            onClick={() => void requestPersistence().then(setPersisted)}
            className="min-h-12 self-start rounded-xl bg-slate-2 px-4 font-semibold"
          >
            Protect from automatic cleanup
          </button>
        )}
        {persisted && (
          <p className="text-chalk-dim">
            Protected: the browser will not clear your sessions to free space.
          </p>
        )}
      </section>

      <section aria-labelledby="danger-h" className="flex flex-col gap-3">
        <h2 id="danger-h" className="text-xl font-semibold">
          Start over
        </h2>
        {confirmWipe ? (
          <div className="flex gap-2">
            <button
              type="button"
              autoFocus
              onClick={() => setConfirmWipe(false)}
              className="min-h-12 rounded-xl px-4 font-semibold text-chalk-dim"
            >
              Keep everything
            </button>
            <button
              type="button"
              onClick={() => void wipe()}
              className="min-h-12 rounded-xl bg-side-b px-4 font-semibold text-slate"
            >
              Delete all sessions, videos and settings
            </button>
          </div>
        ) : (
          <button
            type="button"
            autoFocus={confirmWipe === false}
            onClick={() => setConfirmWipe(true)}
            className="min-h-12 self-start rounded-xl bg-slate-2 px-4 font-semibold hover:text-side-b"
          >
            Delete everything…
          </button>
        )}
      </section>

      <footer className="mt-auto text-sm text-chalk-dim">
        tok works offline and never sends anything anywhere.{' '}
        <a
          href="https://github.com/maxgfr/tok"
          className="text-chalk underline decoration-rule underline-offset-4 hover:decoration-chalk"
        >
          Read the source
        </a>{' '}
        or{' '}
        <a
          href="about/"
          className="text-chalk underline decoration-rule underline-offset-4 hover:decoration-chalk"
        >
          read about tok
        </a>
        .
      </footer>
    </main>
  )
}
