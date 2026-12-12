import { describe, expect, it } from 'vitest'
import { handoffMessage, handoffText, noteText } from '../src/notes.ts'

const SAVED_AT = Date.UTC(2026, 11, 11, 14, 2)

describe('notes to the agent', () => {
  it('names the changed files and counts the rest', () => {
    const changed = [
      { path: 'player.gd', change: 'modified' },
      { path: 'level2.tscn', change: 'added' },
      { path: 'old.gd', change: 'deleted' },
    ] as const
    expect(noteText({ kind: 'sync', savedAt: SAVED_AT, label: 'Add a second level', deviceName: 'Desktop' }, changed, 2)).toBe(
      'This project was updated to the newer version that the computer "Desktop" saved at 2026-12-11 14:02 UTC ("Add a second level"). '
      + 'These files changed outside this conversation, so read a file again before you change it:\n'
      + '- player.gd (changed)\n- level2.tscn (added)\n- and 1 more file',
    )
    expect(noteText({ kind: 'restore', savedAt: SAVED_AT, label: '', files: true }, changed.slice(0, 1), 30)).toBe(
      'The user restored files of this project from the version saved at 2026-12-11 14:02 UTC. '
      + 'These files changed outside this conversation, so read a file again before you change it:\n- player.gd (changed)',
    )
  })

  it('hands a downloaded game over with its latest prompts, newest first', () => {
    const prompts = [
      { label: 'Add a second level', savedAt: SAVED_AT, deviceName: 'Desktop' },
      { label: 'Make the frog jump', savedAt: SAVED_AT - 60 * 60 * 1000, deviceName: 'Laptop' },
    ]
    expect(handoffText(prompts, 1)).toBe(
      'This game project was downloaded to this computer from the user\'s account. '
      + 'Earlier work on it happened on other computers, in conversations that are not on this computer.\n'
      + 'The latest requests that changed it, newest first:\n'
      + '- 2026-12-11 14:02 UTC on "Desktop": Add a second level',
    )
    expect(handoffText([], 10)).not.toContain('latest requests')
    expect(handoffMessage(prompts, 10)).toMatchObject({ source: { kind: 'project-history', form: 'notice', summary: 'Game continued from another computer' } })
  })
})
