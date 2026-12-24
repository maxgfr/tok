// Everything tok remembers lives here, in IndexedDB on this device. Rallies are
// stored inside their session: a session is the unit people browse, export and
// delete, and even a long one is a few hundred small records.

import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { Side, ScoringRules } from '../engine/scoring/index.ts'
import { sport, SPORTS, type Mode, type SportId } from '../engine/sports.ts'
import { isPlayerCount, rallyCount, type SessionLike } from '../engine/stats.ts'
import type { Rally, SensorKind } from '../engine/types.ts'

/** The score itself is derived from the rallies' winners (engine/live.ts). */
export interface MatchRecord {
  rules: ScoringRules
  firstServer: Side
  names: { A: string; B: string }
}

export interface SessionRecord {
  id: string
  sportId: SportId
  mode: Mode
  /** Epoch ms. Hit and rally times are epoch ms too. */
  startedAt: number
  endedAt: number | null
  sensors: SensorKind[]
  rallies: Rally[]
  match: MatchRecord | null
  /** Recordings, one per stretch the camera was on. */
  videos?: VideoRef[]
  /** Only while it is played: found at the next opening, it can be taken up again. */
  live?: LiveMark
}

/** What a session being played needs, beyond its rallies, to go on after a reload. */
export interface LiveMark {
  input: 'auto' | 'manual'
  /** Start of the rally still being played, if there is one: the last of the session. */
  open?: number
  /** The team on the first half of the match board, once they changed ends. */
  first?: 'B'
}

export interface VideoRef {
  /** Key in the `videoChunks` store (`videos` before chunks); older recordings: a file in OPFS. */
  file: string
  store: 'opfs' | 'idb'
  mimeType: string
  /** Epoch ms of the first frame: chapters are measured from here. */
  startedAt: number
  /** Epoch ms of the last frame; absent while recording, and in older sessions. */
  endedAt?: number
  bytes: number
  /** Its end is missing: the storage was full, or the encoder stopped. */
  incomplete?: boolean
}

/**
 * What History and the verdicts need of a session, without its hits: a few
 * numbers instead of every hit of every rally. Kept beside each session.
 */
export interface SessionSummary {
  id: string
  sportId: SportId
  mode: Mode
  startedAt: number
  /** Each rally's count, as the player counts it (stats.rallyCount). */
  rallyCounts: number[]
  /** Each rally's start, for the day it belongs to. */
  rallyStarts: number[]
  /** Its recordings' files: what the launch-time cleanup must keep. */
  videoFiles: string[]
  /** Never ended: being played, or cut short. */
  live?: boolean
}

/** A summary as the stats read sessions: each rally is its count. */
export const asSessionLike = (s: SessionSummary): SessionLike => ({
  sportId: s.sportId,
  startedAt: s.startedAt,
  rallies: s.rallyCounts.map((count, i) => ({
    startedAt: s.rallyStarts[i] ?? s.startedAt,
    endedAt: s.rallyStarts[i] ?? s.startedAt,
    hits: [],
    endReason: 'manual',
    count,
  })),
})

/** A piece of a recording, saved as soon as it is made. */
export interface VideoChunkRecord {
  file: string
  seq: number
  /** Byte position in the file, for a muxer that writes at positions. */
  position: number
  data: Blob
  /** Epoch ms it was written: a recording still going is never cleaned up. */
  at: number
}

export function summaryOf(session: SessionRecord): SessionSummary {
  const { soundsPerHit } = sport(session.sportId)
  return {
    id: session.id,
    sportId: session.sportId,
    mode: session.mode,
    startedAt: session.startedAt,
    rallyCounts: session.rallies.map((r) => rallyCount(r, soundsPerHit)),
    rallyStarts: session.rallies.map((r) => r.startedAt),
    videoFiles: (session.videos ?? []).map((v) => v.file),
    ...(session.live ? { live: true } : {}),
  }
}

interface TokDB extends DBSchema {
  sessions: { key: string; value: SessionRecord; indexes: { startedAt: number } }
  settings: { key: string; value: unknown }
  /** Recordings saved whole for browsers without a writable OPFS (before chunks). */
  videos: { key: string; value: Blob }
  summaries: { key: string; value: SessionSummary; indexes: { startedAt: number } }
  videoChunks: { key: [string, number]; value: VideoChunkRecord }
}

const DB_NAME = 'tok'

let dbPromise: Promise<IDBPDatabase<TokDB>> | null = null

function db(): Promise<IDBPDatabase<TokDB>> {
  dbPromise ??= openDB<TokDB>(DB_NAME, 3, {
    async upgrade(database, oldVersion, _newVersion, tx) {
      if (oldVersion < 1) {
        const sessions = database.createObjectStore('sessions', { keyPath: 'id' })
        sessions.createIndex('startedAt', 'startedAt')
        database.createObjectStore('settings')
      }
      if (oldVersion < 2) database.createObjectStore('videos')
      if (oldVersion < 3) {
        const summaries = database.createObjectStore('summaries', { keyPath: 'id' })
        summaries.createIndex('startedAt', 'startedAt')
        database.createObjectStore('videoChunks', { keyPath: ['file', 'seq'] })
        // Every session already kept gets its summary.
        let cursor = await tx.objectStore('sessions').openCursor()
        while (cursor) {
          await tx.objectStore('summaries').put(summaryOf(cursor.value))
          cursor = await cursor.continue()
        }
      }
    },
    // A newer tok in another tab wants to change the store: an old tab left open must not hold it up.
    blocking(_current, _wanted, event) {
      ;(event.target as IDBDatabase).close()
      dbPromise = null
    },
    // The browser closed the connection (storage cleared, a crash): open a new one next time.
    terminated() {
      dbPromise = null
    },
  }).catch((error: unknown) => {
    // A failed open is not kept: the next call tries again.
    dbPromise = null
    throw error
  })
  return dbPromise
}

// Tabs of tok tell each other that sessions changed. The name carries the app's: at the old
// address other apps could listen. Nothing is sent but the fact, and a tab only reads in answer.
const CHANGES = 'tok-sessions'

function tellOtherTabs(): void {
  if (typeof BroadcastChannel === 'undefined') return
  const channel = new BroadcastChannel(CHANGES)
  channel.postMessage('changed')
  channel.close()
}

/** Calls back when sessions were changed, in any tab. Returns the way to stop. */
export function onSessionsChanged(listener: () => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {}
  const channel = new BroadcastChannel(CHANGES)
  channel.onmessage = () => listener()
  return () => channel.close()
}

/** Saves the session and its summary together. */
export async function saveSession(session: SessionRecord): Promise<void> {
  const tx = (await db()).transaction(['sessions', 'summaries'], 'readwrite')
  await Promise.all([
    tx.objectStore('sessions').put(session),
    tx.objectStore('summaries').put(summaryOf(session)),
    // Now, not once the two writes have answered: the page may be closing.
    tx.commit(),
    tx.done,
  ])
}

/** The rallies a session being played has already saved, by their start: `seen`. */
type Seen = ReadonlySet<number>

/**
 * A session being played, with what other tabs did to it as stored: a count
 * corrected there stays (what is played never sets one itself), and a rally
 * already saved that is stored no more was deleted there.
 */
export function withChangesElsewhere(
  session: SessionRecord,
  stored: SessionRecord | undefined,
  seen: Seen,
): SessionRecord {
  const there = new Map(stored?.rallies.map((r) => [r.startedAt, r]))
  const rallies = session.rallies.flatMap((rally) => {
    const kept = there.get(rally.startedAt)
    if (!kept) return seen.has(rally.startedAt) ? [] : [rally]
    return [kept.count === undefined ? rally : { ...rally, count: kept.count }]
  })
  return { ...session, rallies }
}

/**
 * Reads the session as stored and writes what `change` makes of it, in one
 * transaction. Undefined when that is nothing: nothing is written then.
 */
async function changeStored(
  id: string,
  change: (stored: SessionRecord | undefined) => SessionRecord | undefined,
): Promise<SessionRecord | undefined> {
  const tx = (await db()).transaction(['sessions', 'summaries'], 'readwrite')
  const next = change(await tx.objectStore('sessions').get(id))
  if (!next) return undefined
  await Promise.all([
    tx.objectStore('sessions').put(next),
    tx.objectStore('summaries').put(summaryOf(next)),
    tx.done,
  ])
  return next
}

/**
 * Saves a session being played over what is stored, with what other tabs did
 * to it. Undefined when it was deleted and nothing was played since.
 */
export const savePlayed = (
  session: SessionRecord,
  seen: Seen = new Set(),
): Promise<SessionRecord | undefined> =>
  changeStored(session.id, (stored) => {
    const next = withChangesElsewhere(session, stored, seen)
    return stored || next.rallies.length ? next : undefined
  })

/**
 * Changes a session as it is stored now, in one transaction: another tab may
 * have corrected it since this one read it. Undefined when it was deleted.
 */
export async function updateSession(
  id: string,
  change: (session: SessionRecord) => SessionRecord,
): Promise<SessionRecord | undefined> {
  const next = await changeStored(id, (stored) => stored && change(stored))
  tellOtherTabs()
  return next
}

/** Every session's summary, newest first: what History and the verdicts read. */
export async function listSummaries(): Promise<SessionSummary[]> {
  const all = await (await db()).getAllFromIndex('summaries', 'startedAt')
  return all.reverse()
}

export async function getSession(id: string): Promise<SessionRecord | undefined> {
  return (await db()).get('sessions', id)
}

/** Newest first. */
export async function listSessions(): Promise<SessionRecord[]> {
  const all = await (await db()).getAllFromIndex('sessions', 'startedAt')
  return all.reverse()
}

export async function deleteSession(id: string): Promise<void> {
  const tx = (await db()).transaction(['sessions', 'summaries'], 'readwrite')
  await Promise.all([
    tx.objectStore('sessions').delete(id),
    tx.objectStore('summaries').delete(id),
    tx.done,
  ])
  tellOtherTabs()
}

/** Sessions never ended, newest first: another tab may be playing one. What cannot be read is left out. */
export async function listUnfinished(): Promise<SessionRecord[]> {
  const marked = (await listSummaries()).filter((s) => s.live)
  const sessions = await Promise.all(marked.map((s) => getSession(s.id)))
  return sessions.filter(
    (s): s is SessionRecord => isSession(s) && isObject(s.live) && s.rallies.length > 0,
  )
}

/**
 * Takes an unfinished session out of the store and puts what `change` makes of it in its place
 * (nothing: it is deleted), in one transaction. Two tabs can offer the same session: only the
 * first one gets it, the other gets undefined and changes nothing.
 */
export async function takeUnfinished(
  id: string,
  change: (session: SessionRecord) => SessionRecord | undefined,
): Promise<SessionRecord | undefined> {
  const tx = (await db()).transaction(['sessions', 'summaries'], 'readwrite')
  const sessions = tx.objectStore('sessions')
  const summaries = tx.objectStore('summaries')
  const stored = await sessions.get(id)
  if (!stored?.live) return undefined
  const next = change(stored)
  await Promise.all([
    sessions.delete(id),
    summaries.delete(id),
    ...(next ? [sessions.put(next), summaries.put(summaryOf(next))] : []),
    tx.done,
  ])
  tellOtherTabs()
  return next ?? stored
}

/** The fallback too when the browser gives tok no storage: it can still be played with. */
export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  let value: unknown
  try {
    value = await (await db()).get('settings', key)
  } catch {
    return fallback
  }
  return value === undefined ? fallback : (value as T)
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  await (await db()).put('settings', value, key)
}

/**
 * Reads, changes and writes a setting in one transaction: two changes made at
 * once (two fields of the same rules) both land.
 */
export async function updateSetting<T>(
  key: string,
  fallback: T,
  update: (value: T) => T,
): Promise<void> {
  const tx = (await db()).transaction('settings', 'readwrite')
  const store = tx.objectStore('settings')
  const value = await store.get(key)
  await Promise.all([
    store.put(update(value === undefined ? fallback : (value as T)), key),
    tx.done,
  ])
}

/** Several settings written together, in one transaction. */
export async function setSettings(values: Record<string, unknown>): Promise<void> {
  const tx = (await db()).transaction('settings', 'readwrite')
  await Promise.all([
    ...Object.entries(values).map(([key, value]) => tx.objectStore('settings').put(value, key)),
    tx.done,
  ])
}

export async function deleteSetting(key: string): Promise<void> {
  await (await db()).delete('settings', key)
}

export async function clearAll(): Promise<void> {
  const stores = ['sessions', 'summaries', 'settings', 'videos', 'videoChunks'] as const
  // One transaction: all of it goes, or nothing does.
  const tx = (await db()).transaction(stores, 'readwrite')
  await Promise.all([...stores.map((name) => tx.objectStore(name).clear()), tx.done])
  beforeImport = null
  tellOtherTabs()
}

export async function putVideoBlob(key: string, blob: Blob): Promise<void> {
  await (await db()).put('videos', blob, key)
}

export async function getVideoBlob(key: string): Promise<Blob | undefined> {
  return (await db()).get('videos', key)
}

export async function deleteVideoBlob(key: string): Promise<void> {
  await (await db()).delete('videos', key)
}

const chunksOf = (file: string) => IDBKeyRange.bound([file, 0], [file, Infinity])

export async function putVideoChunk(chunk: VideoChunkRecord): Promise<void> {
  await (await db()).put('videoChunks', chunk)
}

/** A recording's chunks, in the order they were written. */
export async function getVideoChunks(file: string): Promise<VideoChunkRecord[]> {
  return (await db()).getAll('videoChunks', chunksOf(file))
}

export async function deleteVideoChunks(file: string): Promise<void> {
  await (await db()).delete('videoChunks', chunksOf(file))
}

/** Names of every recording kept in IndexedDB, whole or in chunks. */
export async function listVideoKeys(): Promise<string[]> {
  const d = await db()
  const [whole, chunks] = await Promise.all([d.getAllKeys('videos'), d.getAllKeys('videoChunks')])
  return [...new Set([...whole, ...chunks.map(([file]) => file)])]
}

export interface BackupFile {
  app: 'tok'
  version: 1
  exportedAt: string
  sessions: SessionRecord[]
  settings: Record<string, unknown>
}

export async function exportAll(): Promise<BackupFile> {
  const d = await db()
  const [keys, values] = await Promise.all([d.getAllKeys('settings'), d.getAll('settings')])
  const settings = Object.fromEntries(keys.map((key, i) => [String(key), values[i]]))
  return {
    app: 'tok',
    version: 1,
    exportedAt: new Date().toISOString(),
    sessions: await listSessions(),
    settings,
  }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function isBackup(value: unknown): value is BackupFile {
  if (!isObject(value)) return false
  const v = value as Partial<BackupFile>
  return v.app === 'tok' && Array.isArray(v.sessions) && isObject(v.settings)
}

const SPORT_IDS = new Set<string>(SPORTS.map((s) => s.id))

const SOURCES = new Set<unknown>(['audio', 'motion', 'vision', 'manual'])
const END_REASONS = new Set<unknown>(['timeout', 'ground', 'manual'])
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isCount = (v: unknown): boolean => isNumber(v) && v >= 0
const isPositive = (v: unknown): boolean => isNumber(v) && v > 0
const isBoolean = (v: unknown): boolean => typeof v === 'boolean'
/** A date the calendar has: beyond it, every date shown is "Invalid Date". */
const isTime = (v: unknown): boolean => isNumber(v) && Math.abs(v) <= 8.64e15
const isNames = (v: unknown): boolean =>
  isObject(v) && typeof v.A === 'string' && typeof v.B === 'string'
const isSide = (v: unknown): boolean => v === 'A' || v === 'B'

const RULE_NUMBERS = new Set(['pointsToWin', 'setsToWin', 'winBy', 'gamesPerSet'])

/**
 * The changes a player can make to a sport's rules (Settings), and nothing
 * else: any other field would take the place of a rule the score is counted by.
 */
export const isRulesPatch = (value: unknown): boolean =>
  isObject(value) &&
  Object.entries(value).every(([key, v]) =>
    RULE_NUMBERS.has(key)
      ? Number.isInteger(v) && isPositive(v)
      : key === 'goldenPoint' && isBoolean(v),
  )

/** Rules the score can be replayed by. */
function isRules(value: unknown): boolean {
  if (!isObject(value)) return false
  const ok = (key: string, required = false) =>
    value[key] === undefined ? !required : isPositive(value[key])
  if (!ok('setsToWin', true)) return false
  if (value.kind === 'tennis') return ok('gamesPerSet', true) && ok('tiebreakPoints', true)
  const { serve } = value
  return (
    value.kind === 'rally' &&
    ok('pointsToWin', true) &&
    ok('winBy', true) &&
    ok('decidingSetPoints') &&
    ok('cap') &&
    (serve === 'winner' ||
      (isObject(serve) && isPositive(serve.every) && isPositive(serve.deuceEvery)))
  )
}

const isMatch = (v: unknown): boolean =>
  isObject(v) && isRules(v.rules) && isSide(v.firstServer) && isNames(v.names)

const isLists = (v: unknown): boolean =>
  Array.isArray(v) && v.every((list) => Array.isArray(list) && list.every(isNumber))

/** What each setting must look like; the key's part after ":" is the sport. */
const SETTINGS: Record<string, (value: unknown) => boolean> = {
  goal: isCount,
  autoEnd: isCount,
  rallyLimit: isCount,
  threshold: isCount,
  rules: isRulesPatch,
  voiceFilter: isBoolean,
  toneFilter: isBoolean,
  voice: isBoolean,
  remote: isBoolean,
  sounds: isBoolean,
  micDevice: (v) => typeof v === 'string',
  lastConfig: (v) => isObject(v) && (v.names === undefined || isNames(v.names)),
  toneprint: (v) =>
    v === null ||
    (isObject(v) &&
      isLists(v.means) &&
      isLists(v.spreads) &&
      isLists([v.counts, v.scores]) &&
      isCount(v.count)),
}

/** A setting tok can use: a broken one would stop a screen from opening, every time. */
const isSetting = ([key, value]: [string, unknown]): boolean => {
  const check = Object.entries(SETTINGS).find(([name]) => name === key.split(':')[0])?.[1]
  return !check || check(value)
}

function isHit(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const h = value as Record<string, unknown>
  return (
    isNumber(h.t) &&
    isNumber(h.confidence) &&
    Array.isArray(h.sources) &&
    h.sources.every((s) => SOURCES.has(s))
  )
}

/** A rally the screens can count and replay: a broken one would crash them. */
function isRally(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const r = value as Record<string, unknown>
  return (
    isTime(r.startedAt) &&
    isTime(r.endedAt) &&
    END_REASONS.has(r.endReason) &&
    Array.isArray(r.hits) &&
    r.hits.every(isHit) &&
    (r.winner === undefined || r.winner === 'A' || r.winner === 'B') &&
    (r.count === undefined || (isNumber(r.count) && r.count >= 0)) &&
    (r.wonAt === undefined || isNumber(r.wonAt))
  )
}

/** Enough shape to be shown and replayed; anything else is skipped. */
function isSession(value: unknown): value is SessionRecord {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Partial<SessionRecord>
  return (
    typeof v.id === 'string' &&
    typeof v.sportId === 'string' &&
    SPORT_IDS.has(v.sportId) &&
    (v.mode === 'rally' || v.mode === 'match') &&
    isTime(v.startedAt) &&
    (v.endedAt == null || isTime(v.endedAt)) &&
    (v.match == null || isMatch(v.match)) &&
    Array.isArray(v.rallies) &&
    v.rallies.every(isRally) &&
    Array.isArray(v.sensors)
  )
}

/** The session without the counts no rally can reach: its hits count again. */
function withRealCounts(session: SessionRecord): SessionRecord {
  const rallies = session.rallies.map((rally) => {
    if (rally.count === undefined || isPlayerCount(rally.count)) return rally
    const { count: _count, ...rest } = rally
    return rest
  })
  return { ...session, rallies }
}

const oddCounts = (session: SessionRecord): number =>
  session.rallies.filter((r) => r.count !== undefined && !isPlayerCount(r.count)).length

/** What the last import wrote, and over what, for Undo. Kept while tok is open, whatever the screen. */
let beforeImport: {
  sessions: { before: SessionRecord | undefined; written: SessionRecord }[]
  settings: { key: string; before: unknown; written: unknown }[]
} | null = null

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** The same session played, whatever was corrected in it since. */
const samePlay = (a: SessionRecord, b: SessionRecord): boolean =>
  a.startedAt === b.startedAt && a.sportId === b.sportId && a.mode === b.mode

/**
 * Two different sessions under one id are both kept: the later ones get an id
 * of their own, one that no other session has, in the file or in the store.
 */
async function withOwnIds(
  sessions: SessionRecord[],
  stored: (id: string) => Promise<SessionRecord | undefined>,
): Promise<SessionRecord[]> {
  const given = new Set(sessions.map((s) => s.id))
  const kept = new Map<string, SessionRecord>()
  /** Whether this session, moved to `id`, would take another one's place. */
  const taken = async (id: string, session: SessionRecord): Promise<boolean> => {
    if (given.has(id) || kept.has(id)) return true
    const there = await stored(id)
    // Its own place, when the same file was imported before.
    return !!there && !samePlay(there, session)
  }
  for (const session of sessions) {
    let { id } = session
    if (kept.has(id)) {
      if ([...kept.values()].some((k) => same({ ...k, id }, session))) continue
      // One at a time: each id depends on those given before it.
      for (let n = 2; id === session.id || (await taken(id, session)); n += 1) {
        id = `${session.id}-${n}`
      }
    }
    kept.set(id, { ...session, id })
  }
  return [...kept.values()]
}

export const canUndoImport = (): boolean => beforeImport !== null

export interface ImportResult {
  sessions: number
  skipped: number
  /** Sessions this device had in another state: Undo brings them back. */
  replaced?: number
  /** Corrected counts no rally can reach, left out: the hits count instead. */
  countsDropped?: number
  /** Settings left out because tok cannot use them. */
  settingsSkipped?: number
}

/**
 * Merges a backup into the store; sessions with the same id are replaced.
 * Recordings are not in backups: a local session keeps its own, and video
 * references from another device are dropped.
 */
export async function importAll(value: unknown): Promise<ImportResult> {
  if (!isBackup(value)) throw new Error('This file is not a tok backup.')
  if (value.version > 1) {
    throw new Error('This backup comes from a newer version of tok. Update tok, then import it.')
  }
  const readable = value.sessions.filter(isSession)
  const countsDropped = readable.reduce((n, session) => n + oddCounts(session), 0)
  const settings = Object.entries(value.settings).filter(isSetting)
  // Read and written in one transaction: Undo has exactly what was replaced.
  const tx = (await db()).transaction(['sessions', 'summaries', 'settings'], 'readwrite')
  const valid = await withOwnIds(readable.map(withRealCounts), (id) =>
    tx.objectStore('sessions').get(id),
  )
  const [mine, mySettings] = await Promise.all([
    Promise.all(valid.map((s) => tx.objectStore('sessions').get(s.id))),
    Promise.all(settings.map(([key]) => tx.objectStore('settings').get(key))),
  ])
  let replaced = 0
  const written = valid.map((session, i): SessionRecord => {
    // Nor is a session that was being played there one to take up again here.
    const { videos: _theirs, live: _live, ...rest } = session
    const local = mine[i]
    const changed = !!local && !same(local.rallies, rest.rallies)
    if (changed) replaced += 1
    return {
      ...rest,
      ...(local?.videos ? { videos: local.videos } : {}),
      // One cut short here, and the same in the file: it can still be taken up again.
      ...(local?.live && !changed ? { live: local.live } : {}),
    }
  })
  await Promise.all([
    ...written.flatMap((session) => [
      tx.objectStore('sessions').put(session),
      tx.objectStore('summaries').put(summaryOf(session)),
    ]),
    ...settings.map(([key, setting]) => tx.objectStore('settings').put(setting, key)),
    tx.done,
  ])
  beforeImport = {
    sessions: written.map((session, i) => ({ before: mine[i], written: session })),
    settings: settings.map(([key, setting], i) => ({
      key,
      before: mySettings[i],
      written: setting,
    })),
  }
  tellOtherTabs()
  const settingsSkipped = Object.keys(value.settings).length - settings.length
  return {
    sessions: valid.length,
    skipped: value.sessions.length - readable.length,
    ...(replaced ? { replaced } : {}),
    ...(countsDropped ? { countsDropped } : {}),
    ...(settingsSkipped ? { settingsSkipped } : {}),
  }
}

/**
 * Puts back what the last import replaced, and takes out what it added. What
 * was changed since (a corrected rally, another goal) stays: returns how many.
 */
export async function undoImport(): Promise<number> {
  if (!beforeImport) return 0
  const { sessions, settings } = beforeImport
  const tx = (await db()).transaction(['sessions', 'summaries', 'settings'], 'readwrite')
  const store = tx.objectStore('sessions')
  const summaries = tx.objectStore('summaries')
  const kept = tx.objectStore('settings')
  const [nowSessions, nowSettings] = await Promise.all([
    Promise.all(sessions.map(({ written }) => store.get(written.id))),
    Promise.all(settings.map(({ key }) => kept.get(key))),
  ])
  const mySessions = sessions.filter(({ written }, i) => same(nowSessions[i], written))
  const mySettings = settings.filter(({ written }, i) => same(nowSettings[i], written))
  await Promise.all([
    ...mySessions.flatMap(({ before, written }): Promise<unknown>[] =>
      before
        ? [store.put(before), summaries.put(summaryOf(before))]
        : [store.delete(written.id), summaries.delete(written.id)],
    ),
    ...mySettings.map(({ key, before }) =>
      before === undefined ? kept.delete(key) : kept.put(before, key),
    ),
    tx.done,
  ])
  beforeImport = null
  tellOtherTabs()
  return sessions.length - mySessions.length + settings.length - mySettings.length
}

/** Asks the browser not to evict our data under storage pressure. */
export async function requestPersistence(): Promise<boolean> {
  if (!navigator.storage?.persist) return false
  if (await navigator.storage.persisted()) return true
  return navigator.storage.persist()
}

export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  if (!navigator.storage?.estimate) return null
  const { usage = 0, quota = 0 } = await navigator.storage.estimate()
  return { usage, quota }
}
