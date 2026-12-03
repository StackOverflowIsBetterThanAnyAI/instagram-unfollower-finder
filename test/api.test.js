import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadCore, fixture, fakeResponse } from './helpers.js'

const IUF = loadCore()
const { api, errors } = IUF

test('returns JSON for a normal response', async () => {
    const json = await api.interpretResponse(
        fakeResponse(200, { status: 'ok', users: [] })
    )
    assert.deepEqual(json, { status: 'ok', users: [] })
})

const cases = [
    [
        'HTTP 429',
        fakeResponse(429, { message: 'rate limited', status: 'fail' }),
        errors.RateLimitError,
    ],
    [
        '"please wait" with 401',
        fakeResponse(401, {
            message: 'Please wait a few minutes before you try again.',
            require_login: true,
            status: 'fail',
        }),
        errors.RateLimitError,
    ],
    [
        'require_login',
        fakeResponse(401, { message: '', require_login: true, status: 'fail' }),
        errors.AuthError,
    ],
    [
        'redirect to login',
        fakeResponse(200, '<html>login</html>', {
            url: 'https://www.instagram.com/accounts/login/?next=x',
            redirected: true,
        }),
        errors.AuthError,
    ],
    [
        'HTML instead of JSON',
        fakeResponse(200, '<!DOCTYPE html><html></html>'),
        errors.AuthError,
    ],
    [
        'checkpoint',
        fakeResponse(400, {
            message: 'checkpoint_required',
            checkpoint_url: '/challenge/x',
            status: 'fail',
        }),
        errors.CheckpointError,
    ],
    [
        'challenge',
        fakeResponse(400, { message: 'challenge_required', status: 'fail' }),
        errors.CheckpointError,
    ],
    [
        '"Try Again Later" block',
        fakeResponse(400, {
            message: 'feedback_required',
            spam: true,
            feedback_title: 'Try Again Later',
            status: 'fail',
        }),
        errors.BlockedError,
    ],
    ['404', fakeResponse(404, { status: 'fail' }), errors.NotFoundError],
    ['500', fakeResponse(502, 'Bad gateway'), errors.TransientError],
    [
        'status fail',
        fakeResponse(200, { status: 'fail', message: 'nope' }),
        errors.ApiError,
    ],
]

for (const [name, res, ErrorType] of cases) {
    test(`maps ${name} to ${ErrorType.name}`, async () => {
        await assert.rejects(api.interpretResponse(res), ErrorType)
    })
}

test('only rate limits and transient errors are retried', () => {
    assert.equal(errors.isRetryable(new errors.RateLimitError()), true)
    assert.equal(errors.isRetryable(new errors.TransientError()), true)
    for (const E of [
        errors.BlockedError,
        errors.CheckpointError,
        errors.AuthError,
        errors.NotFoundError,
        errors.ApiError,
    ]) {
        assert.equal(errors.isRetryable(new E()), false, E.name)
    }
})

test('errors carry the raw Instagram answer for debugging', async () => {
    const res = fakeResponse(401, {
        message: 'Please wait a few minutes before you try again.',
        require_login: true,
        status: 'fail',
    })
    const err = await api.interpretResponse(res).catch((e) => e)
    assert.ok(err instanceof errors.RateLimitError)
    assert.equal(err.details.status, 401)
    assert.match(err.details.body, /require_login/)
})

test('an unknown list kind is a programming error, not a request', async () => {
    let requested = false
    const client = api.createClient({
        fetchImpl: async () => {
            requested = true
        },
    })
    await assert.rejects(client.getFriendshipPage('likes', '1', null))
    assert.equal(requested, false)
})

test('client sends the web app headers and builds paginated URLs', async () => {
    const calls = []
    const client = api.createClient({
        fetchImpl: async (url, init) => {
            calls.push({ url, init })
            return fakeResponse(200, fixture('followers_last_page.json'))
        },
    })
    await client.getFriendshipPage('followers', '123', 'CURSOR')
    const u = new URL(calls[0].url)
    assert.equal(u.pathname, '/api/v1/friendships/123/followers/')
    assert.equal(u.searchParams.get('max_id'), 'CURSOR')
    assert.equal(u.searchParams.get('count'), String(api.PAGE_SIZE))
    assert.equal(calls[0].init.headers['X-IG-App-ID'], api.WEB_APP_ID)
})

test('network failures become retryable TransientError', async () => {
    const client = api.createClient({
        fetchImpl: async () => {
            throw new TypeError('Failed to fetch')
        },
    })
    await assert.rejects(
        client.getFriendshipPage('followers', '1', null),
        errors.TransientError
    )
})

test('our own errors from the tab bridge pass through unchanged', async () => {
    const client = api.createClient({
        fetchImpl: async () => {
            throw new errors.IufError('tab closed', { code: 'TAB_CLOSED' })
        },
    })
    await assert.rejects(
        client.getFriendshipPage('followers', '1', null),
        (err) => err.code === 'TAB_CLOSED'
    )
})

test('only the two list endpoints exist on the client', () => {
    const client = api.createClient({ fetchImpl: async () => null })
    assert.deepEqual(Object.keys(client), ['getFriendshipPage'])
})

test('the followers request matches what instagram.com sends', async () => {
    let requested
    const client = api.createClient({
        fetchImpl: async (url) => {
            requested = new URL(url)
            return fakeResponse(200, { users: [], status: 'ok' })
        },
    })
    await client.getFriendshipPage('followers', '1000000001', null)
    assert.equal(
        requested.pathname,
        '/api/v1/friendships/1000000001/followers/'
    )
    assert.equal(
        requested.searchParams.get('search_surface'),
        'follow_list_page'
    )
    assert.equal(requested.searchParams.has('max_id'), false)
})
