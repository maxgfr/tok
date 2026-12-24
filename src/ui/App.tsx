import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { BottomNav } from './components/BottomNav.tsx'
import { ScreenBoundary } from './components/ScreenBoundary.tsx'
import { UnfinishedNotice } from './components/UnfinishedNotice.tsx'
import { UpdatePrompt } from './components/UpdatePrompt.tsx'
import { holdFilms } from '../record/hold.ts'
import { getSession, saveSession, type SessionRecord, type VideoRef } from '../store/db.ts'
import { DEFAULT_CONFIG, type LiveConfig } from './config.ts'
import { plural } from './format.ts'
import { go, useRoute } from './router.ts'
import { Home } from './screens/Home.tsx'
import type { SessionNotSaved } from './hooks/useLiveSession.ts'
import { useUnfinished } from './hooks/useUnfinished.ts'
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
  // Cut short by a closed tab or a reload, and offered back on the setup screen.
  const [unfinished] = useUnfinished()
  const [resumed, setResumed] = useState<SessionRecord | undefined>()
  const resume = (session: SessionRecord) => {
    setResumed(session)
    setConfig({
      sportId: session.sportId,
      mode: session.mode,
      input: session.live?.input === 'auto' ? 'auto' : 'manual',
      names: session.match?.names ?? DEFAULT_CONFIG.names,
      firstServer: session.match?.firstServer ?? DEFAULT_CONFIG.firstServer,
    })
    go('/live')
  }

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
      setResumed(undefined)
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
      dropVideos(thrown.videos)
    }
  }, [thrown, route.name])

  // Meanwhile no other tab may clean its recordings away.
  useEffect(() => (thrown ? holdFilms(thrown.session) : undefined), [thrown])

  // Sessions left without End that the storage refused: they and their recordings wait here, on
  // any screen, for another try.
  const [unsaved, setUnsaved] = useState<SessionNotSaved[]>([])
  useEffect(() => {
    const releases = unsaved.map(({ session }) => holdFilms(session))
    return () => {
      for (const release of releases) release()
    }
  }, [unsaved])

  // A reload (or a link) on the live screen goes back to setup, where the session is offered.
  const lostSession = route.name === 'live' && !config
  useEffect(() => {
    if (lostSession) go('/', { replace: true })
  }, [lostSession])
  if (lostSession) return null

  if (route.name === 'live' && config) {
    return (
      <ScreenBoundary>
        <Suspense fallback={<div className="fixed inset-0 bg-slate" />}>
          <Live
            key={resumed?.id ?? JSON.stringify(config)}
            config={config}
            resume={resumed}
            onThrownAway={setThrown}
            onNotSaved={(failure) => setUnsaved((all) => [...all, failure])}
          />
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
      {unfinished && !thrown && route.name === 'home' && (
        <UnfinishedNotice
          key={unfinished.id}
          session={unfinished}
          onResume={resume}
          onThrownAway={(session) => setThrown({ session, videos: session.videos ?? [] })}
        />
      )}
      {unsaved[0] && (
        <NotSavedNotice
          key={unsaved[0].session.id}
          failure={unsaved[0]}
          onDone={() => setUnsaved((all) => all.slice(1))}
        />
      )}
      <UpdatePrompt />
      <BottomNav route={route} />
    </div>
  )
}

/** Best effort: what the storage will not delete now goes at the next launch. */
function dropVideos(videos: VideoRef[]): void {
  void import('../record/videoStore.ts')
    .then(({ deleteVideo }) => Promise.all(videos.map(deleteVideo)))
    .catch(() => {})
}

/** A session was left and the storage refused it: it can be tried again, or given up. */
function NotSavedNotice({ failure, onDone }: { failure: SessionNotSaved; onDone: () => void }) {
  const [tries, setTries] = useState(0)
  const n = failure.session.rallies.length
  const retry = () => {
    failure.retry().then(
      () => {
        onDone()
        go(`/history/${encodeURIComponent(failure.session.id)}`)
      },
      () => setTries((t) => t + 1),
    )
  }
  const giveUp = () => {
    const { id, videos = [] } = failure.session
    getSession(id).then(
      // What was saved of it while it was played stays in History, with its film.
      (saved) => {
        const kept = new Set(saved?.videos?.map(({ file }) => file))
        dropVideos(videos.filter(({ file }) => !kept.has(file)))
      },
      // Not known: the next launch clears the recordings no session points to.
      () => {},
    )
    onDone()
  }
  return (
    <section className="safe-x border-t border-rule bg-slate-2 py-2" aria-label="Session not kept">
      <div className="mx-auto flex max-w-xl flex-wrap items-center gap-3">
        <p role="alert" className="min-w-48 flex-1 text-sm">
          {tries ? 'Still not saved' : 'Your last session could not be saved'}: {n}{' '}
          {plural(n, 'rally', 'rallies')}. Storage may be full.
        </p>
        <button
          type="button"
          onClick={giveUp}
          className="min-h-11 rounded-lg px-3 text-sm font-semibold text-chalk-dim hover:text-chalk"
        >
          Forget it
        </button>
        <button
          type="button"
          onClick={retry}
          className="min-h-11 rounded-lg bg-chalk px-4 text-sm font-semibold text-slate"
        >
          Try again
        </button>
      </div>
    </section>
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
