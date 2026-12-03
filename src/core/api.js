;(function (IUF) {
    'use strict'

    const {
        RateLimitError,
        TransientError,
        AuthError,
        CheckpointError,
        BlockedError,
        NotFoundError,
        ApiError,
    } = IUF.errors
    const schema = IUF.schema

    const BASE_URL = 'https://www.instagram.com'
    // Public app id the instagram.com web client sends with every API call.
    const WEB_APP_ID = '936619743392459'
    const PAGE_SIZE = 50

    async function readBody(res) {
        const text = await res.text()
        try {
            return { json: JSON.parse(text), text }
        } catch {
            return { json: null, text }
        }
    }

    function messageOf(json) {
        return json && typeof json.message === 'string' ? json.message : ''
    }

    async function interpretResponse(res) {
        const { json, text } = await readBody(res)
        try {
            return classify(res, json, text)
        } catch (err) {
            if (err instanceof IUF.errors.IufError) {
                err.details = {
                    ...err.details,
                    status: res.status,
                    url: String(res.url || ''),
                    redirected: Boolean(res.redirected),
                    body: text.slice(0, 500),
                }
            }
            throw err
        }
    }

    function classify(res, json, text) {
        const url = String(res.url || '')
        if (res.redirected && /\/accounts\/login/.test(url)) {
            throw new AuthError()
        }
        if (/\/challenge\//.test(url)) {
            throw new CheckpointError()
        }

        const msg = messageOf(json)

        if (
            json &&
            (msg === 'checkpoint_required' ||
                msg === 'challenge_required' ||
                json.checkpoint_url ||
                json.challenge)
        ) {
            throw new CheckpointError()
        }
        if (json && (msg === 'feedback_required' || json.spam === true)) {
            throw new BlockedError()
        }
        if (
            res.status === 429 ||
            /wait a few minutes|try again later/i.test(msg)
        ) {
            throw new RateLimitError(msg || undefined)
        }
        if (json && (json.require_login === true || msg === 'login_required')) {
            throw new AuthError()
        }
        if (res.status === 401 || res.status === 403) {
            throw new AuthError()
        }
        if (res.status === 404) {
            throw new NotFoundError()
        }
        if (res.status >= 500) {
            throw new TransientError(
                `Instagram server error (HTTP ${res.status}).`
            )
        }
        if (!res.ok) {
            throw new ApiError(
                msg || `Instagram returned HTTP ${res.status}.`,
                { details: { status: res.status } }
            )
        }
        if (json === null) {
            if (/<html/i.test(text)) {
                throw new AuthError()
            }
            throw new ApiError('Instagram returned something that is not JSON.')
        }
        if (json.status === 'fail') {
            throw new ApiError(msg || 'Instagram reported a failure.')
        }
        return json
    }

    function createClient({ fetchImpl, extraHeaders = {} }) {
        async function getJson(path) {
            let res
            try {
                res = await fetchImpl(BASE_URL + path, {
                    method: 'GET',
                    credentials: 'include',
                    headers: {
                        Accept: 'application/json',
                        'X-IG-App-ID': WEB_APP_ID,
                        'X-Requested-With': 'XMLHttpRequest',
                        ...extraHeaders,
                    },
                })
            } catch (err) {
                // e.g. "Instagram tab was closed": not a network hiccup, don't retry.
                if (err instanceof IUF.errors.IufError) {
                    throw err
                }
                throw new TransientError(
                    'Network error while talking to Instagram.',
                    { cause: err }
                )
            }
            return interpretResponse(res)
        }

        return {
            async getFriendshipPage(kind, userId, maxId) {
                if (kind !== 'following' && kind !== 'followers') {
                    throw new Error(`bad kind ${kind}`)
                }
                const params = new URLSearchParams({ count: String(PAGE_SIZE) })
                if (maxId) {
                    params.set('max_id', maxId)
                }
                if (kind === 'followers') {
                    params.set('search_surface', 'follow_list_page')
                }
                const json = await getJson(
                    `/api/v1/friendships/${encodeURIComponent(userId)}/${kind}/?${params}`
                )
                return schema.parseFriendshipPage(json)
            },
        }
    }

    IUF.api = {
        createClient,
        interpretResponse,
        BASE_URL,
        WEB_APP_ID,
        PAGE_SIZE,
    }
})((globalThis.IUF ??= {}))
