import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import {
  initialLive,
  liveStep,
  matchPoints,
  resumedLive,
  type LiveAction,
  type LiveState,
} from '../../engine/live.ts'
import { idleRally, type RallyConfig } from '../../engine/rally.ts'
import {
  other,
  replay,
  type MatchView,
  type ScoringRules,
  type Side,
} from '../../engine/scoring/index.ts'
import { sport, type SportPreset } from '../../engine/sports.ts'
import { judgeRally } from '../../engine/judge.ts'
import { countHits, rallyCount, summarize, type SessionLike } from '../../engine/stats.ts'
import type { Hit, Rally, SensorKind } from '../../engine/types.ts'
import { buzz } from '../../device/haptics.ts'
import {
  asSessionLike,
  deleteSession,
  getSession,
  listSummaries,
  onSessionsChanged,
  savePlayed,
  saveSession,
  withChangesElsewhere,
  type SessionRecord,
  type VideoRef,
} from '../../store/db.ts'
import { loadAutoEnd, loadGoal } from '../coach.ts'
import { loadRallyLimit, loadRules } from '../sportSettings.ts'
import type { LiveConfig } from '../config.ts'
import { useLatest } from './useLatest.ts'

export interface RallyVerdict {
  rally: Rally
  count: number
  /** Beat every rally ever recorded for this sport. */
  record: boolean
  /** Beat today's best (but not the record). */
  todayBest: boolean
  /** The goal this rally reached, if it is the first to reach it today. */
  goal: number | null
}

/** The last save of a session failed. Whoever shows it can still try again, even once the screen is left. */
export class SessionNotSaved extends Error {
  readonly session: SessionRecord
  readonly retry: () => Promise<unknown>

  constructor(session: SessionRecord, retry: () => Promise<unknown>, cause: unknown) {
    super('The session could not be saved.', { cause })
    this.name = 'SessionNotSaved'
    this.session = session
    this.retry = retry
  }
}

export interface LiveSession {
  preset: SportPreset
  id: string
  /** Hits in the rally in progress (or the last one, once it ended). */
  count: number
  inRally: boolean
  /** A sensor heard one hit and waits for a second before opening a rally. */
  armed: boolean
  rallies: Rally[]
  match: MatchView | null
  awaitingWinner: boolean
  best: number
  todayBest: number
  /** The player's goal for this sport, 0 when none. */
  goal: number
  verdict: RallyVerdict | null
  /** Rallies the session lasts, 0 for no limit. */
  rallyLimit: number
  /** They are all played: the session is about to end, and no hit counts any more. */
  over: boolean
  dispatch: (action: LiveAction) => void
  tap: () => void
  /** A hit picked up by the sensors (already fused). */
  sense: (hit: Hit) => void
  undoHit: () => void
  endRally: () => void
  /** Throws the rally in progress away: back to 0, nothing recorded. */
  restartRally: () => void
  /** The count of the rally Restart just threw away, 0 when there is none to bring back. */
  restartable: number
  undoRestart: () => void
  point: (side: Side) => void
  undoPoint: () => void
  /** Which team is on the first half of the match board. Only the view turns: a team keeps its points. */
  first: Side
  swapSides: () => void
  /** Ends and saves the session. Rejects with `SessionNotSaved` when the storage refuses it. */
  finish: (extra?: Partial<SessionRecord>) => Promise<string | null>
  /**
   * Ends the session and forgets it: nothing of it stays in History. Returns it, for Undo.
   * Rejects when what is already in History could not be deleted.
   */
  discard: () => Promise<SessionRecord | null>
  /** A recording started: saved with the session from now on, so a crash keeps it. */
  addVideo: (ref: VideoRef) => void
  /** The last save failed (storage full, private mode): what was played may not be kept. */
  saveFailed: boolean
}

/** Epoch ms. Sensor timestamps are converted to it (device/clock.ts). */
export const now = (): number => Date.now()

/** A rally being played is saved at most this often: a crash loses no more of it. */
export const OPEN_SAVE_MS = 2000

/** `resume`: a session cut short, as stored, to go on with. */
export function useLiveSession(
  config: LiveConfig,
  sensors: SensorKind[],
  resume?: SessionRecord,
): LiveSession {
  const preset = sport(config.sportId)
  // Seconds of silence that end a rally, if the player asked for it (Settings).
  const [autoEnd, setAutoEnd] = useState(0)
  useEffect(() => {
    void loadAutoEnd(config.sportId).then(setAutoEnd)
  }, [config.sportId])
  // The match rules the player set for this sport (Settings), else the official ones.
  // The score is replayed from the points, so rules that load a moment late still apply.
  // A match taken up again keeps the rules it was started with.
  const startedWith = resume?.match?.rules
  const [rules, setRules] = useState<ScoringRules | null>(startedWith ?? preset.scoring)
  useEffect(() => {
    if (!startedWith) void loadRules(config.sportId).then(setRules)
  }, [config.sportId, startedWith])
  const rallyConfig = useMemo<RallyConfig>(
    () => ({
      // 0: rallies end only when the player says so.
      timeoutMs: autoEnd * 1000,
      refractoryMs: preset.refractoryMs,
      // Taps are deliberate; a lone sensor blip is noise. In a match an ace is real.
      minHits: config.mode === 'match' || config.input === 'manual' ? 1 : 2,
      confirmMs: preset.maxGapMs,
      // Table tennis has two sounds per hit, one quick after the other.
      rhythmGuard: preset.soundsPerHit === 1,
    }),
    [preset, config.mode, config.input, autoEnd],
  )
  // Rally mode: the number of rallies the player asked for (Settings), 0 for no limit.
  const [rallyLimit, setRallyLimit] = useState(0)
  useEffect(() => {
    if (config.mode === 'rally') void loadRallyLimit(config.sportId).then(setRallyLimit)
  }, [config.mode, config.sportId])
  const allPlayed = (s: LiveState): boolean => rallyLimit > 0 && s.rallies.length >= rallyLimit
  const isOver = (s: LiveState): boolean => allPlayed(s) && s.rally.phase !== 'rally'
  const [state, dispatch] = useReducer(
    // All the rallies asked for are played: a hit opens no other one while the session ends.
    (s: LiveState, a: LiveAction): LiveState => {
      if (a.type !== 'hit') return liveStep(s, a, rallyConfig)
      if (isOver(s)) return s
      const next = liveStep(s, a, rallyConfig)
      // Nor does the late hit that shows the silence had ended the last one.
      const endedLast = next.rallies.length > s.rallies.length && allPlayed(next)
      return endedLast ? { ...next, rally: idleRally() } : next
    },
    undefined,
    () => (resume ? resumedLive(resume.rallies, resume.live?.open) : initialLive()),
  )
  const over = isOver(state)
  const [id] = useState(() => resume?.id ?? crypto.randomUUID())
  const [startedAt] = useState(() => resume?.startedAt ?? Date.now())
  // Every earlier session: null until loaded, and no verdict before then (a
  // record judged against nothing is a false "New record").
  const [earlier, setEarlier] = useState<SessionLike[] | null>(null)
  const [verdict, setVerdict] = useState<RallyVerdict | null>(null)
  const savedOnce = useRef(!!resume)
  // The session as last read back from storage, with what other tabs did to it.
  const stored = useRef(resume)
  // The finished rallies saved so far. One of them that is stored no more was deleted in
  // another tab: a finished rally never leaves this one to come back later.
  const [seen] = useState(() => new Set(state.rallies.map((r) => r.startedAt)))
  // Once finish() has started, it owns the last write.
  const finishing = useRef(false)
  // A new array with the same sensors must not look like a change.
  const sensorsKey = sensors.join(',')
  const stableSensors = useMemo(
    () => (sensorsKey ? (sensorsKey.split(',') as SensorKind[]) : []),
    [sensorsKey],
  )
  const [goal, setGoal] = useState(0)
  useEffect(() => {
    void loadGoal(config.sportId).then(setGoal)
  }, [config.sportId])

  useEffect(() => {
    let alive = true
    // Summaries: a few numbers per session, not every hit of every rally.
    listSummaries().then(
      (all) => {
        if (alive) setEarlier(all.filter((s) => s.id !== id).map(asSessionLike))
      },
      // No storage: nothing to judge against, and the first save says why.
      () => {},
    )
    return () => {
      alive = false
    }
  }, [id])

  // A rally ends when the player says so (End rally, a point, a remote button).
  // Only if they turned on "end rallies on their own" does a timer, set for
  // the moment the silence gets that long, end it for them. A lone sensor hit
  // waiting for a second one always gets a timer: unconfirmed, it is dropped.
  const { phase } = state.rally
  const lastHitAt = state.rally.hits.at(-1)?.t
  const { timeoutMs, confirmMs } = rallyConfig
  const deadline =
    lastHitAt === undefined
      ? undefined
      : phase === 'armed'
        ? lastHitAt + confirmMs
        : phase === 'rally' && autoEnd > 0
          ? lastHitAt + timeoutMs
          : undefined
  useEffect(() => {
    if (deadline === undefined) return
    let timer = 0
    const arm = () => {
      const wait = Math.max(20, deadline - now() + 20)
      timer = window.setTimeout(() => {
        dispatch({ type: 'tick', t: now() })
        // Still open (the clock moved back): look again.
        arm()
      }, wait)
    }
    arm()
    return () => window.clearTimeout(timer)
  }, [deadline])

  // Best ever and best of the day, this session included, with "today" the
  // day the last rally ended: a session can run past midnight.
  const standing = useMemo(() => {
    const session = { sportId: config.sportId, startedAt, rallies: state.rallies }
    const at = state.lastEnded?.endedAt ?? startedAt
    return summarize([...(earlier ?? []), session], config.sportId, preset.soundsPerHit, at)
  }, [earlier, state.rallies, state.lastEnded, config.sportId, startedAt, preset.soundsPerHit])

  // Judge each rally as it ends, against everything before it, once history is in.
  const judged = useRef<Rally | null>(null)
  useEffect(() => {
    const rally = state.lastEnded
    if (!rally || !earlier || judged.current === rally) return
    judged.current = rally
    const count = rallyCount(rally, preset.soundsPerHit)
    const others = state.rallies.filter((r) => r !== rally)
    const session = { sportId: config.sportId, startedAt, rallies: others }
    const prior = summarize(
      [...earlier, session],
      config.sportId,
      preset.soundsPerHit,
      rally.endedAt,
    )
    const judgement = judgeRally(count, {
      best: prior.best,
      todayBest: prior.todayBest,
      // Already in the two above.
      sessionBest: 0,
      goal,
    })
    setVerdict({ rally, count, ...judgement })
    buzz(judgement.record || judgement.goal ? [40, 60, 40, 60, 120] : [30, 50, 30])
  }, [
    state.lastEnded,
    state.rallies,
    earlier,
    config.sportId,
    startedAt,
    preset.soundsPerHit,
    goal,
  ])

  // Recordings being made: the session points to their files while they are written.
  const [videos, setVideos] = useState<VideoRef[]>(resume?.videos ?? [])
  const addVideo = useCallback((ref: VideoRef) => setVideos((v) => [...v, ref]), [])
  const [saveFailed, setSaveFailed] = useState(false)
  // Saved with the rest: taken up again the other way round, a tap would give the point to the wrong team.
  const [first, setFirst] = useState<Side>(resume?.live?.first === 'B' ? 'B' : 'A')

  const record = useCallback(
    (endedAt: number | null, rallies: Rally[], open?: number): SessionRecord => ({
      id,
      sportId: config.sportId,
      mode: config.mode,
      startedAt,
      endedAt,
      sensors: stableSensors,
      rallies,
      match:
        config.mode === 'match' && rules
          ? { rules, firstServer: config.firstServer, names: config.names }
          : null,
      ...(videos.length ? { videos } : {}),
      ...(endedAt === null
        ? {
            live: {
              input: config.input,
              ...(open === undefined ? {} : { open }),
              ...(first === 'B' ? { first } : {}),
            },
          }
        : {}),
    }),
    [id, config, startedAt, stableSensors, rules, videos, first],
  )

  const savePlay = useCallback(
    async (session: SessionRecord) => {
      const saved = await savePlayed(session, seen)
      stored.current = saved
      for (const { startedAt: start } of saved?.rallies ?? []) {
        if (start !== saved?.live?.open) seen.add(start)
      }
      return saved
    },
    [seen],
  )

  // Read again as soon as another tab changes it: the write made when the page is hidden goes
  // by this, and has no time to read.
  useEffect(
    () =>
      onSessionsChanged(() => {
        getSession(id).then(
          (session) => {
            stored.current = session
          },
          () => {},
        )
      }),
    [id],
  )

  /** Every rally, the one in progress closed as it stands. */
  const ralliesNow = useCallback(
    () =>
      state.rally.phase === 'rally'
        ? liveStep(state, { type: 'end', t: now(), reason: 'manual' }, rallyConfig).rallies
        : state.rallies,
    [state, rallyConfig],
  )

  const inRally = state.rally.phase === 'rally'
  const openSince = inRally ? state.rally.hits[0]?.t : undefined
  const savingSoon = useRef(0)
  /** Whether the rally in progress is in the store too. */
  const openSaved = useRef(resume?.live?.open !== undefined)
  const persist = useLatest(() => {
    window.clearTimeout(savingSoon.current)
    savingSoon.current = 0
    if (finishing.current) return
    openSaved.current = inRally
    const rallies = ralliesNow()
    if (rallies.length === 0) {
      if (savedOnce.current) void deleteSession(id).catch(() => {})
      return
    }
    savedOnce.current = true
    savePlay(record(null, rallies, openSince)).then(
      () => setSaveFailed(false),
      () => setSaveFailed(true),
    )
  })

  // Saved as rallies complete, and the one in progress every other second: a crash or a closed
  // tab loses next to nothing, and the next opening offers to go on from there.
  useEffect(() => {
    if (state.rallies.length > 0 || savedOnce.current) persist.current()
  }, [state.rallies, record, persist])
  useEffect(() => {
    // Not in a rally: one thrown away or undone may still have to leave the store.
    if (!savingSoon.current && (inRally || openSaved.current)) {
      savingSoon.current = window.setTimeout(() => persist.current(), OPEN_SAVE_MS)
    }
  }, [state.rally, inRally, persist])
  useEffect(
    () => () => {
      window.clearTimeout(savingSoon.current)
      savingSoon.current = 0
    },
    [],
  )

  // A page in the background can be closed without another word: the rally in
  // progress is saved as it stands when the page is hidden, and taken out
  // again if the player comes back to it.
  const checkpoint = useLatest(() => {
    if (finishing.current) return
    const hidden = document.visibilityState === 'hidden'
    const rallies = hidden ? ralliesNow() : state.rallies
    if (rallies.length === 0) {
      if (savedOnce.current) void deleteSession(id).catch(() => {})
      return
    }
    savedOnce.current = true
    let session = record(null, rallies, hidden ? openSince : undefined)
    let saving: Promise<unknown>
    if (hidden) {
      // Being closed, the page has no time to read first: it goes by what it last read.
      session = withChangesElsewhere(session, stored.current, seen)
      if (session.rallies.length === 0) return
      saving = saveSession(session)
    } else {
      // Back on screen, it reads what other tabs did meanwhile.
      saving = savePlay(session)
    }
    saving.catch(() => setSaveFailed(true))
  })
  useEffect(() => {
    const save = () => checkpoint.current()
    document.addEventListener('visibilitychange', save)
    return () => document.removeEventListener('visibilitychange', save)
  }, [checkpoint])

  // The last verdict goes once the next rally opens, not on its first sound:
  // a lone sound may never become a rally. Gone before that rally ends, it
  // cannot be called again in its place.
  if (inRally && verdict) setVerdict(null)
  const current = inRally ? state.rally.hits : (state.lastEnded?.hits ?? [])
  const count = countHits(current, preset.soundsPerHit)

  const match = useMemo(
    () =>
      config.mode === 'match' && rules
        ? replay(rules, matchPoints(state.rallies), config.firstServer)
        : null,
    [config.mode, config.firstServer, rules, state.rallies],
  )

  const tap = useCallback(() => {
    if (over) return
    const hit: Hit = { t: now(), sources: ['manual'], confidence: 1 }
    setVerdict(null)
    dispatch({ type: 'hit', hit })
    buzz(8)
  }, [over])

  const sense = useCallback((hit: Hit) => {
    // A clock glitch must never stamp a hit in the future: the rally would
    // wait for it and never time out.
    dispatch({ type: 'hit', hit: { ...hit, t: Math.min(hit.t, now()) } })
  }, [])

  const finish = useCallback(
    async (extra?: Partial<SessionRecord>): Promise<string | null> => {
      finishing.current = true
      const rallies = ralliesNow()
      if (rallies.length === 0) return null
      // The recordings as they ended are the final word: none left means none.
      const { videos: final, ...rest } = extra ?? {}
      const session = { ...record(Date.now(), rallies), ...rest }
      if (final) {
        if (final.length) session.videos = final
        else delete session.videos
      }
      try {
        // Deleted in another tab, and nothing played since: it stays deleted.
        if (!(await savePlay(session))) return null
      } catch (error) {
        // Not saved: the session stays open, so End can be tried again.
        finishing.current = false
        setSaveFailed(true)
        throw new SessionNotSaved(session, () => savePlay(session), error)
      }
      return id
    },
    [ralliesNow, record, savePlay, id],
  )

  const discard = useCallback(async () => {
    // From here on nothing is written; what was saved rally by rally goes too.
    finishing.current = true
    const played = record(now(), ralliesNow())
    let there: SessionRecord | undefined
    try {
      there = await getSession(id)
      await deleteSession(id)
    } catch (error) {
      if (stored.current) {
        finishing.current = false
        throw error
      }
      // Nothing of it was ever saved: there is nothing to delete.
    }
    const thrown = withChangesElsewhere(played, there, seen)
    return thrown.rallies.length ? thrown : null
  }, [id, ralliesNow, record, seen])

  return {
    preset,
    id,
    count,
    inRally,
    armed: phase === 'armed',
    rallies: state.rallies,
    match,
    awaitingWinner: config.mode === 'match' && state.awaitingWinner,
    best: standing.best,
    todayBest: standing.todayBest,
    goal,
    verdict: inRally ? null : verdict,
    rallyLimit,
    over,
    dispatch,
    tap,
    sense,
    undoHit: () => {
      // In table tennis a hit is two sounds: as many go as it takes for the count to go down.
      for (let left = current.length; left > 0;) {
        dispatch({ type: 'undo' })
        left -= 1
        if (countHits(current.slice(0, left), preset.soundsPerHit) < count) break
      }
    },
    endRally: () => dispatch({ type: 'end', t: now(), reason: 'manual' }),
    restartRally: () => {
      setVerdict(null)
      dispatch({ type: 'discard' })
    },
    restartable:
      state.discarded && !inRally ? countHits(state.discarded.hits, preset.soundsPerHit) : 0,
    undoRestart: () => dispatch({ type: 'undoDiscard' }),
    point: (side: Side) => {
      // The match is over: a remote button gives no more points.
      if (match?.winner) return
      setVerdict(null)
      dispatch({ type: 'point', side, t: now() })
      buzz(15)
    },
    undoPoint: () => dispatch({ type: 'undoPoint' }),
    first,
    swapSides: () => setFirst(other),
    finish,
    discard,
    addVideo,
    saveFailed,
  }
}
