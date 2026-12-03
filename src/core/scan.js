;(function (IUF) {
    'use strict'

    const { CancelledError, IufError, TransientError, isRetryable } = IUF.errors
    const pacing = IUF.pacing

    async function runScan(deps, target) {
        const {
            client,
            sleep,
            isCancelled = () => false,
            onProgress = () => {},
            random = Math.random,
            policy = pacing.DEFAULT_POLICY,
        } = deps

        const userId = String(target.userId || '')
        if (!/^\d+$/.test(userId)) {
            throw new IufError('No account to scan.', { code: 'NO_TARGET' })
        }

        let requestCount = 0
        let slowdown = 1

        function checkCancelled() {
            if (isCancelled()) {
                throw new CancelledError()
            }
        }

        // A request that never answers (frozen tab, stalled connection) must
        // not stall the scan forever: give up on it and retry later.
        function withTimeout(promise) {
            const ms = policy.requestTimeoutMs
            if (!ms) {
                return promise
            }
            let timer
            const timeout = new Promise((_, reject) => {
                timer = setTimeout(
                    () =>
                        reject(
                            new TransientError(
                                `Instagram did not answer within ${Math.round(ms / 1000)} s.`,
                                { code: 'TIMEOUT' }
                            )
                        ),
                    ms
                )
            })
            return Promise.race([promise, timeout]).finally(() =>
                clearTimeout(timer)
            )
        }

        async function call(label, fn) {
            const maxAttempts = policy.backoffMs.length + 1
            for (let attempt = 0; ; attempt++) {
                checkCancelled()
                if (requestCount >= policy.maxRequests) {
                    throw new IufError(
                        `Stopped after ${policy.maxRequests} requests to protect your account. This account may be too large for a safe scan.`,
                        { code: 'REQUEST_CAP' }
                    )
                }
                const wait = pacing.delayBefore(
                    requestCount,
                    policy,
                    random,
                    slowdown
                )
                if (wait > 0) {
                    await sleep(wait, 'pacing')
                }
                checkCancelled()
                requestCount++
                if (attempt > 0) {
                    onProgress({
                        phase: 'retrying',
                        label,
                        attempt,
                        maxAttempts,
                    })
                }
                try {
                    return await withTimeout(fn())
                } catch (err) {
                    if (!isRetryable(err)) {
                        throw err
                    }
                    slowdown = policy.slowdownFactor || 1
                    const backoff = pacing.backoffFor(attempt, policy, random)
                    if (backoff === null) {
                        throw new IufError(
                            `${err.message} Gave up after ${attempt + 1} attempts to protect your account. Try again in a few hours.`,
                            { code: err.code, cause: err, details: err.details }
                        )
                    }
                    onProgress({
                        phase: 'cooldown',
                        label,
                        attempt: attempt + 1,
                        maxAttempts,
                        waitMs: backoff,
                        resumeAt: Date.now() + backoff,
                        reason: err.code,
                        message: err.message,
                        details: err.details,
                    })
                    await sleep(backoff, 'backoff')
                }
            }
        }

        const pageSize = IUF.api.PAGE_SIZE
        const known =
            Number.isInteger(target.expectedFollowers) &&
            Number.isInteger(target.expectedFollowing)
        const expectedRequests = known
            ? Math.max(1, Math.ceil(target.expectedFollowing / pageSize)) +
              Math.max(1, Math.ceil(target.expectedFollowers / pageSize))
            : null

        // `complete` is true only when Instagram said "no more pages"; a
        // repeated cursor ends the walk but marks the list incomplete.
        async function collect(kind, expected) {
            const users = new Map()
            const seenCursors = new Set()
            let maxId = null
            let complete = false
            for (;;) {
                const page = await call(kind, () =>
                    client.getFriendshipPage(kind, userId, maxId)
                )
                for (const u of page.users) {
                    users.set(u.id, u)
                }
                onProgress({
                    phase: kind,
                    fetched: users.size,
                    expected: expected ?? null,
                    requests: requestCount,
                    expectedRequests,
                    etaMs: expectedRequests
                        ? pacing.estimateScanMs(
                              Math.max(0, expectedRequests - requestCount),
                              policy,
                              slowdown
                          )
                        : 0,
                    slowedDown: slowdown > 1,
                })
                if (!page.nextMaxId) {
                    complete = true
                    break
                }
                if (seenCursors.has(page.nextMaxId)) {
                    break
                }
                seenCursors.add(page.nextMaxId)
                maxId = page.nextMaxId
            }
            return { users: [...users.values()], complete }
        }

        const following = await collect('following', target.expectedFollowing)
        const followers = await collect('followers', target.expectedFollowers)

        return {
            userId,
            following: following.users,
            followers: followers.users,
            complete: {
                following: following.complete,
                followers: followers.complete,
            },
            requests: requestCount,
        }
    }

    IUF.scan = { runScan }
})((globalThis.IUF ??= {}))
