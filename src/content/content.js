// Runs inside the instagram.com tab so API requests carry the normal
// Instagram session, like the website's own requests. All logic and timing
// live in the dashboard.
;(() => {
    'use strict'

    if (globalThis.__iufContentLoaded) {
        return
    }
    globalThis.__iufContentLoaded = true

    const ALLOWED_PATH =
        /^\/api\/v1\/friendships\/\d+\/(following|followers)\/\?/

    function viewerId() {
        const match = document.cookie.match(/(?:^|;\s*)ds_user_id=(\d+)/)
        return match ? match[1] : null
    }

    async function proxyFetch(request) {
        if (
            typeof request.path !== 'string' ||
            !ALLOWED_PATH.test(request.path)
        ) {
            return { error: 'Path not allowed.' }
        }
        // Abort before the dashboard's own timeout gives up on us, so no
        // stalled request keeps running in the background.
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 25000)
        try {
            const res = await fetch(location.origin + request.path, {
                method: 'GET',
                credentials: 'include',
                headers: request.headers || {},
                signal: controller.signal,
            })
            return {
                status: res.status,
                url: res.url,
                redirected: res.redirected,
                text: await res.text(),
            }
        } catch (err) {
            return {
                networkError: String(err && err.message ? err.message : err),
            }
        } finally {
            clearTimeout(timer)
        }
    }

    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        if (
            sender.id !== chrome.runtime.id ||
            !message ||
            typeof message.type !== 'string'
        ) {
            return false
        }

        if (message.type === 'iuf:ping') {
            sendResponse({ ok: true, viewerId: viewerId() })
            return false
        }

        if (message.type === 'iuf:fetch') {
            ;(async () => {
                sendResponse(await proxyFetch(message))
            })()
            return true // keeps the message channel open for sendResponse
        }

        return false
    })
})()
