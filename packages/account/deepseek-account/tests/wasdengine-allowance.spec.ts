/**
 * WASD Engine's allowance and referral link (fork-owned drift spec; `wasdengine/FORK.md` lists the fork changes): the
 * balance read projects the `allowance` that the WASD Engine account service reports beside the wallets, with the
 * credits, the auto recharge switch, and the usage resets the account holds, and without a refresh time for a Free
 * account's credits, which do not refresh, also when the service sends one for apps released before Free changed, and
 * the `referral` link, and drops a malformed one, or a malformed member, without failing the wallet read. Neither
 * carries a dollar amount of usage; the next bigger plan and what the account can buy once carry their price and media
 * figures, and the auto recharge switch what each recharge charges the card and the most in a month. An open payment for
 * the plan says how it stands and until when it can be made, without an amount or a reason. The referral link,
 * the Pro offer's link, the auto recharge switch's reply, the page that takes the payment for a one-time purchase, what an
 * answer to the checkout question leads to, and the page that starts a cancelled plan anew may name only the service's
 * own pages.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { readAccountDetail } from '../src/details.ts'
import { PlatformAuthError, requestAccount } from '../src/protocol.ts'
import {
  autoRechargeChange, cancelFollowUp, checkoutFollowUp, creditsBought, resubscribed, usageResetOutcome,
} from '../src/wasdengine-allowance.ts'

vi.mock('../src/protocol.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/protocol.ts')>(),
  requestAccount: vi.fn(),
}))

afterEach(() => { vi.mocked(requestAccount).mockReset() })

const readBalance = (summary: object) => {
  vi.mocked(requestAccount).mockResolvedValue(summary)
  return readAccountDetail('balance', 'https://platform.example', 'token', new AbortController().signal, {})
}

it('projects the allowance beside the wallets', async () => {
  const allowance = { remaining_percent: 38, remaining_share: 0.383, refreshes_at: '2026-12-01T00:00:00+00:00' }
  await expect(readBalance({ normal_wallets: [], bonus_wallets: [], allowance })).resolves.toEqual({
    status: 'ready', value: [], bonusWallets: [],
    allowance: { remainingPercent: 38, remainingShare: 0.383, refreshesAt: '2026-12-01T00:00:00+00:00' },
  })
  expect(requestAccount).toHaveBeenCalledWith('https://platform.example', '/api/v0/users/get_user_summary', 'token', expect.any(AbortSignal), {})
})

it('projects a Free account\'s credits, which the service reports without a refresh time', async () => {
  const allowance = { remaining_percent: 80, remaining_share: 0.8, plan: 'free', used_up: false }
  await expect(readBalance({ normal_wallets: [], bonus_wallets: [], allowance })).resolves.toEqual({
    status: 'ready', value: [], bonusWallets: [],
    allowance: { remainingPercent: 80, remainingShare: 0.8, plan: 'free', usedUp: false },
  })
})

it('says when a Free account has no credits because another account got those of its computer', async () => {
  const allowance = { remaining_percent: 0, remaining_share: 0, plan: 'free', used_up: true }
  const read = (reported: object) => readBalance({ normal_wallets: [], bonus_wallets: [], allowance: { ...allowance, ...reported } })
  const plain = { remainingPercent: 0, remainingShare: 0, plan: 'free', usedUp: true }
  await expect(read({ free_credit_refused: true })).resolves.toMatchObject({ allowance: { ...plain, freeCreditRefused: true } })
  for (const free_credit_refused of [undefined, false, 'yes']) {
    await expect(read({ free_credit_refused })).resolves.toEqual({ status: 'ready', value: [], bonusWallets: [], allowance: plain })
  }
})

it('leaves out the refresh time that the service sends for earlier apps when the usage does not refresh', async () => {
  const allowance = { remaining_percent: 80, remaining_share: 0.8, refreshes_at: '2027-01-01T00:00:00+00:00', refreshes: false, plan: 'free' }
  await expect(readBalance({ normal_wallets: [], bonus_wallets: [], allowance })).resolves.toEqual({
    status: 'ready', value: [], bonusWallets: [],
    allowance: { remainingPercent: 80, remainingShare: 0.8, plan: 'free' },
  })
  // `refreshes: true`, and a malformed flag, which drops only itself, keep the refresh time.
  for (const refreshes of [true, 'no']) {
    const balance = await readBalance({ normal_wallets: [], bonus_wallets: [], allowance: { ...allowance, refreshes } })
    expect(balance.status === 'ready' && balance.allowance?.refreshesAt, String(refreshes)).toBe('2027-01-01T00:00:00+00:00')
  }
})

it.each([
  { remaining_percent: 38.5, remaining_share: 0.385, refreshes_at: '2026-12-01T00:00:00Z' },
  { remaining_percent: 38, remaining_share: 1.5, refreshes_at: '2026-12-01T00:00:00Z' },
  { remaining_percent: 38, remaining_share: 0.383, refreshes_at: 'December 1' },
  { remaining_percent: 38, remaining_share: 0.383, refreshes_at: null },
  'all of it',
])('drops a malformed allowance and keeps the wallets: %j', async (allowance) => {
  const wallets = [{ currency: 'USD', balance: '2.00' }]
  await expect(readBalance({ normal_wallets: wallets, bonus_wallets: [], allowance }))
    .resolves.toEqual({ status: 'ready', value: wallets, bonusWallets: [] })
})

it('reports no allowance for a service that sends none', async () => {
  await expect(readBalance({ normal_wallets: [], bonus_wallets: [] }))
    .resolves.toEqual({ status: 'ready', value: [], bonusWallets: [] })
})

it('projects the credits and the auto recharge switch with the allowance', async () => {
  const allowance = {
    remaining_percent: 0, remaining_share: 0, refreshes_at: '2026-12-01T00:00:00Z', credits_allowance_percent: 250,
    auto_recharge: { enabled: true, failure: null },
  }
  await expect(readBalance({ normal_wallets: [], bonus_wallets: [], allowance })).resolves.toEqual({
    status: 'ready', value: [], bonusWallets: [],
    allowance: {
      remainingPercent: 0, remainingShare: 0, refreshesAt: '2026-12-01T00:00:00Z', creditsPercent: 250,
      autoRecharge: { enabled: true },
    },
  })
  const failed = { ...allowance, auto_recharge: { enabled: false, failure: 'Your card was declined.' } }
  await expect(readBalance({ normal_wallets: [], bonus_wallets: [], allowance: failed })).resolves.toMatchObject({
    allowance: { autoRecharge: { enabled: false, failure: 'Your card was declined.' } },
  })
  const capped = { ...allowance, auto_recharge: { enabled: true, failure: null, capped: true } }
  await expect(readBalance({ normal_wallets: [], bonus_wallets: [], allowance: capped })).resolves.toMatchObject({
    allowance: { autoRecharge: { enabled: true, capped: true } },
  })
  for (const flag of [false, 'yes']) {
    const balance = await readBalance({
      normal_wallets: [], bonus_wallets: [], allowance: { ...allowance, auto_recharge: { enabled: true, failure: null, capped: flag } },
    })
    expect(balance.status === 'ready' ? balance.allowance?.autoRecharge : undefined, String(flag)).toEqual({ enabled: true })
  }
})

it('projects what each recharge charges, beside the plan whose month costs as much, and drops a malformed one', async () => {
  const switchOf = async (reported: object) => {
    const balance = await readBalance({
      normal_wallets: [], bonus_wallets: [],
      allowance: { remaining_percent: 0, remaining_share: 0, auto_recharge: { enabled: false, failure: null, ...reported } },
    })
    return balance.status === 'ready' ? balance.allowance?.autoRecharge : undefined
  }
  await expect(switchOf({ charge_cents: 1000, same_price_plan: 'pro' }))
    .resolves.toEqual({ enabled: false, price: { cents: 1000, samePricePlan: 'pro' } })
  // A saved card keeps the amount it was saved with, which may cost as much as no plan.
  await expect(switchOf({ charge_cents: 2500 })).resolves.toEqual({ enabled: false, price: { cents: 2500 } })
  for (const same_price_plan of ['free', 'gold', 7, null]) {
    await expect(switchOf({ charge_cents: 1000, same_price_plan }), String(same_price_plan))
      .resolves.toEqual({ enabled: false, price: { cents: 1000 } })
  }
  // The switch stays without a price, and a plan says nothing without one.
  for (const charge_cents of [undefined, null, 0, -1000, 10.5, '1000']) {
    await expect(switchOf({ charge_cents, same_price_plan: 'pro' }), String(charge_cents)).resolves.toEqual({ enabled: false })
  }
})

it('projects when a recharge charges and what the account may choose, only beside its price, and drops a malformed one', async () => {
  const switchOf = async (reported: object) => {
    const balance = await readBalance({
      normal_wallets: [], bonus_wallets: [],
      allowance: { remaining_percent: 0, remaining_share: 0, auto_recharge: { enabled: true, failure: null, ...reported } },
    })
    return balance.status === 'ready' ? balance.allowance?.autoRecharge : undefined
  }
  const terms = {
    below_cents: 100, below_min_cents: 100, below_max_cents: 10_000, charge_min_cents: 500, charge_max_cents: 10_000,
    limit_cents: 5000, limit_step_cents: 500, max_charges: 10, charged_cents: 2500,
  }
  const choice = {
    belowCents: 100, belowMinCents: 100, belowMaxCents: 10_000, chargeMinCents: 500, chargeMaxCents: 10_000,
    limitCents: 5000, limitStepCents: 500, maxCharges: 10, chargedCents: 2500,
  }
  await expect(switchOf({ charge_cents: 2500, terms })).resolves.toEqual({ enabled: true, price: { cents: 2500 }, choice })
  // A card saved before accounts could choose is charged once nothing is left.
  await expect(switchOf({ charge_cents: 2500, terms: { ...terms, below_cents: 0, below_min_cents: 0 } }))
    .resolves.toEqual({ enabled: true, price: { cents: 2500 }, choice: { ...choice, belowCents: 0, belowMinCents: 0 } })
  await expect(switchOf({ terms })).resolves.toEqual({ enabled: true })
  // Without the most in a month there is no choice at all: the sliders would say less than what the card can be charged.
  for (const wrong of [
    null, {}, { ...terms, below_cents: -1 }, { ...terms, charge_max_cents: '10000' }, { ...terms, charge_min_cents: 0 },
    { ...terms, limit_cents: undefined }, { ...terms, limit_cents: 0 }, { ...terms, limit_step_cents: 0 },
    { ...terms, max_charges: 0 }, { ...terms, max_charges: '10' }, { ...terms, charged_cents: null },
  ]) {
    await expect(switchOf({ charge_cents: 2500, terms: wrong }), JSON.stringify(wrong))
      .resolves.toEqual({ enabled: true, price: { cents: 2500 } })
  }
  // What only some reports say: that the next use of AI charges the card, and what a recharge makes.
  await expect(switchOf({ charge_cents: 2500, terms: {
    ...terms, charges_from_cents: 300, images_per_usd: 16.147636, music_minutes_per_usd: 4.666667,
  } })).resolves.toEqual({
    enabled: true, price: { cents: 2500 },
    choice: { ...choice, chargesFromCents: 300, imagesPerUsd: 16.147636, musicMinutesPerUsd: 4.666667 },
  })
  await expect(switchOf({ charge_cents: 2500, terms: { ...terms, charges_from_cents: 0 } }))
    .resolves.toEqual({ enabled: true, price: { cents: 2500 }, choice: { ...choice, chargesFromCents: 0 } })
  await expect(switchOf({ charge_cents: 2500, terms: { ...terms, no_more_charges: true } }))
    .resolves.toEqual({ enabled: true, price: { cents: 2500 }, choice: { ...choice, noMoreCharges: true } })
  const again = '2026-12-12T09:30:00+00:00'
  await expect(switchOf({ charge_cents: 2500, terms: { ...terms, charges_again_at: again } }))
    .resolves.toEqual({ enabled: true, price: { cents: 2500 }, choice: { ...choice, chargesAgainAt: again } })
  for (const wrong of [
    { charges_from_cents: null }, { charges_from_cents: -100 }, { no_more_charges: false }, { no_more_charges: 'true' },
    { charges_again_at: null }, { charges_again_at: 'soon' }, { charges_again_at: 1_765_532_200 },
    { images_per_usd: -1 }, { images_per_usd: '16' }, { music_minutes_per_usd: null },
  ]) {
    await expect(switchOf({ charge_cents: 2500, terms: { ...terms, ...wrong } }), JSON.stringify(wrong))
      .resolves.toEqual({ enabled: true, price: { cents: 2500 }, choice })
  }
})

it('projects why auto recharge turned off for an account that has no switch, and drops a malformed reason', async () => {
  const reported = async (recharge_failure: unknown) => {
    const balance = await readBalance({
      normal_wallets: [], bonus_wallets: [], allowance: { remaining_percent: 0, remaining_share: 0, plan: 'free', recharge_failure },
    })
    return balance.status === 'ready' ? balance.allowance : undefined
  }
  const left = { remainingPercent: 0, remainingShare: 0, plan: 'free' }
  await expect(reported('Your card was declined.')).resolves.toEqual({ ...left, rechargeFailure: 'Your card was declined.' })
  for (const wrong of [undefined, null, '', false]) await expect(reported(wrong), String(wrong)).resolves.toEqual(left)
})

it('projects when the plan ends while it is set to end, whether or not it can be taken up again, and drops a malformed day', async () => {
  const report = { remaining_percent: 40, remaining_share: 0.4, plan: 'pro', refreshes_at: '2026-12-01T00:00:00+00:00' }
  const reported = async (more: object) => {
    const balance = await readBalance({ normal_wallets: [], bonus_wallets: [], allowance: { ...report, ...more } })
    return balance.status === 'ready' ? balance.allowance : undefined
  }
  const left = { remainingPercent: 40, remainingShare: 0.4, plan: 'pro', refreshesAt: '2026-12-01T00:00:00+00:00' }
  await expect(reported({})).resolves.toEqual(left)
  await expect(reported({ plan_ends_at: '2026-12-01T00:00:00+00:00' }))
    .resolves.toEqual({ ...left, planEndsAt: '2026-12-01T00:00:00+00:00' })
  for (const plan_ends_at of [null, 'soon', 1_764_547_200]) {
    await expect(reported({ plan_ends_at }), String(plan_ends_at)).resolves.toEqual(left)
  }
})

it('projects the next bigger plan, with its price and media figures, and drops a malformed one', async () => {
  const nextPlan = { plan: 'max', monthly_cents: 4000, images: 800, music_minutes: 230 }
  const allowance = { remaining_percent: 0, remaining_share: 0, plan: 'pro', next_plan: nextPlan }
  await expect(readBalance({ normal_wallets: [], bonus_wallets: [], allowance })).resolves.toEqual({
    status: 'ready', value: [], bonusWallets: [],
    allowance: {
      remainingPercent: 0, remainingShare: 0, plan: 'pro',
      nextPlan: { plan: 'max', monthlyCents: 4000, images: 800, musicMinutes: 230 },
    },
  })
  for (const malformed of [{ ...nextPlan, plan: 'free' }, { ...nextPlan, monthly_cents: 0 }, { ...nextPlan, images: -1 }, { ...nextPlan, music_minutes: 2.5 }, 'max']) {
    const balance = await readBalance({ normal_wallets: [], bonus_wallets: [], allowance: { ...allowance, next_plan: malformed } })
    expect(balance.status === 'ready' ? balance.allowance : undefined, JSON.stringify(malformed))
      .toEqual({ remainingPercent: 0, remainingShare: 0, plan: 'pro' })
  }
})

it('projects the usage resets the account holds, and drops a malformed report', async () => {
  const allowance = { remaining_percent: 28, remaining_share: 0.284, plan: 'pro', usage_resets: { held: 2, next: 'a-reset', usable: true } }
  await expect(readBalance({ normal_wallets: [], bonus_wallets: [], allowance })).resolves.toEqual({
    status: 'ready', value: [], bonusWallets: [],
    allowance: { remainingPercent: 28, remainingShare: 0.284, plan: 'pro', usageResets: { held: 2, next: 'a-reset', usable: true } },
  })
  // The service leaves the report out while the account holds none, so a count of none is malformed too, and so is a
  // report that does not name the reset to use.
  const next = 'a-reset'
  for (const malformed of [
    { held: 0, next, usable: false }, { held: 1.5, next, usable: true }, { held: 1, next }, { held: '1', next, usable: true },
    { held: 1, usable: true }, { held: 1, next: '', usable: true }, { held: 1, next: 7, usable: true }, { held: 1, next: null, usable: true },
    null, 'two',
  ]) {
    const balance = await readBalance({ normal_wallets: [], bonus_wallets: [], allowance: { ...allowance, usage_resets: malformed } })
    expect(balance.status === 'ready' ? balance.allowance : undefined, JSON.stringify(malformed))
      .toEqual({ remainingPercent: 28, remainingShare: 0.284, plan: 'pro' })
  }
})

it('projects until which day the next usage reset works and what the resets were sent for', async () => {
  const allowance = { remaining_percent: 28, remaining_share: 0.284, plan: 'pro' }
  const next = 'a-reset'
  const read = async (usageResets: unknown) => {
    const balance = await readBalance({ normal_wallets: [], bonus_wallets: [], allowance: { ...allowance, usage_resets: usageResets } })
    return balance.status === 'ready' ? balance.allowance?.usageResets : undefined
  }
  const christmas = {
    id: '12', icon: 'christmas', title: 'Merry Christmas!', message: 'One reset for every plan.', expires_on: '2027-01-31',
  }
  const projected = {
    id: '12', icon: 'christmas', title: 'Merry Christmas!', message: 'One reset for every plan.', expiresOn: '2027-01-31',
  }
  await expect(read({ held: 2, next, usable: true, expires_on: '2027-01-31', promotions: [christmas, { id: '9', icon: 'heart', title: 'Thanks', message: '' }] }))
    .resolves.toEqual({
      held: 2, next, usable: true, expiresOn: '2027-01-31', promotions: [projected, { id: '9', icon: 'heart', title: 'Thanks' }],
    })
  // A drawing of a later version is a gift; a service with nothing to say leaves the members out or sends an empty list.
  await expect(read({ held: 1, next, usable: true, promotions: [{ ...christmas, icon: 'sparkler' }] }))
    .resolves.toEqual({ held: 1, next, usable: true, promotions: [{ ...projected, icon: 'gift' }] })
  await expect(read({ held: 1, next, usable: true, promotions: [] })).resolves.toEqual({ held: 1, next, usable: true })
  // A malformed reason takes only itself out, and a malformed list only the list.
  for (const malformed of [
    { ...christmas, id: 12 }, { ...christmas, id: '' }, { ...christmas, title: '' }, { id: '12', icon: 'gift' },
    { ...christmas, expires_on: 'January 31' }, { ...christmas, expires_on: '2027-02-30' }, null, 'christmas',
  ]) {
    await expect(read({ held: 1, next, usable: true, promotions: [malformed, christmas] }), JSON.stringify(malformed))
      .resolves.toEqual({ held: 1, next, usable: true, promotions: [projected] })
  }
  await expect(read({ held: 1, next, usable: true, promotions: { 0: christmas } })).resolves.toEqual({ held: 1, next, usable: true })
  await expect(read({ held: 1, next, usable: true, promotions: [{ ...christmas, message: 7 }] })).resolves
    .toEqual({ held: 1, next, usable: true, promotions: [{ id: '12', icon: 'christmas', title: 'Merry Christmas!', expiresOn: '2027-01-31' }] })
  // Without its last day a reset would read as one that never expires, so the whole report goes.
  for (const expires of ['January 31', '2027-01-31T00:00:00Z', '2027-02-30', 20270131, null]) {
    await expect(read({ held: 1, next, usable: true, expires_on: expires }), JSON.stringify(expires)).resolves.toBeUndefined()
  }
})

it('accepts the outcomes of using a usage reset, and refuses any other reply', () => {
  for (const outcome of ['used', 'full', 'already', 'none']) expect(usageResetOutcome({ outcome })).toBe(outcome)
  for (const reply of [{ outcome: 'later' }, {}, null, 'used']) {
    expect(() => usageResetOutcome(reply), JSON.stringify(reply)).toThrow(PlatformAuthError)
  }
})

it('ignores the dollar fields that services before the referral link sent', async () => {
  // Earlier services sent credits as a share of one recharge and the recharge's price in whole dollars; the app reads neither.
  const allowance = {
    remaining_percent: 38, remaining_share: 0.383, refreshes_at: '2026-12-01T00:00:00Z', credits_percent: 85,
    auto_recharge: { enabled: true, charge_usd: 10, failure: null },
  }
  await expect(readBalance({ normal_wallets: [], bonus_wallets: [], allowance })).resolves.toEqual({
    status: 'ready', value: [], bonusWallets: [],
    allowance: { remainingPercent: 38, remainingShare: 0.383, refreshesAt: '2026-12-01T00:00:00Z', autoRecharge: { enabled: true } },
  })
})

it('projects the Unlimited tier, and drops a malformed flag', async () => {
  const allowance = { remaining_percent: 100, remaining_share: 1, refreshes_at: '2026-12-01T00:00:00Z', unlimited: true }
  await expect(readBalance({ normal_wallets: [], bonus_wallets: [], allowance })).resolves.toMatchObject({
    allowance: { remainingPercent: 100, remainingShare: 1, unlimited: true },
  })
  for (const unlimited of [false, 'yes']) {
    const balance = await readBalance({ normal_wallets: [], bonus_wallets: [], allowance: { ...allowance, unlimited } })
    expect(balance.status === 'ready' && balance.allowance?.unlimited, String(unlimited)).toBeUndefined()
  }
})

it('projects the plan and whether the usage is used up, and drops malformed ones', async () => {
  const allowance = { remaining_percent: 0, remaining_share: 0, refreshes_at: '2026-12-01T00:00:00Z', plan: 'free', used_up: true }
  await expect(readBalance({ normal_wallets: [], bonus_wallets: [], allowance })).resolves.toEqual({
    status: 'ready', value: [], bonusWallets: [],
    allowance: { remainingPercent: 0, remainingShare: 0, refreshesAt: '2026-12-01T00:00:00Z', plan: 'free', usedUp: true },
  })
  const malformed = await readBalance({ normal_wallets: [], bonus_wallets: [], allowance: { ...allowance, plan: 'gold', used_up: 'yes' } })
  expect(malformed.status === 'ready' ? malformed.allowance : undefined)
    .toEqual({ remainingPercent: 0, remainingShare: 0, refreshesAt: '2026-12-01T00:00:00Z' })
  const ultra = await readBalance({ normal_wallets: [], bonus_wallets: [], allowance: { ...allowance, plan: 'ultra' } })
  expect(ultra.status === 'ready' ? ultra.allowance?.plan : undefined).toBe('ultra')
})

const offerLink = { url: 'https://platform.example/upgrade?plan=pro_offer', monthly_cents: 1000 }
const freeAllowance = { remaining_percent: 80, remaining_share: 0.8, plan: 'free' }

it.each([
  [{ kind: 'first_month_price', first_month_cents: 100 }, { kind: 'first-month-price', firstMonthCents: 100 }],
  [{ kind: 'first_month_percent_off', percent_off: 50 }, { kind: 'first-month-percent-off', percentOff: 50 }],
  [{ kind: 'full_price' }, { kind: 'full-price' }],
])('projects the Pro offer %j', async (offer, projected) => {
  const allowance = { ...freeAllowance, pro_offer: { ...offerLink, ...offer } }
  await expect(readBalance({ normal_wallets: [], bonus_wallets: [], allowance })).resolves.toEqual({
    status: 'ready', value: [], bonusWallets: [],
    allowance: {
      remainingPercent: 80, remainingShare: 0.8, plan: 'free',
      proOffer: { url: 'https://platform.example/upgrade?plan=pro_offer', monthlyCents: 1000, ...projected },
    },
  })
})

it('says while the Pro offer should keep quiet, and only then', async () => {
  const quiet = async (value: unknown): Promise<unknown> => {
    const allowance = { ...freeAllowance, pro_offer: { ...offerLink, kind: 'full_price', quiet: value } }
    const balance = await readBalance({ normal_wallets: [], bonus_wallets: [], allowance })
    return balance.status === 'ready' ? balance.allowance?.proOffer : undefined
  }
  const offer = { url: 'https://platform.example/upgrade?plan=pro_offer', monthlyCents: 1000, kind: 'full-price' }
  await expect(quiet(true)).resolves.toEqual({ ...offer, quiet: true })
  for (const value of [false, undefined, 'yes']) await expect(quiet(value), String(value)).resolves.toEqual(offer)
})

it('projects the checkout question, and drops a malformed one and keeps the allowance', async () => {
  const question = async (value: unknown): Promise<unknown> => {
    const allowance = { ...freeAllowance, checkout_question: value }
    const balance = await readBalance({ normal_wallets: [], bonus_wallets: [], allowance })
    return balance.status === 'ready' ? balance.allowance : undefined
  }
  const allowance = { remainingPercent: 80, remainingShare: 0.8, plan: 'free' }
  await expect(question({ visit: 'visit-1', plan: 'max' })).resolves.toEqual({ ...allowance, checkoutQuestion: { visit: 'visit-1', plan: 'max' } })
  for (const malformed of [{ visit: '', plan: 'pro' }, { visit: 'visit-1', plan: 'free' }, { plan: 'pro' }, 'visit-1', null]) {
    await expect(question(malformed), JSON.stringify(malformed)).resolves.toEqual(allowance)
  }
})

it('takes what an answer to the checkout question leads to, only on the service\'s own plans page', () => {
  const origin = 'https://platform.example'
  const url = `${origin}/upgrade?plan=pro_offer&auto_recharge=off`
  const offer = { url, plan: 'pro', kind: 'first_month_percent_off', percent_off: 50, monthly_cents: 1000 }
  const projected = { url, plan: 'pro', kind: 'first-month-percent-off', percentOff: 50, monthlyCents: 1000 }
  expect(checkoutFollowUp({ outcome: 'kept' }, origin)).toEqual({ outcome: 'kept' })
  expect(checkoutFollowUp({ outcome: 'gone' }, origin)).toEqual({ outcome: 'gone' })
  expect(checkoutFollowUp({ outcome: 'kept', offer, decline: 'funds', ways: ['Apple Pay', 'Link'] }, origin))
    .toEqual({ outcome: 'kept', offer: projected, decline: 'funds', ways: ['Apple Pay', 'Link'] })
  // A reason that this version does not know is a declined card all the same; malformed other members are left out.
  expect(checkoutFollowUp({ outcome: 'kept', offer, decline: 'stolen_card', ways: [] }, origin))
    .toEqual({ outcome: 'kept', offer: projected, decline: 'declined' })
  expect(checkoutFollowUp({ outcome: 'kept', offer: { ...offer, percent_off: 0 }, ways: 'Link' }, origin)).toEqual({ outcome: 'kept' })
  for (const elsewhere of ['https://checkout.stripe.com/c/pay/cs_test_1', `${origin}/account`, 'not a url']) {
    expect(checkoutFollowUp({ outcome: 'kept', offer: { ...offer, url: elsewhere } }, origin), elsewhere).toEqual({ outcome: 'kept' })
  }
  for (const malformed of [{ outcome: 'later' }, {}, null]) {
    expect(() => checkoutFollowUp(malformed, origin), JSON.stringify(malformed)).toThrow(PlatformAuthError)
  }
})

it('projects a cancelled plan, and drops a malformed one and keeps the allowance', async () => {
  const cancelled = async (value: unknown): Promise<unknown> => {
    const allowance = { remaining_percent: 38, remaining_share: 0.383, plan: 'pro', resubscribe: value }
    const balance = await readBalance({ normal_wallets: [], bonus_wallets: [], allowance })
    return balance.status === 'ready' ? balance.allowance : undefined
  }
  const allowance = { remainingPercent: 38, remainingShare: 0.383, plan: 'pro' }
  const running = { plan: 'pro', ended: false, monthly_cents: 1000, ends_at: '2027-01-14T18:00:00+00:00' }
  const projected = { plan: 'pro', ended: false, monthlyCents: 1000, endsAt: '2027-01-14T18:00:00+00:00' }
  await expect(cancelled(running)).resolves.toEqual({ ...allowance, cancelledPlan: projected })
  await expect(cancelled({ plan: 'ultra', ended: true, monthly_cents: 20000 })).resolves
    .toEqual({ ...allowance, cancelledPlan: { plan: 'ultra', ended: true, monthlyCents: 20000 } })
  // A day that cannot be read is left out; whatever says what a press charges is not.
  await expect(cancelled({ ...running, ends_at: 'soon' })).resolves
    .toEqual({ ...allowance, cancelledPlan: { plan: 'pro', ended: false, monthlyCents: 1000 } })
  for (const malformed of [{ ...running, plan: 'free' }, { ...running, ended: 'yes' }, { ...running, monthly_cents: 0 }, { plan: 'pro' }, 'pro', null]) {
    await expect(cancelled(malformed), JSON.stringify(malformed)).resolves.toEqual(allowance)
  }
})

it('projects the cancel question, and drops a malformed one and keeps the allowance', async () => {
  const question = async (value: unknown): Promise<unknown> => {
    const allowance = { ...freeAllowance, cancel_question: value }
    const balance = await readBalance({ normal_wallets: [], bonus_wallets: [], allowance })
    return balance.status === 'ready' ? balance.allowance : undefined
  }
  const allowance = { remainingPercent: 80, remainingShare: 0.8, plan: 'free' }
  await expect(question({ cancellation: 'cancellation-1', plan: 'max' })).resolves
    .toEqual({ ...allowance, cancelQuestion: { cancellation: 'cancellation-1', plan: 'max' } })
  for (const malformed of [{ cancellation: '', plan: 'pro' }, { cancellation: 'cancellation-1', plan: 'free' }, { plan: 'pro' }, 'cancellation-1', null]) {
    await expect(question(malformed), JSON.stringify(malformed)).resolves.toEqual(allowance)
  }
})

it('projects how the open payment for the plan stands, and drops a malformed one and keeps the allowance', async () => {
  const payment = async (value: unknown): Promise<unknown> => {
    const allowance = { remaining_percent: 0, remaining_share: 0, plan: 'max', used_up: true, plan_payment: value }
    const balance = await readBalance({ normal_wallets: [], bonus_wallets: [], allowance })
    return balance.status === 'ready' ? balance.allowance : undefined
  }
  const allowance = { remainingPercent: 0, remainingShare: 0, plan: 'max', usedUp: true }
  const open = { state: 'failed', plan: 'max', last_day: '2027-01-14' }
  for (const [state, told] of [['failed', 'failed'], ['confirm', 'confirm'], ['on_its_way', 'on-its-way'], ['ending', 'ending']]) {
    await expect(payment({ ...open, state }), state).resolves
      .toEqual({ ...allowance, planPayment: { state: told, plan: 'max', lastDay: '2027-01-14' } })
  }
  // Only while the rest of the month's usage waits for it.
  await expect(payment({ ...open, holds_usage: true })).resolves
    .toEqual({ ...allowance, planPayment: { state: 'failed', plan: 'max', lastDay: '2027-01-14', holdsUsage: true } })
  for (const holds_usage of [false, 'yes']) {
    await expect(payment({ ...open, holds_usage }), String(holds_usage)).resolves
      .toEqual({ ...allowance, planPayment: { state: 'failed', plan: 'max', lastDay: '2027-01-14' } })
  }
  for (const malformed of [
    { ...open, state: 'refunded' }, { ...open, plan: 'free' }, { ...open, last_day: '2027-01-14T00:00:00Z' }, { ...open, last_day: '' },
    { state: 'failed', plan: 'max' }, 'failed', null,
  ]) {
    await expect(payment(malformed), JSON.stringify(malformed)).resolves.toEqual(allowance)
  }
})

it('takes what became of an answer to the cancel question, and refuses a malformed reply', () => {
  expect(cancelFollowUp({ outcome: 'kept' })).toEqual({ outcome: 'kept' })
  expect(cancelFollowUp({ outcome: 'gone' })).toEqual({ outcome: 'gone' })
  for (const malformed of [{ outcome: 'later' }, {}, null]) {
    expect(() => cancelFollowUp(malformed), JSON.stringify(malformed)).toThrow(PlatformAuthError)
  }
})

it('takes what became of a cancelled plan, and a page only when it is the service\'s own plans page', () => {
  const origin = 'https://platform.example'
  const renews_at = '2027-01-14T18:00:00+00:00'
  for (const outcome of ['renews', 'started', 'already']) {
    expect(resubscribed({ outcome, plan: 'pro', renews_at }, origin), outcome).toEqual({ outcome, plan: 'pro', renewsAt: renews_at })
    // Without a day that can be read, the plan is taken up again all the same.
    expect(resubscribed({ outcome, plan: 'pro', renews_at: 'soon' }, origin), outcome).toEqual({ outcome, plan: 'pro' })
  }
  expect(resubscribed({ outcome: 'changed' }, origin)).toEqual({ outcome: 'changed' })
  const url = `${origin}/upgrade?plan=pro`
  expect(resubscribed({ outcome: 'page', url }, origin)).toEqual({ outcome: 'page', url })
  for (const malformed of [
    { outcome: 'page', url: 'https://checkout.stripe.com/c/pay/cs_test_1' }, { outcome: 'page', url: `${origin}/account` }, { outcome: 'page' },
    { outcome: 'renews', plan: 'free' }, { outcome: 'started' }, { outcome: 'later', plan: 'pro' }, {}, null,
  ]) {
    expect(() => resubscribed(malformed, origin), JSON.stringify(malformed)).toThrow(PlatformAuthError)
  }
})

it.each([
  { ...offerLink, url: 'https://elsewhere.example/upgrade?plan=pro_offer', kind: 'full_price' },
  { ...offerLink, url: 'https://platform.example/account', kind: 'full_price' },
  { ...offerLink, url: 'https://platform.example/upgrade#pay', kind: 'full_price' },
  { ...offerLink, kind: 'free_days', free_days: 14 },
  { ...offerLink, kind: 'first_month_price' },
  { ...offerLink, kind: 'first_month_percent_off', percent_off: 150 },
  { ...offerLink, monthly_cents: 0, kind: 'full_price' },
  'free',
])('drops a Pro offer elsewhere or malformed, and keeps the allowance: %j', async (offer) => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const balance = await readBalance({ normal_wallets: [], bonus_wallets: [], allowance: { ...freeAllowance, pro_offer: offer } })
  expect(balance.status === 'ready' ? balance.allowance : undefined).toEqual({ remainingPercent: 80, remainingShare: 0.8, plan: 'free' })
})

it.each([
  { credits_allowance_percent: -1, auto_recharge: { enabled: 'yes', failure: null } },
  { credits_allowance_percent: 8.5, auto_recharge: { enabled: true, failure: 7 } },
  { credits_allowance_percent: '85%', auto_recharge: { enabled: true } },
])('drops a malformed credits or switch report and keeps the allowance: %j', async (members) => {
  const allowance = { remaining_percent: 38, remaining_share: 0.383, refreshes_at: '2026-12-01T00:00:00Z', ...members }
  await expect(readBalance({ normal_wallets: [], bonus_wallets: [], allowance })).resolves.toEqual({
    status: 'ready', value: [], bonusWallets: [],
    allowance: { remainingPercent: 38, remainingShare: 0.383, refreshesAt: '2026-12-01T00:00:00Z' },
  })
})

it('accepts a switch reply whose card page is the service\'s own, and refuses any other', () => {
  const origin = 'https://platform.example'
  const card = `${origin}/billing/checkout?session_id=cs_test_1`
  expect(autoRechargeChange({ enabled: true, card_url: null }, origin, false)).toEqual({ enabled: true })
  expect(autoRechargeChange({ enabled: false, card_url: card }, origin, false)).toEqual({ enabled: false, cardUrl: card })
  // A development proxy maps the page to the configured origin, as it maps the sign-in pages.
  expect(autoRechargeChange({ enabled: false, card_url: 'https://proxy.example/billing/checkout?session_id=cs_1' }, origin, true))
    .toEqual({ enabled: false, cardUrl: `${origin}/billing/checkout?session_id=cs_1` })
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  for (const reply of [
    { enabled: false, card_url: 'https://checkout.stripe.com/c/pay/cs_test_1' },
    { enabled: false, card_url: `${origin}/upgrade` },
    { enabled: false, card_url: 'not a url' },
    { enabled: 'no', card_url: null },
    null,
  ]) {
    expect(() => autoRechargeChange(reply, origin, false), JSON.stringify(reply)).toThrow(PlatformAuthError)
  }
  error.mockRestore()
})

it('projects what the account can buy once, with auto recharge\'s terms and whether usage runs low, and drops a malformed one', async () => {
  const onceOf = async (buy_credits: unknown) => {
    const balance = await readBalance({
      normal_wallets: [], bonus_wallets: [],
      allowance: { remaining_percent: 0, remaining_share: 0, plan: 'pro', used_up: true, buy_credits },
    })
    expect(balance.status === 'ready' ? balance.allowance?.usedUp : undefined, JSON.stringify(buy_credits)).toBe(true)
    return balance.status === 'ready' ? balance.allowance?.buyCredits : undefined
  }
  const once = { cents: 1000, images: 160, music_minutes: 45 }
  const offered = { cents: 1000, images: 160, musicMinutes: 45 }
  const each_time = { below_cents: 100, charge_cents: 1000, limit_cents: 2000 }
  await expect(onceOf({ ...once, each_time })).resolves.toEqual({
    ...offered, eachTime: { belowCents: 100, chargeCents: 1000, limitCents: 2000 },
  })
  // While auto recharge is on, the service names no terms for it, and malformed ones offer no box.
  await expect(onceOf(once)).resolves.toEqual(offered)
  for (const wrong of [null, {}, { ...each_time, limit_cents: undefined }, { ...each_time, charge_cents: '1000' }]) {
    await expect(onceOf({ ...once, each_time: wrong }), JSON.stringify(wrong)).resolves.toEqual(offered)
  }
  // The service says so while the usage runs low, and nothing else.
  await expect(onceOf({ ...once, low: true })).resolves.toEqual({ ...offered, low: true })
  for (const low of [false, null, 'true', 1]) {
    await expect(onceOf({ ...once, low }), String(low)).resolves.toEqual(offered)
  }
  for (const wrong of [undefined, null, {}, { ...once, cents: 0 }, { ...once, cents: '1000' }, { ...once, images: undefined }]) {
    await expect(onceOf(wrong), JSON.stringify(wrong)).resolves.toBeUndefined()
  }
})

it('accepts what became of a purchase, with a page only when it is the service\'s own', () => {
  const origin = 'https://platform.example'
  for (const outcome of ['bought', 'pending', 'changed', 'unknown']) {
    expect(creditsBought({ outcome, auto_recharge: false }, origin, false)).toEqual({ outcome, autoRecharge: false })
  }
  expect(creditsBought({ outcome: 'bought', auto_recharge: true }, origin, false)).toEqual({ outcome: 'bought', autoRecharge: true })
  const page = `${origin}/billing/checkout?session_id=cs_test_1`
  expect(creditsBought({ outcome: 'page', auto_recharge: false, url: page }, origin, false)).toEqual({ outcome: 'page', url: page })
  expect(creditsBought({ outcome: 'page', auto_recharge: false, url: 'https://proxy.example/billing/checkout?session_id=cs_1' }, origin, true))
    .toEqual({ outcome: 'page', url: `${origin}/billing/checkout?session_id=cs_1` })
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  for (const reply of [
    { outcome: 'page', auto_recharge: false, url: 'https://checkout.stripe.com/c/pay/cs_test_1' },
    { outcome: 'page', auto_recharge: false, url: `${origin}/upgrade` },
    { outcome: 'page', auto_recharge: false },
    { outcome: 'bought' }, { outcome: 'later', auto_recharge: false }, {}, null,
  ]) {
    expect(() => creditsBought(reply, origin, false), JSON.stringify(reply)).toThrow(PlatformAuthError)
  }
  error.mockRestore()
})

it('projects the referral link on the service\'s own front page, and drops any other', async () => {
  const link = 'https://platform.example/?ref=k3x9q2mw'
  await expect(readBalance({ normal_wallets: [], bonus_wallets: [], referral: { url: link, joined: 2, on_the_way: 3 } }))
    .resolves.toEqual({ status: 'ready', value: [], bonusWallets: [], referral: { url: link, joined: 2, onTheWay: 3 } })
  // A service before the count of friends on the way sends none, and a malformed count drops alone.
  for (const sent of [{}, { on_the_way: null }, { on_the_way: -1 }, { on_the_way: 1.5 }, { on_the_way: 'three' }]) {
    const read = await readBalance({ normal_wallets: [], bonus_wallets: [], referral: { url: link, joined: 2, ...sent } })
    expect(read, JSON.stringify(sent)).toStrictEqual({
      status: 'ready', value: [], bonusWallets: [], referral: { url: link, joined: 2 },
    })
  }
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  for (const referral of [
    { url: 'https://elsewhere.example/?ref=k3x9q2mw', joined: 0 },
    { url: 'https://platform.example/signup?ref=k3x9q2mw', joined: 0 },
    { url: 'https://platform.example/?ref=k3x9q2mw&next=/upgrade', joined: 0 },
    { url: 'https://platform.example/?ref=<script>', joined: 0 },
    { url: 'https://platform.example/', joined: 0 },
    { url: 'javascript:alert(1)', joined: 0 },
    { url: link, joined: -1 },
    { url: link },
    'k3x9q2mw',
  ]) {
    await expect(readBalance({ normal_wallets: [], bonus_wallets: [], referral }), JSON.stringify(referral))
      .resolves.toEqual({ status: 'ready', value: [], bonusWallets: [] })
  }
  error.mockRestore()
})
