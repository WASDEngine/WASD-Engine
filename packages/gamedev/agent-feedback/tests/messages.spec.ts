/**
 * The failure messages a usage report carries: plain text without escape sequences, control characters, the user's
 * traces, or secrets, at most 4,000 characters that keep the message's start and end.
 */
import { describe, expect, it } from 'vitest'
import { failureMessage, MAX_MESSAGE_CHARS } from '../src/messages.ts'

const MAC = { traces: { homes: ['/Users/ada'], userName: 'ada' }, ignoreCase: true }

describe('failureMessage', () => {
  it('keeps a message\'s lines as plain text, without escape sequences, control characters, or extra blank lines', () => {
    const text = '\u001b[1;31mERROR:\u001b[0m res://player.gd:12 - Parse Error\r\n\tExpected ")"\u0007   \r\n\n\n\nat: GDScript::reload\u0000 \n'
    expect(failureMessage(text, MAC)).toBe('ERROR: res://player.gd:12 - Parse Error\n Expected ")"\n\nat: GDScript::reload')
  })

  it('takes out the home folder, the account name, email addresses, and secrets', () => {
    const text = `Traceback in /Users/ada/Games/knight/build.py: ada@example.com sent token=${'Zq9'.repeat(8)} for ada`
    expect(failureMessage(text, MAC)).toBe('Traceback in ~/Games/knight/build.py: <email> sent token=<redacted> for <user>')
  })

  it('keeps the start and the end of a long message, without splitting a surrogate pair', () => {
    const middle = 'x'.repeat(MAX_MESSAGE_CHARS)
    const message = failureMessage(`Traceback (most recent call last):\n${middle}\nNameError: name 'player' is not defined`, MAC) as string
    expect(message.length).toBeLessThanOrEqual(MAX_MESSAGE_CHARS)
    expect(message.startsWith('Traceback (most recent call last):\nxxx')).toBe(true)
    expect(message.endsWith('xxx\nNameError: name \'player\' is not defined')).toBe(true)
    expect(message).toContain('\n…\n')

    const emoji = failureMessage('🎮'.repeat(MAX_MESSAGE_CHARS), MAC) as string
    expect(emoji.length).toBeLessThanOrEqual(MAX_MESSAGE_CHARS)
    expect(emoji).toMatch(/^(?:🎮)+\n…\n(?:🎮)+$/u)
  })

  it('leaves out the part of a word where it cuts a very long message before the scrub, such as part of a key', () => {
    // A long home folder, which the scrub shortens to `~`, brings the first cut into the message's kept start.
    const home = `/Users/${'a'.repeat(60)}`
    const scrub = { traces: { homes: [home], userName: '' }, ignoreCase: true }
    const secret = `sk-${'a1B2c3D4'.repeat(4)}`
    // The first cut falls 11 characters into the key, whose first 11 characters alone look like no key.
    const text = `${`${home} `.repeat(235)}pad pad ${secret}${' word'.repeat(4000)}`
    const message = failureMessage(text, scrub) as string
    expect(message.startsWith(`${'~ '.repeat(235)}pad pad\n…\n`)).toBe(true)
    expect(message).not.toMatch(/sk-|a1B2/u)
    expect(message.length).toBeLessThanOrEqual(MAX_MESSAGE_CHARS)
  })

  it('leaves out the part of a word where it cuts a message that is mostly escape sequences', () => {
    // Without its escape sequences the message is short enough for the scrub, so only the first cut falls into the key.
    const sequences = '\u001b[0m'
    const text = `${sequences.repeat(15_996)}key sk-${'a1B2c3D4'.repeat(4)}${sequences.repeat(17_000)} end`
    expect(failureMessage(text, MAC)).toBe('key\n…\n end')
  })

  it('takes time in proportion to what it reads of a message, whatever characters that repeats', () => {
    const units = ['a', '-', '@', ' ', '\n', 'a ', '\r', '\t', '\u0000', '\u001b', '\u001b[', '\u001b[1;', '\u001b]', '\u001b]0;a', '\u009b']
    for (const unit of units) {
      const text = unit.repeat(Math.ceil(130_000 / unit.length))
      const started = performance.now()
      failureMessage(text, MAC)
      expect(performance.now() - started, JSON.stringify(unit)).toBeLessThan(1000)
    }
  })

  it('takes out a terminal\'s titles and links, and keeps the text after one that nothing ends', () => {
    const link = '\u001b]8;;https://example.com/log\u001b\\the log\u001b]8;;\u001b\\'
    expect(failureMessage(`\u001b]0;Godot\u0007Failed, see ${link}: \u001b]import failed`, MAC)).toBe('Failed, see the log: import failed')
  })

  it('gives no message for one that is empty once it is plain text', () => {
    expect(failureMessage('', MAC)).toBeUndefined()
    expect(failureMessage(' \u001b[0m\r\n\t\u0000 ', MAC)).toBeUndefined()
  })
})
