// The goal is to look like a person scrolling a follower list, not like a
// bot: a few seconds between pages, a longer break every few pages, and long
// back-offs when Instagram complains.
;(function (IUF) {
    'use strict'

    const DEFAULT_POLICY = Object.freeze({
        minDelayMs: 2500,
        maxDelayMs: 5000,
        burstSize: 10,
        burstPauseMinMs: 25000,
        burstPauseMaxMs: 45000,
        // One wait per retry; after the last one the scan gives up.
        backoffMs: Object.freeze([90000, 240000, 600000]),
        // Applied to all pauses for the rest of a scan once Instagram complained.
        slowdownFactor: 2,
        requestTimeoutMs: 30000,
        // 1,500 followers + 1,500 following need about 60 requests.
        maxRequests: 200,
    })

    function between(min, max, random) {
        return Math.round(min + (max - min) * random())
    }

    function delayBefore(
        requestIndex,
        policy = DEFAULT_POLICY,
        random = Math.random,
        factor = 1
    ) {
        if (requestIndex <= 0) {
            return 0
        }
        let ms = between(policy.minDelayMs, policy.maxDelayMs, random)
        if (policy.burstSize > 0 && requestIndex % policy.burstSize === 0) {
            ms += between(
                policy.burstPauseMinMs,
                policy.burstPauseMaxMs,
                random
            )
        }
        return Math.round(ms * factor)
    }

    function backoffFor(
        attempt,
        policy = DEFAULT_POLICY,
        random = Math.random
    ) {
        const base = policy.backoffMs[attempt]
        if (base === undefined) {
            return null
        }
        return Math.round(base * (0.85 + 0.3 * random()))
    }

    function estimateScanMs(
        totalRequests,
        policy = DEFAULT_POLICY,
        factor = 1
    ) {
        if (totalRequests <= 1) {
            return 0
        }
        if (factor !== 1) {
            return factor * estimateScanMs(totalRequests, policy)
        }
        const avgDelay = (policy.minDelayMs + policy.maxDelayMs) / 2
        const avgBurst = (policy.burstPauseMinMs + policy.burstPauseMaxMs) / 2
        const bursts =
            policy.burstSize > 0
                ? Math.floor((totalRequests - 1) / policy.burstSize)
                : 0
        const perRequestLatency = 700
        return (
            (totalRequests - 1) * avgDelay +
            bursts * avgBurst +
            totalRequests * perRequestLatency
        )
    }

    IUF.pacing = { DEFAULT_POLICY, delayBefore, backoffFor, estimateScanMs }
})((globalThis.IUF ??= {}))
