// @vitest-environment node
import { describe, expect, test } from 'vitest'
import { initialLive, liveStep, matchPoints, type LiveAction, type LiveState } from './live.ts'
import type { RallyConfig } from './rally.ts'

const CFG: RallyConfig = { timeoutMs: 2000, refractoryMs: 100, minHits: 1, confirmMs: 1200 }
const tap = (t: number): LiveAction => ({
  type: 'hit',
  hit: { t, sources: ['manual'], confidence: 1 },
})

const heard = (t: number): LiveAction => ({
  type: 'hit',
  hit: { t, sources: ['audio'], confidence: 1 },
})

const run = (actions: LiveAction[]): LiveState =>
  actions.reduce((s, a) => liveStep(s, a, CFG), initialLive())

describe('live session', () => {
  test('a rally that times out is kept', () => {
    const s = run([tap(0), tap(500), { type: 'tick', t: 5000 }])
    expect(s.rallies).toHaveLength(1)
    expect(s.rally.phase).toBe('idle')
  })

  test('awarding a point during a rally closes it with that winner', () => {
    const s = run([tap(0), tap(500), { type: 'point', side: 'B', t: 900 }])
    expect(s.rallies[0]).toMatchObject({ endReason: 'manual', endedAt: 900, winner: 'B' })
    expect(matchPoints(s.rallies)).toEqual(['B'])
  })

  test('awarding a point after a rally ended assigns it to that rally', () => {
    const s = run([tap(0), { type: 'tick', t: 5000 }, { type: 'point', side: 'A', t: 6000 }])
    expect(s.rallies).toHaveLength(1)
    expect(s.rallies[0]?.winner).toBe('A')
  })

  test('awaitingWinner is true while the last rally has no winner', () => {
    expect(run([tap(0), { type: 'tick', t: 5000 }]).awaitingWinner).toBe(true)
    expect(run([tap(0), { type: 'point', side: 'A', t: 10 }]).awaitingWinner).toBe(false)
  })

  test('in a match, a stray sound before the point does not take it', () => {
    const s = run([
      tap(0),
      { type: 'point', side: 'A', t: 500 },
      heard(3000),
      { type: 'point', side: 'B', t: 3500 },
    ])
    expect(s.rallies).toHaveLength(2)
    expect(s.rallies[1]).toMatchObject({ hits: [], winner: 'B' })
    expect(s.rally.phase).toBe('idle')
    // Nor does it linger to join the next rally.
    const next = liveStep(s, heard(3600), CFG)
    expect(next.rally).toEqual({
      phase: 'armed',
      hits: [{ t: 3600, sources: ['audio'], confidence: 1 }],
    })
  })

  test('a stray sound alone never becomes a rally', () => {
    const s = run([heard(1000), { type: 'tick', t: 2300 }, { type: 'tick', t: 9000 }])
    expect(s.rallies).toEqual([])
    expect(s.awaitingWinner).toBe(false)
  })

  test('a point with no rally at all is recorded as an empty rally', () => {
    const s = run([{ type: 'point', side: 'A', t: 10 }])
    expect(s.rallies).toEqual([
      { startedAt: 10, endedAt: 10, hits: [], endReason: 'manual', winner: 'A', wonAt: 10 },
    ])
  })

  test('undoing a point removes the winner and drops an empty rally', () => {
    const s = run([
      tap(0),
      { type: 'point', side: 'A', t: 10 },
      { type: 'point', side: 'B', t: 20 },
      { type: 'undoPoint' },
    ])
    expect(matchPoints(s.rallies)).toEqual(['A'])
    expect(s.rallies).toHaveLength(1)
    const t = liveStep(s, { type: 'undoPoint' }, CFG)
    expect(t.rallies).toHaveLength(1)
    expect(t.rallies[0]?.winner).toBeUndefined()
  })

  test('undoing the point of a rally that is not the last leaves no rally without its point', () => {
    const s = run([
      tap(0),
      { type: 'point', side: 'A', t: 10 },
      tap(100),
      { type: 'tick', t: 5000 },
      // The point of the first rally was a mistake.
      { type: 'undoPoint' },
    ])
    expect(s.rallies.map((r) => r.winner)).toEqual([undefined, undefined])
    const fixed = liveStep(s, { type: 'point', side: 'B', t: 6000 }, CFG)
    expect(fixed.rallies.map((r) => r.winner)).toEqual(['B', undefined])
    expect(fixed.awaitingWinner).toBe(true)
    const done = liveStep(fixed, { type: 'point', side: 'A', t: 7000 }, CFG)
    expect(matchPoints(done.rallies)).toEqual(['B', 'A'])
    expect(done.awaitingWinner).toBe(false)
  })

  test('Undo point takes back the point given last, even on an earlier rally', () => {
    const s = run([
      tap(0),
      { type: 'point', side: 'A', t: 10 },
      // Rally 2 ends with nobody given its point…
      tap(100),
      { type: 'tick', t: 5000 },
      // …rally 3 is given B as it is played, then rally 2 gets A.
      tap(6000),
      { type: 'point', side: 'B', t: 6500 },
      { type: 'point', side: 'A', t: 7000 },
    ])
    expect(matchPoints(s.rallies)).toEqual(['A', 'A', 'B'])
    const undone = liveStep(s, { type: 'undoPoint' }, CFG)
    expect(undone.rallies.map((r) => r.winner)).toEqual(['A', undefined, 'B'])
    expect(undone.awaitingWinner).toBe(true)
  })

  test('lastEnded points at the rally that just finished', () => {
    const s = run([tap(0), tap(400), { type: 'tick', t: 5000 }])
    expect(s.lastEnded?.hits).toHaveLength(2)
    expect(run([tap(0)]).lastEnded).toBeNull()
  })

  test('discard drops the rally in progress without recording it', () => {
    const before = run([tap(0), tap(400), { type: 'tick', t: 5000 }])
    const s = [tap(6000), tap(6400), { type: 'discard' } as const].reduce(
      (acc: LiveState, a: LiveAction) => liveStep(acc, a, CFG),
      before,
    )
    expect(s.rally.phase).toBe('idle')
    expect(s.rallies).toBe(before.rallies)
    expect(s.lastEnded).toBeNull()
  })

  test('discard when idle keeps completed rallies', () => {
    const before = run([tap(0), { type: 'point', side: 'A', t: 10 }])
    const s = liveStep(before, { type: 'discard' }, CFG)
    expect(s.rallies).toEqual(before.rallies)
    expect(s.awaitingWinner).toBe(before.awaitingWinner)
    expect(s.rally.phase).toBe('idle')
  })
})

test('a tick that changes nothing returns the same state, so nothing re-renders', () => {
  const s = run([tap(0)])
  expect(liveStep(s, { type: 'tick', t: 100 }, CFG)).toBe(s)
})

test('a rally Restart threw away comes back whole, until the next one opens', () => {
  const played = run([tap(0), tap(400), tap(800)])
  const restarted = liveStep(played, { type: 'discard' }, CFG)
  const back = liveStep(restarted, { type: 'undoDiscard' }, CFG)
  expect(back.rally).toEqual(played.rally)
  expect(liveStep(back, { type: 'undoDiscard' }, CFG)).toBe(back)

  const next = liveStep(liveStep(restarted, tap(5000), CFG), { type: 'undoDiscard' }, CFG)
  expect(next.rally.hits).toHaveLength(1)
})
