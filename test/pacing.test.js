import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadCore } from './helpers.js'

const IUF = loadCore()
const { pacing, api } = IUF
const policy = pacing.DEFAULT_POLICY

test('first request is immediate, later ones wait, bursts add a long pause', () => {
    assert.equal(
        pacing.delayBefore(0, policy, () => 0.5),
        0
    )
    const normal = pacing.delayBefore(1, policy, () => 0.5)
    assert.ok(normal >= policy.minDelayMs && normal <= policy.maxDelayMs)
    const burst = pacing.delayBefore(policy.burstSize, policy, () => 0.5)
    assert.ok(burst >= policy.minDelayMs + policy.burstPauseMinMs)
})

test('delays stay within the configured range for any random value', () => {
    for (const r of [0, 0.5, 0.999]) {
        const ms = pacing.delayBefore(3, policy, () => r)
        assert.ok(
            ms >= policy.minDelayMs && ms <= policy.maxDelayMs,
            `${r}: ${ms}`
        )
    }
})

test('the slowdown factor scales delays', () => {
    assert.equal(
        pacing.delayBefore(1, policy, () => 0.5, 2),
        2 * pacing.delayBefore(1, policy, () => 0.5)
    )
})

test('back-offs grow, have ±15 % jitter and run out', () => {
    policy.backoffMs.forEach((base, attempt) => {
        const low = pacing.backoffFor(attempt, policy, () => 0)
        const high = pacing.backoffFor(attempt, policy, () => 1)
        assert.equal(low, Math.round(base * 0.85))
        assert.equal(high, Math.round(base * 1.15))
    })
    assert.ok(
        policy.backoffMs.every(
            (ms, i) => i === 0 || ms > policy.backoffMs[i - 1]
        )
    )
    assert.equal(pacing.backoffFor(policy.backoffMs.length, policy), null)
})

test('a 1,500 / 1,500 account fits under the request cap and takes minutes, not hours', () => {
    const requests = Math.ceil(1500 / api.PAGE_SIZE) * 2
    assert.ok(requests < policy.maxRequests)
    const ms = pacing.estimateScanMs(requests)
    assert.ok(
        ms > 2 * 60 * 1000 && ms < 15 * 60 * 1000,
        `estimate was ${ms} ms`
    )
})

test('the estimate is zero when nothing is left and scales with the slowdown', () => {
    assert.equal(pacing.estimateScanMs(0), 0)
    assert.equal(pacing.estimateScanMs(1), 0)
    assert.equal(
        pacing.estimateScanMs(20, policy, 2),
        2 * pacing.estimateScanMs(20)
    )
})
