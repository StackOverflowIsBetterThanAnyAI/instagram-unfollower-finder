// Live API check for the scheduled CI workflow:
//   IG_COOKIE="sessionid=...; ds_user_id=...; csrftoken=..." node scripts/canary.mjs
// Reads the first page of both lists of the account in the cookie, which
// needs at least one follower and one followed account.
import { loadCore } from '../test/helpers.js'

const IUF = loadCore()
const { api, errors } = IUF

const cookie = process.env.IG_COOKIE
const userAgent =
    process.env.CANARY_USER_AGENT ||
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const isCi = process.env.GITHUB_ACTIONS === 'true'
const annotate = (level, msg) =>
    console.log(isCi ? `::${level}::${msg}` : `[${level}] ${msg}`)

if (!cookie) {
    annotate(
        'notice',
        'IG_COOKIE is not set, so the live API check was skipped.'
    )
    process.exit(0)
}

const userId = (cookie.match(/(?:^|;\s*)ds_user_id=(\d+)/) || [])[1]
if (!userId) {
    annotate('error', 'IG_COOKIE has no ds_user_id=... part. See README.')
    process.exit(1)
}

const client = api.createClient({
    fetchImpl: fetch,
    extraHeaders: {
        Cookie: cookie,
        'User-Agent': userAgent,
        Referer: 'https://www.instagram.com/',
    },
})

const pause = (ms) => new Promise((r) => setTimeout(r, ms))

try {
    const following = await client.getFriendshipPage('following', userId, null)
    console.log(
        `following page ok: ${following.users.length} users, cursor: ${following.nextMaxId ? 'yes' : 'no'}`
    )
    await pause(3000)

    const followers = await client.getFriendshipPage('followers', userId, null)
    console.log(
        `followers page ok: ${followers.users.length} users, cursor: ${followers.nextMaxId ? 'yes' : 'no'}`
    )

    if (following.users.length === 0 || followers.users.length === 0) {
        throw new errors.ApiShapeError(
            'a list came back empty. If the canary account really has followers and follows someone, Instagram changed something.'
        )
    }

    annotate('notice', 'Instagram API looks unchanged.')
} catch (err) {
    if (err.details) {
        console.log(JSON.stringify(err.details, null, 2))
    }
    if (err instanceof errors.ApiShapeError) {
        annotate('error', `Instagram API changed: ${err.message}`)
    } else if (
        err instanceof errors.AuthError ||
        err instanceof errors.CheckpointError
    ) {
        annotate(
            'error',
            `The IG_COOKIE session is not accepted (${err.code}). Log in again and update the secret. This says nothing about the API itself.`
        )
    } else if (err instanceof errors.RateLimitError) {
        annotate(
            'error',
            'Rate limited by Instagram. Try the workflow again later.'
        )
    } else {
        annotate('error', `Live check failed: ${err.message}`)
    }
    process.exit(1)
}
