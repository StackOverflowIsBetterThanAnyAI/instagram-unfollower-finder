import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadCore, makeUsers, ZERO_POLICY } from './helpers.js'

const IUF = loadCore()
const { scan, errors } = IUF

function paged(users, size) {
    const pages = []
    for (let i = 0; i < users.length; i += size) {
        pages.push(users.slice(i, i + size))
    }
    return pages.length ? pages : [[]]
}

function fakeClient({ following, followers, size = 50, failures = [] }) {
    const calls = []
    const queue = [...failures]
    const lists = {
        following: paged(following, size),
        followers: paged(followers, size),
    }
    return {
        calls,
        async getFriendshipPage(kind, id, maxId) {
            calls.push([kind, id, maxId])
            const next = queue.shift()
            if (next) {
                throw next
            }
            const index = maxId ? Number(maxId) : 0
            const pages = lists[kind]
            return {
                users: pages[index],
                nextMaxId: index + 1 < pages.length ? String(index + 1) : null,
            }
        },
    }
}

function deps(client, extra = {}) {
    const sleeps = []
    return {
        sleeps,
        deps: {
            client,
            policy: ZERO_POLICY,
            random: () => 0.5,
            sleep: async (ms, reason) => {
                sleeps.push([ms, reason])
            },
            ...extra,
        },
    }
}

test('collects all pages of both lists of the given account', async () => {
    const following = makeUsers('f', 120)
    const followers = makeUsers('g', 75, 500)
    const client = fakeClient({ following, followers })
    const { deps: d } = deps(client)
    const result = await scan.runScan(d, { userId: '42' })

    assert.equal(result.userId, '42')
    assert.equal(result.following.length, 120)
    assert.equal(result.followers.length, 75)
    assert.equal(result.requests, 3 + 2)
    assert.deepEqual(result.complete, { following: true, followers: true })
    assert.ok(client.calls.every(([, id]) => id === '42'))
})

test('needs a numeric account id and makes no request without one', async () => {
    const client = fakeClient({ following: [], followers: [] })
    const { deps: d } = deps(client)
    await assert.rejects(
        scan.runScan(d, { userId: '' }),
        (err) => err.code === 'NO_TARGET'
    )
    assert.deepEqual(client.calls, [])
})

test('uses the previous scan sizes for progress and ETA', async () => {
    const events = []
    const client = fakeClient({
        following: makeUsers('f', 100),
        followers: makeUsers('g', 100, 500),
    })
    const { deps: d } = deps(client, { onProgress: (p) => events.push(p) })
    await scan.runScan(d, {
        userId: '1',
        expectedFollowers: 100,
        expectedFollowing: 100,
    })
    assert.equal(events[0].expectedRequests, 4)
    assert.equal(events[0].expected, 100)
})

test('without a previous scan, progress reports counts only', async () => {
    const events = []
    const client = fakeClient({ following: makeUsers('f', 3), followers: [] })
    const { deps: d } = deps(client, { onProgress: (p) => events.push(p) })
    await scan.runScan(d, { userId: '1' })
    assert.equal(events[0].expectedRequests, null)
    assert.equal(events[0].expected, null)
    assert.equal(events[0].fetched, 3)
})

test('backs off and retries after a rate limit', async () => {
    const client = fakeClient({
        following: makeUsers('f', 10),
        followers: makeUsers('g', 10),
        failures: [null, new errors.RateLimitError()],
    })
    const { deps: d, sleeps } = deps(client)
    const result = await scan.runScan(d, { userId: '1' })
    assert.equal(result.followers.length, 10)
    assert.ok(sleeps.some(([, reason]) => reason === 'backoff'))
})

test('gives up after the last back-off instead of hammering Instagram', async () => {
    const client = fakeClient({
        following: [],
        followers: [],
        failures: [
            new errors.RateLimitError(),
            new errors.RateLimitError(),
            new errors.RateLimitError(),
        ],
    })
    const { deps: d } = deps(client)
    await assert.rejects(
        scan.runScan(d, { userId: '1' }),
        /Gave up after 3 attempts/
    )
})

test('never retries a checkpoint', async () => {
    const client = fakeClient({
        following: [],
        followers: [],
        failures: [new errors.CheckpointError()],
    })
    const { deps: d } = deps(client)
    await assert.rejects(
        scan.runScan(d, { userId: '1' }),
        errors.CheckpointError
    )
    assert.equal(client.calls.length, 1)
})

test('stops at the request cap', async () => {
    const client = fakeClient({
        following: makeUsers('f', 100),
        followers: [],
        size: 1,
    })
    const { deps: d } = deps(client, {
        policy: { ...ZERO_POLICY, maxRequests: 20 },
    })
    await assert.rejects(
        scan.runScan(d, { userId: '1' }),
        (err) => err.code === 'REQUEST_CAP'
    )
})

test('a repeated cursor ends the list and marks it incomplete', async () => {
    const client = fakeClient({ following: [], followers: [] })
    client.getFriendshipPage = async (kind) => ({
        users: makeUsers(kind, 2),
        nextMaxId: 'SAME',
    })
    const { deps: d } = deps(client)
    const result = await scan.runScan(d, { userId: '1' })
    assert.equal(result.following.length, 2)
    assert.deepEqual(result.complete, { following: false, followers: false })
})

test('cancellation stops the scan', async () => {
    let cancelled = false
    const client = fakeClient({
        following: makeUsers('f', 10),
        followers: [],
        size: 1,
    })
    const original = client.getFriendshipPage
    client.getFriendshipPage = async (...args) => {
        cancelled = true
        return original(...args)
    }
    const { deps: d } = deps(client, { isCancelled: () => cancelled })
    await assert.rejects(
        scan.runScan(d, { userId: '1' }),
        errors.CancelledError
    )
})

test('rejects an account id that is not numeric', async () => {
    const client = fakeClient({ following: [], followers: [] })
    const { deps: d } = deps(client)
    await assert.rejects(
        scan.runScan(d, { userId: '12abc' }),
        (err) => err.code === 'NO_TARGET'
    )
    assert.deepEqual(client.calls, [])
})

test("the give-up error keeps the reason and Instagram's raw answer", async () => {
    const limited = () =>
        new errors.RateLimitError(undefined, { details: { status: 429 } })
    const client = fakeClient({
        following: [],
        followers: [],
        failures: [limited(), limited(), limited()],
    })
    const { deps: d } = deps(client)
    const err = await scan.runScan(d, { userId: '1' }).catch((e) => e)
    assert.equal(err.code, 'RATE_LIMITED')
    assert.equal(err.details.status, 429)
})

test('reports the pause before each retry', async () => {
    const events = []
    const client = fakeClient({
        following: [],
        followers: [],
        failures: [new errors.TransientError()],
    })
    const { deps: d, sleeps } = deps(client, {
        onProgress: (p) => events.push(p),
    })
    await scan.runScan(d, { userId: '1' })
    const cooldown = events.find((e) => e.phase === 'cooldown')
    assert.equal(cooldown.attempt, 1)
    assert.equal(cooldown.maxAttempts, ZERO_POLICY.backoffMs.length + 1)
    assert.equal(cooldown.reason, 'TRANSIENT')
    assert.ok(
        sleeps.some(([ms, r]) => r === 'backoff' && ms === cooldown.waitMs)
    )
})
