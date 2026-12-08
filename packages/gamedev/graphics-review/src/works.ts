/**
 * What `graphics_review` remembers of the pieces of work it reviewed, so that one piece gets at most
 * {@link MAX_REVIEWS} reviews and its second review shows the reviewer the first: for each work, by the key the tool
 * makes from the calling Session, or the image's game project, and the work's name, the reviews given, the text and
 * time of the last one, and the calls making one now. A call takes its place before it asks for a review, so calls at
 * the same time cannot pass the limit, and a call that fails gives its place back. A work whose last review is older
 * than the memory is forgotten, so a later request can review it again; past {@link REMEMBERED_WORKS} works, the work
 * reviewed longest ago is forgotten first.
 * @module @deepseek-ai/dsh-graphics-review/src/works
 */

/** Most reviews one piece of work gets; the tool's texts state it. */
export const MAX_REVIEWS = 2

/** Most pieces of work remembered; past them, the work reviewed longest ago is forgotten first. */
const REMEMBERED_WORKS = 1000

/** What is remembered of one piece of work. */
interface Work {
  /** Reviews given. */
  given: number
  /** Calls making a review of it now. */
  making: number
  /** The last review given, with its time on the memory's clock; absent before the first. */
  last: { readonly text: string; readonly at: number } | undefined
}

/** One call's place among the reviews of a work; disposing it before {@link WorkReview.given} gives the place back. */
export interface WorkReview extends Disposable {
  /** The text of the work's last review, which the reviewer reads in the second; absent in a first review. */
  readonly earlier: string | undefined
  /**
   * Count the review the call received, and keep its text and time.
   * @param text - the review.
   * @returns how many reviews the work has had, this one included.
   */
  given(text: string): number
}

/** The pieces of work that one surface's `graphics_review` reviewed. */
export class ReviewedWorks {
  private readonly works = new Map<string, Work>()

  /**
   * @param memoryMs - how long a work is remembered after its last review, in milliseconds.
   * @param now - the memory's clock, in milliseconds.
   */
  constructor(private readonly memoryMs: number, private readonly now: () => number) {}

  /**
   * Take a place for one review of a work.
   * @param key - the work's key.
   * @returns the call's place, or undefined when the work has had, or is having, {@link MAX_REVIEWS} reviews.
   */
  start(key: string): WorkReview | undefined {
    const known = this.works.get(key)
    const forgotten = known !== undefined && known.making === 0 && known.last !== undefined && this.now() - known.last.at > this.memoryMs
    const work: Work = known === undefined || forgotten ? { given: 0, making: 0, last: undefined } : known
    if (work.given + work.making >= MAX_REVIEWS) return undefined
    work.making += 1
    if (work !== known) this.works.set(key, work)
    let open = true
    return {
      earlier: work.last?.text,
      given: (text) => {
        open = false
        work.making -= 1
        work.given += 1
        work.last = { text, at: this.now() }
        this.remember(key, work)
        return work.given
      },
      [Symbol.dispose]: () => {
        if (!open) return
        open = false
        work.making -= 1
        if (work.given === 0 && work.making === 0) this.works.delete(key)
      },
    }
  }

  /**
   * Keep a work that was just reviewed as the latest, and forget the works reviewed longest ago past the bound; a
   * work that a call is reviewing now stays.
   * @param key - the work's key.
   * @param work - what is remembered of it.
   */
  private remember(key: string, work: Work): void {
    this.works.delete(key)
    this.works.set(key, work)
    for (const [oldest, old] of this.works) {
      if (this.works.size <= REMEMBERED_WORKS) break
      if (old.making === 0) this.works.delete(oldest)
    }
  }
}
