import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, test } from 'vitest'
import {
  clearAll,
  deleteSession,
  deleteSetting,
  exportAll,
  getSession,
  getSetting,
  importAll,
  listSessions,
  listSummaries,
  savePlayed,
  saveSession,
  setSetting,
  undoImport,
  updateSession,
  type SessionRecord,
} from './db.ts'

const session = (id: string, startedAt: number): SessionRecord => ({
  id,
  sportId: 'beach-rackets',
  mode: 'rally',
  startedAt,
  endedAt: startedAt + 60_000,
  sensors: ['manual'],
  rallies: [
    {
      startedAt,
      endedAt: startedAt + 1000,
      hits: [{ t: startedAt, sources: ['manual'], confidence: 1 }],
      endReason: 'manual',
    },
  ],
  match: null,
})

beforeEach(async () => {
  await clearAll()
})

describe('session store', () => {
  test('saves and reads back a session', async () => {
    await saveSession(session('a', 1000))
    expect(await getSession('a')).toEqual(session('a', 1000))
  })

  test('lists sessions newest first', async () => {
    await saveSession(session('old', 1000))
    await saveSession(session('new', 5000))
    expect((await listSessions()).map((s) => s.id)).toEqual(['new', 'old'])
  })

  test('saving the same id again updates it', async () => {
    await saveSession(session('a', 1000))
    await saveSession({ ...session('a', 1000), endedAt: 99 })
    expect((await listSessions()).length).toBe(1)
    expect((await getSession('a'))?.endedAt).toBe(99)
  })

  test('deletes a session', async () => {
    await saveSession(session('a', 1000))
    await deleteSession('a')
    expect(await getSession('a')).toBeUndefined()
  })
})

describe('summaries', () => {
  test('each session saved keeps its summary in step, without its hits', async () => {
    await saveSession(session('a', 1000))
    await saveSession({ ...session('b', 2000), rallies: [] })
    expect(await listSummaries()).toEqual([
      {
        id: 'b',
        sportId: 'beach-rackets',
        mode: 'rally',
        startedAt: 2000,
        rallyCounts: [],
        rallyStarts: [],
        videoFiles: [],
      },
      {
        id: 'a',
        sportId: 'beach-rackets',
        mode: 'rally',
        startedAt: 1000,
        rallyCounts: [1],
        rallyStarts: [1000],
        videoFiles: [],
      },
    ])
    await deleteSession('a')
    expect((await listSummaries()).map((s) => s.id)).toEqual(['b'])
  })

  test("a corrected rally counts as the player's count; table tennis counts hits, not sounds", async () => {
    const corrected = session('c', 1000)
    corrected.rallies[0] = { ...corrected.rallies[0]!, count: 12 }
    await saveSession(corrected)
    const tt: SessionRecord = {
      ...session('t', 2000),
      sportId: 'table-tennis',
      rallies: [
        {
          startedAt: 2000,
          endedAt: 4000,
          hits: [0, 210, 420, 630].map((dt) => ({
            t: 2000 + dt,
            sources: ['audio'],
            confidence: 1,
          })),
          endReason: 'timeout',
        },
      ],
    }
    await saveSession(tt)
    const byId = Object.fromEntries((await listSummaries()).map((s) => [s.id, s.rallyCounts]))
    expect(byId).toEqual({ c: [12], t: [2] })
  })

  test('imported sessions get their summaries', async () => {
    await importAll({
      app: 'tok',
      version: 1,
      exportedAt: '',
      sessions: [session('i', 5)],
      settings: {},
    })
    expect((await listSummaries()).map((s) => s.id)).toEqual(['i'])
  })
})

describe('a session being played', () => {
  test('is saved without losing a count corrected in another tab', async () => {
    await savePlayed(session('p', 1000))
    await updateSession('p', (s) => ({ ...s, rallies: [{ ...s.rallies[0]!, count: 7 }] }))
    const next = session('p', 1000)
    next.rallies.push({ ...next.rallies[0]!, startedAt: 9000, endedAt: 9500 })
    await savePlayed(next)
    expect((await getSession('p'))?.rallies.map((r) => r.count)).toEqual([7, undefined])
  })
})

describe('settings', () => {
  test('returns the fallback until a value is set', async () => {
    expect(await getSetting('voice', false)).toBe(false)
    await setSetting('voice', true)
    expect(await getSetting('voice', false)).toBe(true)
  })

  test('a deleted setting falls back again', async () => {
    await setSetting('goal', 100)
    await deleteSetting('goal')
    expect(await getSetting('goal', 0)).toBe(0)
  })
})

describe('backup', () => {
  test('export then import restores sessions and settings', async () => {
    await saveSession(session('a', 1000))
    await setSetting('goal', 100)
    const file = await exportAll()
    expect(file.app).toBe('tok')
    await clearAll()
    const result = await importAll(JSON.parse(JSON.stringify(file)))
    expect(result.sessions).toBe(1)
    expect(await getSession('a')).toEqual(session('a', 1000))
    expect(await getSetting('goal', 0)).toBe(100)
  })

  test('import rejects a file that is not a tok backup', async () => {
    await expect(importAll({ app: 'other' })).rejects.toThrow(/not a tok backup/i)
  })
})

describe('video blobs', () => {
  test('a recording saved in IndexedDB can be read back and deleted', async () => {
    const { putVideoBlob, getVideoBlob, deleteVideoBlob } = await import('./db.ts')
    await putVideoBlob('s1.webm', new Blob(['abc'], { type: 'video/webm' }))
    // jsdom's Blob does not survive fake-indexeddb's structured clone byte for
    // byte, so this checks the record round-trip; real bytes are covered in E2E.
    expect(await getVideoBlob('s1.webm')).toBeDefined()
    await deleteVideoBlob('s1.webm')
    expect(await getVideoBlob('s1.webm')).toBeUndefined()
  })
})

describe('import safety', () => {
  const file = (sessions: unknown[]) => ({
    app: 'tok',
    version: 1,
    exportedAt: '',
    sessions,
    settings: {},
  })

  test('sessions of unknown sports or broken shape are skipped, not imported', async () => {
    const result = await importAll(
      file([
        session('ok', 1000),
        { ...session('curling', 2000), sportId: 'curling' },
        { id: 'broken' },
        { ...session('bad-rally', 3000), rallies: [{ startedAt: 'yesterday', hits: null }] },
        {
          ...session('bad-hit', 4000),
          rallies: [{ ...session('x', 1).rallies[0], hits: [{ t: 1, sources: ['laser'] }] }],
        },
      ]),
    )
    expect(result).toEqual({ sessions: 1, skipped: 4 })
    expect((await listSessions()).map((s) => s.id)).toEqual(['ok'])
  })

  test('a local session keeps its recordings when a backup replaces it', async () => {
    const videos = [
      { file: 'a-1.mp4', store: 'opfs' as const, mimeType: 'video/mp4', startedAt: 1, bytes: 5 },
    ]
    await saveSession({ ...session('a', 1000), videos })
    await importAll(file([{ ...session('a', 1000), endedAt: 5 }]))
    expect((await getSession('a'))?.videos).toEqual(videos)
  })

  test('recordings named in a backup are not trusted: they live on another device', async () => {
    const videos = [
      { file: 'b-1.mp4', store: 'opfs' as const, mimeType: 'video/mp4', startedAt: 1, bytes: 5 },
    ]
    await importAll(file([{ ...session('b', 1000), videos }]))
    expect((await getSession('b'))?.videos).toBeUndefined()
  })
})

describe('import can be trusted with what is already here', () => {
  const file = (sessions: unknown[], settings: unknown = {}) => ({
    app: 'tok',
    version: 1,
    exportedAt: '',
    sessions,
    settings,
  })
  const corrected = (): SessionRecord => {
    const s = session('a', 1000)
    s.rallies[0] = { ...s.rallies[0]!, count: 55 }
    return s
  }

  test('an older backup says what it replaced, and can be undone', async () => {
    await saveSession(corrected())
    await setSetting('goal:tennis', 80)
    const result = await importAll(
      file([session('a', 1000), session('b', 2000)], { 'goal:tennis': 5, 'goal:padel': 9 }),
    )
    expect(result).toEqual({ sessions: 2, skipped: 0, replaced: 1 })

    await undoImport()
    expect(await listSessions()).toEqual([corrected()])
    expect((await listSummaries()).map((s) => s.rallyCounts)).toEqual([[55]])
    expect(await getSetting('goal:tennis', 0)).toBe(80)
    expect(await getSetting('goal:padel', 0)).toBe(0)
  })

  test('Undo leaves what was changed after the import, and says how much', async () => {
    await setSetting('goal:tennis', 80)
    await setSetting('goal:padel', 20)
    await importAll(
      file([session('a', 1000), session('b', 2000)], { 'goal:tennis': 5, 'goal:padel': 9 }),
    )
    await updateSession('a', (s) => ({ ...s, rallies: [{ ...s.rallies[0]!, count: 55 }] }))
    await setSetting('goal:tennis', 30)

    expect(await undoImport()).toBe(2)
    expect(await listSessions()).toEqual([corrected()])
    expect(await getSetting('goal:tennis', 0)).toBe(30)
    expect(await getSetting('goal:padel', 0)).toBe(20)
  })

  test('two sessions under one id are both kept, however often the file is imported', async () => {
    const twice = file([session('a', 1000), session('a', 3000), session('a', 1000)])
    expect(await importAll(twice)).toEqual({ sessions: 2, skipped: 0 })
    await importAll(twice)
    expect((await listSessions()).map((s) => [s.id, s.startedAt])).toEqual([
      ['a-2', 3000],
      ['a', 1000],
    ])
  })

  test('an id made for a session never takes the place of one already here', async () => {
    await saveSession(session('a-2', 7000))
    const twice = file([session('a', 1000), session('a', 3000)])
    await importAll(twice)
    await importAll(twice)
    expect((await listSessions()).map((s) => [s.id, s.startedAt])).toEqual([
      ['a-2', 7000],
      ['a-3', 3000],
      ['a', 1000],
    ])
  })

  test('a file without settings is refused before anything is written', async () => {
    await expect(importAll(file([session('a', 1000)], null))).rejects.toThrow(/not a tok backup/i)
    expect(await listSessions()).toEqual([])
  })

  test('a backup of a newer version is refused, with the reason', async () => {
    await expect(importAll({ ...file([]), version: 2 })).rejects.toThrow(/newer version/i)
  })

  test('settings that would break a screen are left out, the others kept', async () => {
    const result = await importAll(
      file([], {
        lastConfig: { sportId: 'tennis', mode: 'match', names: null },
        'rules:tennis': { gamesPerSet: 'six' },
        'goal:tennis': 'many',
        'autoEnd:tennis': null,
        'toneprint:tennis': { means: 3 },
        'goal:padel': 40,
      }),
    )
    expect(result.settingsSkipped).toBe(5)
    expect((await exportAll()).settings).toEqual({ 'goal:padel': 40 })
  })

  test('counts no rally can reach are left out, and the sessions kept', async () => {
    const counted = (id: string, startedAt: number, count: number) => {
      const s = session(id, startedAt)
      return { ...s, rallies: [{ ...s.rallies[0]!, count }] }
    }
    const result = await importAll(
      file([counted('huge', 4000, 1e308), counted('half', 3000, 2.5), counted('fine', 2000, 40)]),
    )
    expect(result).toEqual({ sessions: 3, skipped: 0, countsDropped: 2 })
    // One hit each in the first two: what was heard counts again.
    expect((await listSummaries()).map((s) => s.rallyCounts)).toEqual([[1], [1], [40]])
  })

  test('rules that would take the place of what the score is counted by are left out', async () => {
    const result = await importAll(
      file([], {
        'rules:table-tennis': { serve: null },
        'rules:badminton': { kind: 'tennis' },
        'rules:volleyball': { pointsToWin: 2.5 },
        'rules:tennis': { setsToWin: 1, gamesPerSet: 4, goldenPoint: true },
      }),
    )
    expect(result.settingsSkipped).toBe(3)
    expect((await exportAll()).settings).toEqual({
      'rules:tennis': { setsToWin: 1, gamesPerSet: 4, goldenPoint: true },
    })
  })

  test('a match whose rules or names are broken is skipped', async () => {
    const match = {
      rules: { kind: 'tennis', setsToWin: 2, gamesPerSet: 6, tiebreakPoints: 7 },
      firstServer: 'A',
      names: { A: 'Me', B: 'You' },
    }
    const played = (id: string, m: unknown) => ({ ...session(id, 1000), mode: 'match', match: m })
    const result = await importAll(
      file([
        played('ok', match),
        played('no-rules', { ...match, rules: null }),
        played('no-names', { ...match, names: null }),
        played('zero-games', { ...match, rules: { ...match.rules, gamesPerSet: 0 } }),
        { ...session('no-date', 1), startedAt: 1e300 },
      ]),
    )
    expect(result).toEqual({ sessions: 1, skipped: 4 })
  })
})

test('two changes made at once to a session both land', async () => {
  await saveSession(session('a', 1000))
  await Promise.all([
    updateSession('a', (s) => ({ ...s, endedAt: 7 })),
    updateSession('a', (s) => ({ ...s, sensors: ['audio'] })),
  ])
  expect(await getSession('a')).toMatchObject({ endedAt: 7, sensors: ['audio'] })
})
