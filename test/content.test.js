import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const source = readFileSync(
    fileURLToPath(new URL('../src/content/content.js', import.meta.url)),
    'utf8'
)

function loadContentScript({
    cookie = 'ds_user_id=42; csrftoken=x',
    fetch,
} = {}) {
    let listener
    const fetchCalls = []
    const context = {
        chrome: {
            runtime: {
                id: 'self',
                onMessage: { addListener: (fn) => (listener = fn) },
            },
        },
        document: { cookie },
        location: { origin: 'https://www.instagram.com' },
        AbortController,
        setTimeout,
        clearTimeout,
        fetch: async (url, init) => {
            fetchCalls.push({ url, init })
            if (fetch) {
                return fetch(url, init)
            }
            return {
                status: 200,
                url,
                redirected: false,
                text: async () => '{"users":[]}',
            }
        },
    }
    context.globalThis = context
    vm.runInNewContext(source, context)

    function send(message, senderId = 'self') {
        return new Promise((resolve) => {
            let answered = false
            const keepOpen = listener(message, { id: senderId }, (reply) => {
                answered = true
                resolve(JSON.parse(JSON.stringify(reply)))
            })
            if (!keepOpen && !answered) {
                resolve(undefined)
            }
        })
    }
    return { send, fetchCalls, context }
}

test('ping reports the logged-in account id from the cookie', async () => {
    const { send } = loadContentScript()
    assert.deepEqual(await send({ type: 'iuf:ping' }), {
        ok: true,
        viewerId: '42',
    })
})

test('ping reports no account when not logged in', async () => {
    const { send } = loadContentScript({ cookie: 'csrftoken=x' })
    assert.deepEqual(await send({ type: 'iuf:ping' }), {
        ok: true,
        viewerId: null,
    })
})

test('proxies the follower and following list requests', async () => {
    const { send, fetchCalls } = loadContentScript()
    for (const kind of ['followers', 'following']) {
        const path = `/api/v1/friendships/42/${kind}/?count=50`
        const reply = await send({
            type: 'iuf:fetch',
            path,
            headers: { 'X-IG-App-ID': '1' },
        })
        assert.equal(reply.status, 200)
        assert.equal(reply.text, '{"users":[]}')
        assert.equal(fetchCalls.at(-1).url, `https://www.instagram.com${path}`)
        assert.equal(fetchCalls.at(-1).init.method, 'GET')
        assert.equal(fetchCalls.at(-1).init.headers['X-IG-App-ID'], '1')
    }
})

test('refuses every other path', async () => {
    const { send, fetchCalls } = loadContentScript()
    const paths = [
        '/api/v1/users/web_profile_info/?username=x',
        '/api/v1/users/42/info/',
        '/api/v1/friendships/42/followers/',
        '/api/v1/friendships/abc/followers/?count=1',
        '/api/v1/friendships/create/42/?x=1',
        '/accounts/edit/',
        'https://evil.example/api/v1/friendships/42/followers/?count=1',
        '//evil.example/api/v1/friendships/42/followers/?count=1',
        undefined,
    ]
    for (const path of paths) {
        assert.deepEqual(
            await send({ type: 'iuf:fetch', path }),
            { error: 'Path not allowed.' },
            String(path)
        )
    }
    assert.equal(fetchCalls.length, 0)
})

test('ignores messages from other extensions', async () => {
    const { send, fetchCalls } = loadContentScript()
    const reply = await send(
        {
            type: 'iuf:fetch',
            path: '/api/v1/friendships/42/followers/?count=50',
        },
        'someone-else'
    )
    assert.equal(reply, undefined)
    assert.equal(fetchCalls.length, 0)
})

test('reports network failures instead of throwing', async () => {
    const { send } = loadContentScript({
        fetch: async () => {
            throw new TypeError('Failed to fetch')
        },
    })
    const reply = await send({
        type: 'iuf:fetch',
        path: '/api/v1/friendships/42/followers/?count=50',
    })
    assert.deepEqual(reply, { networkError: 'Failed to fetch' })
})

test('registers its listener only once when injected again', () => {
    const { context } = loadContentScript()
    let added = 0
    context.chrome.runtime.onMessage.addListener = () => added++
    vm.runInNewContext(source, context)
    assert.equal(added, 0)
})
