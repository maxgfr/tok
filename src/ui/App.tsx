import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { BottomNav } from './components/BottomNav.tsx'
import { ScreenBoundary } from './components/ScreenBoundary.tsx'
import { UpdatePrompt } from './components/UpdatePrompt.tsx'
import { holdRecordings } from '../record/hold.ts'
import { saveSession } from '../store/db.ts'
import type { LiveConfig } from './config.ts'
import { plural } from './format.ts'
import { go, useRoute } from './router.ts'
import { Home } from './screens/Home.tsx'
import type { ThrownAway } from './screens/Live.tsx'

// Home opens the app; every other screen loads when first visited.
const loadLive = () => import('./screens/Live.tsx')
const Live = lazy(() => loadLive().then((m) => ({ default: m.Live })))
const History = lazy(() => import('./screens/History.tsx').then((m) => ({ default: m.History })))
const Replay = lazy(() => import('./screens/Replay.tsx').then((m) => ({ default: m.Replay })))
const SessionDetail = lazy(() =>
  import('./screens/SessionDetail.tsx').then((m) => ({ default: m.SessionDetail })),
)
const Settings = lazy(() => import('./screens/Settings.tsx').then((m) => ({ default: m.Settings })))

const Loading = () => <main className="flex-1" />

export function App() {
  const route = useRoute()
  const [config, setConfig] = useState<LiveConfig | null>(null)

  // Setting up a session: have the live screen ready by the time Start is tapped.
  useEffect(() => {
    if (route.name === 'home') void loadLive()
  }, [route.name])

  // Once the live screen is left, that session is over: Forward back onto
  // #/live must not start another one with the same setup.
  const shown = useRef(false)
  const onLive = route.name === 'live' && !!config
  useEffect(() => {
    if (onLive) shown.current = true
    else if (shown.current && route.name !== 'live') {
      shown.current = false
      setConfig(null)
    }
  }, [onLive, route.name])

  // "Don't save" sits next to End: until the setup screen is left, the session can come back.
  const [thrown, setThrown] = useState<ThrownAway | null>(null)
  const offered = useRef(false)
  useEffect(() => {
    if (!thrown) offered.current = false
    else if (route.name === 'home') offered.current = true
    else if (offered.current) {
      // Not wanted back. If tok is closed before this, the next launch clears the recordings.
      setThrown(null)
      void import('../record/videoStore.ts').then(({ deleteVideo }) =>
        Promise.all(thrown.videos.map(deleteVideo)),
      )
    }
  }, [thrown, route.name])

  // Meanwhile no other tab may clean its recordings away.
  useEffect(() => (thrown ? holdRecordings(thrown.session.id) : undefined), [thrown])

  // A reload (or a link) on the live screen goes back to setup rather than guessing.
  const lostSession = route.name === 'live' && !config
  useEffect(() => {
    if (lostSession) go('/', { replace: true })
  }, [lostSession])
  if (lostSession) return null

  if (route.name === 'live' && config) {
    return (
      <ScreenBoundary>
        <Suspense fallback={<div className="fixed inset-0 bg-slate" />}>
          <Live key={JSON.stringify(config)} config={config} onThrownAway={setThrown} />
        </Suspense>
      </ScreenBoundary>
    )
  }

  return (
    <div className="flex h-dvh flex-col">
      <div className="flex flex-1 flex-col overflow-y-auto">
        {/* Keyed by route: leaving a screen that failed tries the next one afresh. */}
        <ScreenBoundary key={route.name}>
          <Suspense fallback={<Loading />}>
            {route.name === 'home' && <Home onStart={setConfig} />}
            {route.name === 'history' && <History />}
            {route.name === 'session' && <SessionDetail key={route.id} id={route.id} />}
            {route.name === 'settings' && <Settings />}
            {route.name === 'replay' && <Replay key={route.id} id={route.id} />}
          </Suspense>
        </ScreenBoundary>
      </div>
      {thrown && route.name === 'home' && (
        <ThrownAwayNotice thrown={thrown} onRestored={() => setThrown(null)} />
      )}
      <UpdatePrompt />
      <BottomNav route={route} />
    </div>
  )
}

/** After "Don't save": one tap brings the session back into History. */
function ThrownAwayNotice({ thrown, onRestored }: { thrown: ThrownAway; onRestored: () => void }) {
  const [failed, setFailed] = useState(false)
  const n = thrown.session.rallies.length
  const undo = () => {
    saveSession(thrown.session).then(
      () => {
        onRestored()
        go(`/history/${encodeURIComponent(thrown.session.id)}`)
      },
      () => setFailed(true),
    )
  }
  return (
    <section className="safe-x border-t border-rule bg-slate-2 py-2" aria-label="Session not saved">
      <div className="mx-auto flex max-w-xl items-center gap-3">
        <output className="flex-1 text-sm">
          {failed
            ? 'Could not save to this phone. Storage may be full.'
            : `Session not saved: ${n} ${plural(n, 'rally', 'rallies')}.`}
        </output>
        <button
          type="button"
          onClick={undo}
          className="min-h-11 rounded-lg bg-chalk px-4 text-sm font-semibold text-slate"
        >
          Undo
        </button>
      </div>
    </section>
  )
}
