/**
 * What `graphics_review` remembers of the pieces of work it reviewed, so that one piece gets at most the
 * {@link REVIEWS} of its kind and each later review shows the reviewer the one before: for each work, by the key the
 * tool makes from the calling Session, or the image's game project, the work's kind, and its name, the reviews given,
 * the text and time of the last one, and the calls making one now. A call takes its place before it asks for a review,
 * so calls at the same time cannot pass the limit, and a call that fails gives its place back. A work whose last review
 * is older than the memory is forgotten, so a later request can review it again; past {@link REMEMBERED_WORKS} works,
 * the work reviewed longest ago is forgotten first.
 * @module @deepseek-ai/dsh-graphics-review/src/works
 */

/** What one review looks at: a batch of graphics that the agent made, or the running game. */
export type ReviewKind = 'batch' | 'game'

/** The kinds of work, in the order the tool's `kind` parameter lists them. */
export const REVIEW_KINDS: readonly ReviewKind[] = ['batch', 'game']

/**
 * How many reviews each kind of work gets: a batch exactly three, each after the agent acted on the one before, and
 * the running game one. The tool refuses a review past them, and its texts ask for exactly these many.
 */
export const REVIEWS: Readonly<Record<ReviewKind, number>> = { batch: 3, game: 1 }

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
  /** Which review of the work the call makes, from 1, counting the reviews given and those being made. */
  readonly number: number
  /** The text of the work's last review, which the reviewer reads in the next; absent in a first review. */
  readonly earlier: string | undefined
  /**
   * Count the review the call received, and keep its text and time.
   * @param text - the review.
   */
  given(text: string): void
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
   * @param most - the most reviews the work gets.
   * @returns the call's place, or undefined when the work has had, or is having, `most` reviews.
   */
  start(key: string, most: number): WorkReview | undefined {
    const known = this.works.get(key)
    const forgotten = known !== undefined && known.making === 0 && known.last !== undefined && this.now() - known.last.at > this.memoryMs
    const work: Work = known === undefined || forgotten ? { given: 0, making: 0, last: undefined } : known
    if (work.given + work.making >= most) return undefined
    work.making += 1
    if (work !== known) this.works.set(key, work)
    let open = true
    return {
      number: work.given + work.making,
      earlier: work.last?.text,
      given: (text) => {
        open = false
        work.making -= 1
        work.given += 1
        work.last = { text, at: this.now() }
        this.remember(key, work)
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
