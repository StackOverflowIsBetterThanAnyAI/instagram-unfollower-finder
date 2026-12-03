;(function (IUF) {
    'use strict'

    // A partial follower list would make people look like unfollowers who
    // never left. Besides requiring that pagination finished, we distrust a
    // scan in which an implausibly large part of the followers vanished at
    // once.
    const SUSPICIOUS_DROP_SHARE = 0.15
    const SUSPICIOUS_DROP_MIN = 25
    const MAX_EVENTS = 2000

    function byUsername(a, b) {
        return a.username.localeCompare(b.username)
    }

    function idSet(users) {
        return new Set(users.map((u) => u.id))
    }

    function notFollowingBack(following, followers) {
        const fans = idSet(followers)
        return following.filter((u) => !fans.has(u.id)).sort(byUsername)
    }

    function fansNotFollowedBack(following, followers) {
        return notFollowingBack(followers, following)
    }

    function followerChanges(previous, current) {
        const before = idSet(previous)
        const after = idSet(current)
        return {
            lost: previous.filter((u) => !after.has(u.id)).sort(byUsername),
            gained: current.filter((u) => !before.has(u.id)).sort(byUsername),
        }
    }

    function isSuspiciousDrop(lostCount, previousCount) {
        return (
            lostCount >= SUSPICIOUS_DROP_MIN &&
            lostCount > previousCount * SUSPICIOUS_DROP_SHARE
        )
    }

    function applyScan(record, scan, now) {
        const prev = record || null
        const warnings = []
        let events = prev ? [...prev.events] : []
        let followers = scan.followers
        let summary
        let trusted = scan.complete.followers
        const changes = prev
            ? followerChanges(prev.followers, scan.followers)
            : null

        if (!scan.complete.followers) {
            warnings.push(
                'Instagram stopped the follower list early. Unfollow tracking skipped this scan to avoid false alarms.'
            )
        } else if (
            changes &&
            isSuspiciousDrop(changes.lost.length, prev.followers.length)
        ) {
            trusted = false
            warnings.push(
                `${changes.lost.length} of ${prev.followers.length} followers seem to be gone at once, which usually means Instagram returned an incomplete list. Unfollow tracking skipped this scan; scan again later.`
            )
        }

        if (!prev) {
            // Even a partial first list is a safe baseline: it can only
            // miss people, so it can never produce a false "unfollowed".
            summary = { firstScan: true, lost: 0, gained: 0, trusted }
        } else if (!trusted) {
            // Keep the old baseline so the next good scan compares against it.
            followers = prev.followers
            summary = { firstScan: false, lost: 0, gained: 0, trusted }
        } else {
            const { lost, gained } = changes
            const newEvents = [
                ...lost.map((u) => ({ type: 'unfollowed', at: now, user: u })),
                ...gained.map((u) => ({ type: 'followed', at: now, user: u })),
            ]
            events = [...newEvents, ...events].slice(0, MAX_EVENTS)
            summary = {
                firstScan: false,
                lost: lost.length,
                gained: gained.length,
                trusted,
            }
        }

        if (!scan.complete.following) {
            warnings.push(
                'Instagram stopped the following list early, so "not following back" may be incomplete.'
            )
        }

        return {
            record: {
                userId: scan.userId,
                lastScanAt: now,
                firstScanAt: prev ? prev.firstScanAt : now,
                scanCount: (prev ? prev.scanCount : 0) + 1,
                followers,
                following: scan.following,
                events,
                lastSummary: { ...summary, at: now },
                warnings,
            },
            summary,
        }
    }

    IUF.diff = {
        SUSPICIOUS_DROP_SHARE,
        SUSPICIOUS_DROP_MIN,
        notFollowingBack,
        fansNotFollowedBack,
        followerChanges,
        applyScan,
    }
})((globalThis.IUF ??= {}))
