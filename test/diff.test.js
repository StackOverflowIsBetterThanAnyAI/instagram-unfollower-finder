import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadCore, makeUsers } from './helpers.js'

const IUF = loadCore()
const { diff } = IUF

const u = (id, username = `u${id}`) => ({
    id: String(id),
    username,
    fullName: '',
    isVerified: false,
    isPrivate: false,
})

function scanResult({ followers, following, complete = true }) {
    return {
        userId: '1',
        followers,
        following,
        complete: { followers: complete, following: complete },
        requests: 2,
    }
}

test('not following back = following minus followers, sorted', () => {
    const following = [u(3, 'zed'), u(1, 'amy'), u(2, 'bob')]
    const followers = [u(2, 'bob')]
    assert.deepEqual(
        diff.notFollowingBack(following, followers).map((x) => x.username),
        ['amy', 'zed']
    )
})

test('fans = followers you do not follow back', () => {
    assert.deepEqual(
        diff.fansNotFollowedBack([u(1)], [u(1), u(2)]).map((x) => x.id),
        ['2']
    )
})

test('matches by id, so renamed accounts are not reported', () => {
    assert.deepEqual(
        diff.notFollowingBack([u(1, 'old_name')], [u(1, 'new_name')]),
        []
    )
})

test('first scan stores a baseline and records no events', () => {
    const { record, summary } = diff.applyScan(
        undefined,
        scanResult({ followers: [u(1)], following: [u(1)] }),
        1000
    )
    assert.equal(summary.firstScan, true)
    assert.deepEqual(record.events, [])
    assert.equal(record.scanCount, 1)
    assert.equal(record.userId, '1')
})

test('second scan records unfollows and new followers', () => {
    const first = diff.applyScan(
        undefined,
        scanResult({ followers: [u(1), u(2), u(3)], following: [] }),
        1000
    ).record
    const { record, summary } = diff.applyScan(
        first,
        scanResult({ followers: [u(1), u(4)], following: [] }),
        2000
    )
    assert.equal(summary.lost, 2)
    assert.equal(summary.gained, 1)
    const unfollowed = record.events
        .filter((e) => e.type === 'unfollowed')
        .map((e) => e.user.id)
        .sort()
    assert.deepEqual(unfollowed, ['2', '3'])
    assert.ok(record.events.every((e) => e.at === 2000))
    assert.equal(record.firstScanAt, 1000)
    assert.equal(record.scanCount, 2)
})

test('older events are kept, newest first', () => {
    let rec = diff.applyScan(
        undefined,
        scanResult({ followers: [u(1), u(2), u(3)], following: [] }),
        1
    ).record
    rec = diff.applyScan(
        rec,
        scanResult({ followers: [u(1), u(2)], following: [] }),
        2
    ).record
    rec = diff.applyScan(
        rec,
        scanResult({ followers: [u(1)], following: [] }),
        3
    ).record
    assert.deepEqual(
        rec.events.map((e) => [e.user.id, e.at]),
        [
            ['2', 3],
            ['3', 2],
        ]
    )
})

test('a list Instagram cut short does not create false unfollows', () => {
    const all = makeUsers('f', 100)
    const first = diff.applyScan(
        undefined,
        scanResult({ followers: all, following: [] }),
        1
    ).record
    const { record, summary } = diff.applyScan(
        first,
        scanResult({
            followers: all.slice(0, 50),
            following: [],
            complete: false,
        }),
        2
    )
    assert.equal(summary.trusted, false)
    assert.equal(summary.lost, 0)
    assert.deepEqual(record.events, [])
    assert.equal(record.followers.length, 100, 'keeps the old baseline')
    assert.match(record.warnings[0], /stopped the follower list early/)
})

test('a sudden large drop is treated as an incomplete list', () => {
    const all = makeUsers('f', 200)
    const first = diff.applyScan(
        undefined,
        scanResult({ followers: all, following: [] }),
        1
    ).record
    const { record, summary } = diff.applyScan(
        first,
        scanResult({ followers: all.slice(0, 150), following: [] }),
        2
    )
    assert.equal(summary.trusted, false)
    assert.deepEqual(record.events, [])
    assert.equal(record.followers.length, 200)
    assert.match(record.warnings[0], /50 of 200 followers/)
})

test('a normal handful of unfollows is trusted', () => {
    const all = makeUsers('f', 200)
    const first = diff.applyScan(
        undefined,
        scanResult({ followers: all, following: [] }),
        1
    ).record
    const { summary } = diff.applyScan(
        first,
        scanResult({ followers: all.slice(0, 190), following: [] }),
        2
    )
    assert.equal(summary.trusted, true)
    assert.equal(summary.lost, 10)
})

test('small accounts can lose a few followers without tripping the drop guard', () => {
    const all = makeUsers('f', 30)
    const first = diff.applyScan(
        undefined,
        scanResult({ followers: all, following: [] }),
        1
    ).record
    const { summary } = diff.applyScan(
        first,
        scanResult({ followers: all.slice(0, 20), following: [] }),
        2
    )
    assert.ok(10 < diff.SUSPICIOUS_DROP_MIN)
    assert.equal(summary.trusted, true)
    assert.equal(summary.lost, 10)
})

test('a partial first scan is still kept as the baseline, with a warning', () => {
    const { record, summary } = diff.applyScan(
        undefined,
        scanResult({ followers: [u(1)], following: [], complete: false }),
        1
    )
    assert.equal(summary.firstScan, true)
    assert.equal(summary.trusted, false)
    assert.equal(record.followers.length, 1)
    assert.match(record.warnings.join(' '), /stopped the follower list early/)
})

test('an incomplete following list is flagged', () => {
    const scan = scanResult({ followers: [u(1)], following: [u(2)] })
    scan.complete.following = false
    const { record, summary } = diff.applyScan(undefined, scan, 1)
    assert.equal(summary.trusted, true)
    assert.deepEqual(record.warnings, [
        'Instagram stopped the following list early, so "not following back" may be incomplete.',
    ])
})

test('the history is capped so storage cannot grow without limit', () => {
    let rec = diff.applyScan(
        undefined,
        scanResult({ followers: [], following: [] }),
        1
    ).record
    rec = diff.applyScan(
        rec,
        scanResult({ followers: makeUsers('f', 2500), following: [] }),
        2
    ).record
    assert.equal(rec.events.length, 2000)
})

test('the record keeps first-scan time and counts scans', () => {
    let rec = diff.applyScan(
        undefined,
        scanResult({ followers: [], following: [] }),
        100
    ).record
    for (const t of [200, 300]) {
        rec = diff.applyScan(
            rec,
            scanResult({ followers: [], following: [] }),
            t
        ).record
    }
    assert.equal(rec.firstScanAt, 100)
    assert.equal(rec.lastScanAt, 300)
    assert.equal(rec.scanCount, 3)
    assert.equal(rec.lastSummary.at, 300)
})
