/**
 * Playing the library's sounds and music: one audio element that plays one asset at a time from its link, which is asked
 * for as the asset is first played. A sound that repeats without a seam plays over and over, so that its seam is heard.
 */
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'

/** What plays. */
export interface PlayerState {
  /** The asset; undefined while none was played. */
  readonly id: string | undefined
  /** `loading` until it is heard for the first time. */
  readonly status: 'loading' | 'playing' | 'paused' | 'failed'
  /** How far it played, in seconds. */
  readonly position: number
  /** How long it is, in seconds; 0 until its file says so. */
  readonly length: number
}

/** Nothing plays. */
const SILENT: PlayerState = { id: undefined, status: 'paused', position: 0, length: 0 }

/** Plays one asset of the library at a time. */
export class LibraryPlayer {
  /** What plays and how far it is; a card or a page shows its own asset from it. */
  readonly state: SnapshotStore<PlayerState> = createSnapshotStore<PlayerState>(SILENT)
  private audio: HTMLAudioElement | undefined
  /** Counts what was asked of the player, so that a link that arrives late starts nothing. */
  private asked = 0

  /**
   * @param linkOf - finds an asset's file; undefined where it has none that can be played.
   */
  constructor(private readonly linkOf: (id: string) => Promise<string | undefined>) {}

  /**
   * Play an asset, from where it was paused when it was the last one, in place of any other.
   * @param id - the asset.
   * @param repeat - whether it starts over at its end.
   */
  async play(id: string, repeat: boolean): Promise<void> {
    const mine = ++this.asked
    const { id: last, status } = this.state.getSnapshot()
    const audio = this.element()
    if (last !== id || status === 'loading' || status === 'failed') {
      audio.pause()
      this.state.set({ ...SILENT, id, status: 'loading' })
      const link = await this.linkOf(id)
      if (mine !== this.asked) return
      if (link === undefined) {
        this.update({ status: 'failed' })
        return
      }
      audio.src = link
    }
    audio.loop = repeat
    try {
      await audio.play()
    } catch (_notPlayed) {
      // NotSupportedError or NotAllowedError; an AbortError only follows a later ask, which says itself how it goes.
      if (mine === this.asked) this.update({ status: 'failed' })
    }
  }

  /** Pause what plays. */
  pause(): void {
    this.asked += 1
    // An asset that was not heard yet has nothing to go on from.
    if (this.state.getSnapshot().status === 'loading') this.state.set(SILENT)
    this.audio?.pause()
  }

  /**
   * Go on from another place of what plays or is paused.
   * @param seconds - the place, from its start.
   */
  seek(seconds: number): void {
    if (this.audio === undefined) return
    this.audio.currentTime = seconds
    this.update({ position: seconds })
  }

  /** Silence the player and forget what it played. */
  close(): void {
    this.asked += 1
    const { audio } = this
    this.audio = undefined
    this.state.set(SILENT)
    if (audio === undefined) return
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
  }

  private update(part: Partial<PlayerState>): void {
    this.state.set({ ...this.state.getSnapshot(), ...part })
  }

  /** The audio element, made as something first plays; one that was closed reports nothing more. */
  private element(): HTMLAudioElement {
    if (this.audio !== undefined) return this.audio
    const audio = new Audio()
    this.audio = audio
    const on = (event: string, tell: () => void): void => {
      audio.addEventListener(event, () => { if (this.audio === audio) tell() })
    }
    on('playing', () => { this.update({ status: 'playing' }) })
    on('pause', () => { if (this.state.getSnapshot().status === 'playing') this.update({ status: 'paused' }) })
    on('ended', () => { this.update({ status: 'paused', position: 0 }) })
    on('timeupdate', () => { if (this.state.getSnapshot().status !== 'loading') this.update({ position: audio.currentTime }) })
    on('durationchange', () => { this.update({ length: Number.isFinite(audio.duration) ? audio.duration : 0 }) })
    on('error', () => { this.update({ status: 'failed' }) })
    return audio
  }
}
