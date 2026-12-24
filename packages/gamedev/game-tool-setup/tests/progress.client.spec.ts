/**
 * How far the set-up is as a whole: one percentage over the tools that install in a row or side by side, which never goes
 * down, the time left at the speed of the last moments, and what the window tells once nothing installs.
 */
import { describe, expect, it } from 'vitest'
import { isPending, itemPercent, SetupProgress } from '../src/client/progress.ts'
import type { ToolSetupId, ToolSetupItem, ToolSetupState } from '../src/types.ts'

const MB = 1e6

function item(id: ToolSetupId, state: ToolSetupState, received = 0, total?: number): ToolSetupItem {
  return { id, state, receivedBytes: received * MB, ...total === undefined ? {} : { totalBytes: total * MB }, calls: [{ prefix: `${id}_` }] }
}

/** Feed views, each with the second at which it comes. */
function progressOf() {
  const progress = new SetupProgress()
  return {
    progress,
    at: (second: number, ...items: ToolSetupItem[]) => {
      progress.next(items, second * 1000)
      return progress.snapshot
    },
  }
}

describe('one tool', () => {
  it.each<[ToolSetupState, boolean]>([
    ['waiting', true], ['downloading', true], ['installing', true], ['ready', false], ['failed', false],
  ])('%s is on its way: %s', (state, pending) => {
    expect(isPending(item('blender', state))).toBe(pending)
  })

  it('has a percentage below 100 once the size of its download is known', () => {
    expect(itemPercent(item('blender', 'downloading'))).toBeUndefined()
    expect(itemPercent(item('blender', 'downloading', 0, 0))).toBeUndefined()
    expect(itemPercent(item('blender', 'waiting', 0, 300))).toBe(0)
    expect(itemPercent(item('blender', 'downloading', 100, 300))).toBe(33)
    expect(itemPercent(item('blender', 'downloading', 300, 300))).toBe(99)
  })
})

describe('what the set-up does', () => {
  it('is idle before the first view, without a tool, and while every tool was there from the start', () => {
    const { progress, at } = progressOf()
    expect(progress.snapshot).toEqual({ phase: 'idle', items: [], percent: undefined, secondsLeft: undefined })
    expect(at(0).phase).toBe('idle')
    const ready = item('blender', 'ready')
    expect(at(1, ready)).toEqual({ phase: 'idle', items: [ready], percent: undefined, secondsLeft: undefined })
  })

  it('runs while a tool is on its way, then is ready until it rests', () => {
    const { progress, at } = progressOf()
    expect(at(0, item('blender', 'downloading'))).toMatchObject({ phase: 'running', percent: undefined })
    const ready = item('blender', 'ready')
    expect(at(1, ready)).toEqual({ phase: 'ready', items: [ready], percent: undefined, secondsLeft: undefined })
    // A view that repeats the same state, as after a reconnection, stays the same news.
    expect(at(2, ready).phase).toBe('ready')
    progress.rest()
    expect(progress.snapshot).toEqual({ phase: 'idle', items: [ready], percent: undefined, secondsLeft: undefined })
    expect(at(3, ready).phase).toBe('idle')
  })

  it('fails once nothing runs any more and a tool could not be installed, and runs again when it is tried again', () => {
    const { at } = progressOf()
    expect(at(0, item('blender', 'failed'), item('makehuman', 'downloading', 1, 10)).phase).toBe('running')
    expect(at(1, item('blender', 'failed'), item('makehuman', 'ready', 10, 10)).phase).toBe('failed')
    expect(at(2, item('blender', 'downloading', 1, 10), item('makehuman', 'ready', 10, 10)).phase).toBe('running')
    expect(at(3, item('blender', 'ready', 10, 10), item('makehuman', 'ready', 10, 10)).phase).toBe('ready')
  })

  it('tells of a failure that was there from the start', () => {
    expect(progressOf().at(0, item('blender', 'failed')).phase).toBe('failed')
  })
})

describe('the percentage of the whole set-up', () => {
  it('counts every download of the round, also of a tool that became ready meanwhile, and stays below 100', () => {
    const { at } = progressOf()
    expect(at(0, item('blender', 'downloading', 0, 300), item('makehuman', 'waiting', 0, 100)).percent).toBe(0)
    expect(at(1, item('blender', 'downloading', 150, 300), item('makehuman', 'waiting', 0, 100)).percent).toBe(37)
    expect(at(2, item('blender', 'installing', 300, 300), item('makehuman', 'waiting', 0, 100)).percent).toBe(75)
    expect(at(3, item('blender', 'ready', 300, 300), item('makehuman', 'downloading', 50, 100)).percent).toBe(87)
    expect(at(4, item('blender', 'ready', 300, 300), item('makehuman', 'installing', 100, 100)).percent).toBe(99)
  })

  it('leaves out a tool that was there before the round', () => {
    const { at } = progressOf()
    expect(at(0, item('blender', 'ready', 300, 300), item('makehuman', 'downloading', 25, 100)).percent).toBe(25)
  })

  it('goes on from where it is when a download joins, and reaches its end with the last one', () => {
    const { at } = progressOf()
    at(0, item('blender', 'downloading', 0, 300))
    expect(at(1, item('blender', 'downloading', 150, 300)).percent).toBe(50)
    // The user chose Godot: 150 MB of Blender and 60 MB of Godot are the other half of the bar.
    expect(at(2, item('blender', 'downloading', 150, 300), item('godot', 'downloading', 0, 60)).percent).toBe(50)
    expect(at(3, item('blender', 'downloading', 225, 300), item('godot', 'downloading', 30, 60)).percent).toBe(75)
    expect(at(4, item('blender', 'installing', 300, 300), item('godot', 'installing', 60, 60)).percent).toBe(99)
  })

  it('is none until the size of every download is known, also while another one arrives already', () => {
    const { at } = progressOf()
    // Godot began before the window opened, and Blender begins now.
    expect(at(0, item('blender', 'waiting'), item('godot', 'downloading', 44, 60)).percent).toBeUndefined()
    expect(at(1, item('blender', 'downloading'), item('godot', 'downloading', 50, 60))).toMatchObject({ percent: undefined, secondsLeft: undefined })
    expect(at(2, item('blender', 'downloading', 10, 300), item('godot', 'ready', 60, 60)).percent).toBe(19)
  })

  it('counts what had arrived of a download before the app started', () => {
    const { at } = progressOf()
    expect(at(0, item('blender', 'downloading'), item('makehuman', 'waiting', 0, 100)).percent).toBeUndefined()
    expect(at(1, item('blender', 'downloading', 200, 300), item('makehuman', 'waiting', 0, 100)).percent).toBe(50)
  })

  it('stays where it is while the size of a download that joins is unknown, and when all that tell theirs failed', () => {
    const { at } = progressOf()
    expect(at(0, item('blender', 'downloading', 150, 300)).percent).toBe(50)
    expect(at(1, item('blender', 'downloading', 210, 300), item('godot', 'downloading')).percent).toBe(50)
    expect(at(2, item('blender', 'downloading', 210, 300), item('godot', 'downloading', 6, 60)).percent).toBe(60)
    expect(at(3, item('blender', 'failed', 210, 300), item('godot', 'failed', 6, 60), item('makehuman', 'waiting')).percent).toBe(60)
  })

  it('does not go down when a damaged download begins anew', () => {
    const { at } = progressOf()
    at(0, item('blender', 'downloading', 0, 100))
    expect(at(1, item('blender', 'downloading', 60, 100)).percent).toBe(60)
    expect(at(2, item('blender', 'downloading', 0, 100)).percent).toBe(60)
    expect(at(3, item('blender', 'downloading', 50, 100)).percent).toBe(80)
  })

  it('stays full when all that a changed round still has arrived', () => {
    const { at } = progressOf()
    at(0, item('blender', 'downloading', 0, 100))
    at(1, item('blender', 'installing', 100, 100))
    expect(at(2, item('blender', 'installing', 100, 100), item('godot', 'installing', 60, 60))).toMatchObject({ percent: 99, secondsLeft: 0 })
  })

  it('begins at nothing in the next round', () => {
    const { at } = progressOf()
    at(0, item('blender', 'downloading', 90, 100))
    at(1, item('blender', 'ready', 100, 100))
    expect(at(2, item('blender', 'ready', 100, 100), item('godot', 'downloading', 6, 60)).percent).toBe(10)
  })
})

describe('a tool that could not be installed while others still install', () => {
  it('leaves the rest of the bar and the time left to the others', () => {
    const { at } = progressOf()
    at(0, item('makehuman', 'downloading', 0, 300), item('animations', 'waiting', 0, 100))
    expect(at(10, item('makehuman', 'downloading', 80, 300), item('animations', 'waiting', 0, 100)))
      .toMatchObject({ percent: 20, secondsLeft: 40 })
    expect(at(11, item('makehuman', 'failed', 80, 300), item('animations', 'downloading', 0, 100)))
      .toMatchObject({ phase: 'running', percent: 20, secondsLeft: undefined })
    expect(at(21, item('makehuman', 'failed', 80, 300), item('animations', 'downloading', 50, 100)))
      .toMatchObject({ percent: 60, secondsLeft: 10 })
  })

  it('counts again from where its download was once it is tried again', () => {
    const { at } = progressOf()
    at(0, item('makehuman', 'failed', 80, 300), item('animations', 'downloading', 0, 100))
    expect(at(10, item('makehuman', 'failed', 80, 300), item('animations', 'downloading', 50, 100)).percent).toBe(50)
    expect(at(11, item('makehuman', 'downloading', 80, 300), item('animations', 'downloading', 50, 100)).percent).toBe(50)
    // 135 of the 270 MB that were missing then arrived.
    expect(at(12, item('makehuman', 'downloading', 165, 300), item('animations', 'ready', 100, 100)).percent).toBe(75)
  })
})

describe('the time left', () => {
  it('is told once the speed was measured for five seconds, and is none once every download arrived', () => {
    const { at } = progressOf()
    expect(at(0, item('blender', 'downloading', 0, 100)).secondsLeft).toBeUndefined()
    expect(at(4, item('blender', 'downloading', 8, 100)).secondsLeft).toBeUndefined()
    expect(at(5, item('blender', 'downloading', 10, 100)).secondsLeft).toBe(45)
    expect(at(6, item('blender', 'installing', 100, 100)).secondsLeft).toBe(0)
  })

  it('follows the speed of the last thirty seconds', () => {
    const { at } = progressOf()
    at(0, item('blender', 'downloading', 0, 1000))
    at(10, item('blender', 'downloading', 10, 1000))
    at(20, item('blender', 'downloading', 100, 1000))
    // Measured from the last view more than thirty seconds ago: the one at second 0, and then the one at second 10.
    expect(at(40, item('blender', 'downloading', 400, 1000)).secondsLeft).toBe(60)
    expect(at(41, item('blender', 'downloading', 413, 1000)).secondsLeft).toBeCloseTo(587 * 31 / 403)
  })

  it('is told on a slow connection too, on which each megabyte takes longer than that', () => {
    const { at } = progressOf()
    at(0, item('blender', 'downloading', 0, 100))
    expect(at(50, item('blender', 'downloading', 1, 100)).secondsLeft).toBe(99 * 50)
    expect(at(150, item('blender', 'downloading', 2, 100)).secondsLeft).toBe(98 * 100)
  })

  it('is unknown while nothing arrives, and measured anew after the downloads changed', () => {
    const { at } = progressOf()
    at(0, item('blender', 'downloading', 10, 100))
    expect(at(6, item('blender', 'downloading', 10, 100)).secondsLeft).toBeUndefined()
    at(7, item('blender', 'downloading', 40, 100), item('godot', 'downloading', 0, 60))
    expect(at(9, item('blender', 'downloading', 50, 100), item('godot', 'downloading', 10, 60)).secondsLeft).toBeUndefined()
    expect(at(12, item('blender', 'downloading', 60, 100), item('godot', 'downloading', 20, 60)).secondsLeft).toBe(10)
  })
})
