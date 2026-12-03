// Regression tests: after Instagram slows us down, the scan must keep
// moving (or fail clearly) instead of stalling with a frozen progress bar.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadCore, makeUsers, ZERO_POLICY } from './helpers.js'

const IUF = loadCore()
const { scan, errors } = IUF

function client({ following, hangOnCall = new Set(), failOnCall = new Map() }) {
    let n = 0
    return {
        async getFriendshipPage(kind, id, maxId) {
            n++
            if (hangOnCall.has(n)) {
                return new Promise(() => {})
            } // never answers
            if (failOnCall.has(n)) {
                throw failOnCall.get(n)
            }
            if (kind === 'followers') {
                return { users: [], nextMaxId: null }
            }
            const i = maxId ? Number(maxId) : 0
            return {
                users: following.slice(i, i + 1),
                nextMaxId: i + 1 < following.length ? String(i + 1) : null,
            }
        },
    }
}

test('a request that never answers times out and is retried', async () => {
    const events = []
    const result = await scan.runScan(
        {
            client: client({
                following: makeUsers('f', 3),
                hangOnCall: new Set([2]),
            }),
            policy: { ...ZERO_POLICY, requestTimeoutMs: 20 },
            random: () => 0.5,
            sleep: async () => {},
            onProgress: (p) => events.push(p),
        },
        { userId: '1' }
    )
    assert.equal(result.following.length, 3)
    const cooldown = events.find((e) => e.phase === 'cooldown')
    assert.equal(cooldown.reason, 'TIMEOUT')
    assert.ok(events.some((e) => e.phase === 'retrying' && e.attempt === 1))
})

test('a request that never answers gives up with a clear error, not a hang', async () => {
    await assert.rejects(
        scan.runScan(
            {
                client: client({
                    following: makeUsers('f', 3),
                    hangOnCall: new Set([1, 2, 3]),
                }),
                policy: { ...ZERO_POLICY, requestTimeoutMs: 20 },
                random: () => 0.5,
                sleep: async () => {},
            },
            { userId: '1' }
        ),
        /did not answer.*Gave up after 3 attempts/
    )
})

test('progress keeps reporting after a rate limit, and pauses get longer', async () => {
    const events = []
    const sleeps = []
    const policy = {
        ...ZERO_POLICY,
        minDelayMs: 100,
        maxDelayMs: 100,
        slowdownFactor: 2,
    }
    await scan.runScan(
        {
            client: client({
                following: makeUsers('f', 5),
                failOnCall: new Map([[2, new errors.RateLimitError()]]),
            }),
            policy,
            random: () => 0.5,
            sleep: async (ms, reason) => sleeps.push([ms, reason]),
            onProgress: (p) => events.push(p),
        },
        { userId: '1' }
    )
    const pacingSleeps = sleeps
        .filter(([, r]) => r === 'pacing')
        .map(([ms]) => ms)
    assert.deepEqual(
        pacingSleeps.slice(0, 1),
        [100],
        'normal pace before the limit'
    )
    assert.ok(pacingSleeps.length > 1, 'more requests after the limit')
    assert.ok(
        pacingSleeps.slice(1).every((ms) => ms === 200),
        'doubled pace after the limit'
    )

    const afterCooldown = events.slice(
        events.findIndex((e) => e.phase === 'cooldown') + 1
    )
    const fetchedLater = afterCooldown
        .filter((e) => e.phase === 'following')
        .map((e) => e.fetched)
    assert.deepEqual(
        fetchedLater,
        [2, 3, 4, 5],
        'progress continues after the pause'
    )
    assert.ok(
        afterCooldown.every((e) => e.phase !== 'following' || e.slowedDown)
    )
})
