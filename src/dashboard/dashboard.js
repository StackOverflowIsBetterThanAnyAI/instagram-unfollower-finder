// The scan loop runs here; each single API request is handed to the content
// script in an instagram.com tab so it uses the normal Instagram session.
;(() => {
    'use strict'

    const { errors, api, scan, diff } = globalThis.IUF
    const { IufError, AuthError, CancelledError } = errors

    const CONTENT_SCRIPT_FILES = ['src/content/content.js']
    const INSTAGRAM_TAB_PATTERN = 'https://www.instagram.com/*'
    const RESCAN_WARNING_MS = 60 * 60 * 1000
    const LOCALE = 'en-US'

    const $ = (id) => document.getElementById(id)
    const els = {
        form: $('scan-form'),
        scanBtn: $('scan-btn'),
        cancelBtn: $('cancel-btn'),
        progress: $('progress'),
        progressFill: $('progress-fill'),
        progressText: $('progress-text'),
        progressBar: $('progress-bar'),
        announcer: $('announcer'),
        accountPicker: $('account-picker'),
        panel: $('panel'),
        filterStatus: $('filter-status'),
        message: $('message'),
        results: $('results'),
        resultsTitle: $('results-title'),
        resultsMeta: $('results-meta'),
        accountSelect: $('account-select'),
        deleteBtn: $('delete-btn'),
        warnings: $('warnings'),
        stats: $('stats'),
        tabs: [...document.querySelectorAll('.tabs [role="tab"]')],
        filter: $('filter'),
        viewHelp: $('view-help'),
        list: $('list'),
        empty: $('empty'),
    }

    const state = {
        running: false,
        cancelRequested: false,
        current: null,
        view: 'unfollowers',
    }

    // ---------- storage ----------

    const accountKey = (userId) => `account:${userId}`

    async function loadAccounts() {
        const all = await chrome.storage.local.get(null)
        return Object.entries(all)
            .filter(([k, v]) => k.startsWith('account:') && v && v.userId)
            .map(([, v]) => v)
            .sort((a, b) => b.lastScanAt - a.lastScanAt)
    }

    async function loadAccount(userId) {
        const key = accountKey(userId)
        const got = await chrome.storage.local.get(key)
        return got[key]
    }

    async function saveAccount(record) {
        await chrome.storage.local.set({
            [accountKey(record.userId)]: record,
            lastUserId: record.userId,
        })
    }

    function pickerLabel(record) {
        return `Account tracked since ${formatDate(record.firstScanAt)}`
    }

    // ---------- Instagram tab bridge ----------

    async function waitForTabComplete(tabId, timeoutMs = 30000) {
        const tab = await chrome.tabs.get(tabId)
        if (tab.status === 'complete') {
            return
        }
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                chrome.tabs.onUpdated.removeListener(listener)
                reject(
                    new IufError('The Instagram tab took too long to load.', {
                        code: 'TAB_TIMEOUT',
                    })
                )
            }, timeoutMs)
            function listener(id, info) {
                if (id === tabId && info.status === 'complete') {
                    clearTimeout(timer)
                    chrome.tabs.onUpdated.removeListener(listener)
                    resolve()
                }
            }
            chrome.tabs.onUpdated.addListener(listener)
        })
    }

    async function connectInstagramTab() {
        let [tab] = await chrome.tabs.query({ url: INSTAGRAM_TAB_PATTERN })
        if (!tab) {
            tab = await chrome.tabs.create({
                url: 'https://www.instagram.com/',
                active: false,
            })
        }
        await waitForTabComplete(tab.id)
        await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: CONTENT_SCRIPT_FILES,
        })
        const pong = await chrome.tabs.sendMessage(tab.id, { type: 'iuf:ping' })
        if (!pong || !pong.ok) {
            throw new IufError('Could not talk to the Instagram tab.', {
                code: 'TAB_UNREACHABLE',
            })
        }
        if (!pong.viewerId) {
            await chrome.tabs.update(tab.id, { active: true })
            throw new AuthError(
                'You are not logged in to Instagram. Log in in the Instagram tab, then start the scan again.'
            )
        }
        return { tabId: tab.id, viewerId: pong.viewerId }
    }

    function makeTabFetch(tabId) {
        return async (url, init = {}) => {
            const u = new URL(url)
            let reply
            try {
                reply = await chrome.tabs.sendMessage(tabId, {
                    type: 'iuf:fetch',
                    path: u.pathname + u.search,
                    headers: init.headers || {},
                })
            } catch {
                throw new IufError(
                    'The Instagram tab was closed or reloaded. Start the scan again.',
                    { code: 'TAB_CLOSED' }
                )
            }
            if (!reply) {
                throw new IufError('The Instagram tab did not answer.', {
                    code: 'TAB_CLOSED',
                })
            }
            if (reply.error) {
                throw new IufError(reply.error, { code: 'BRIDGE' })
            }
            if (reply.networkError) {
                throw new TypeError(reply.networkError)
            }
            return {
                status: reply.status,
                ok: reply.status >= 200 && reply.status < 300,
                url: reply.url,
                redirected: reply.redirected,
                text: async () => reply.text,
            }
        }
    }

    // ---------- scan ----------

    /** Sleep in small steps so Cancel reacts quickly and the countdown updates. */
    async function sleep(ms, reason) {
        const end = Date.now() + ms
        // Short pacing pauses keep the normal progress text; long ones say
        // what is going on, so a paused bar never looks like a frozen one.
        const announce = reason === 'backoff' || ms >= 10000
        while (Date.now() < end) {
            if (state.cancelRequested) {
                throw new CancelledError()
            }
            if (announce) {
                const left = formatDuration(end - Date.now())
                setProgressText(
                    reason === 'backoff'
                        ? cooldownText(left)
                        : `Short break so Instagram doesn't get suspicious. Continuing in ${left}...`
                )
            }
            await new Promise((r) =>
                setTimeout(r, Math.min(1000, end - Date.now()))
            )
        }
    }

    function cooldownText(left) {
        const c = state.cooldown || {}
        const why =
            c.reason === 'TIMEOUT'
                ? 'Instagram did not answer.'
                : c.reason === 'TRANSIENT'
                  ? 'Instagram had a hiccup.'
                  : 'Instagram asked to slow down.'
        const tries =
            c.attempt && c.maxAttempts
                ? ` (retry ${c.attempt} of ${c.maxAttempts - 1})`
                : ''
        return `${why} Paused, trying again in ${left}${tries}. You can leave this tab open and do something else.`
    }

    function setPaused(paused) {
        els.progress.classList.toggle('paused', paused)
    }

    async function startScan() {
        if (state.running) {
            return
        }
        state.running = true
        state.cancelRequested = false
        setRunningUi(true)
        showMessage('')
        setProgress(0, 'Connecting to Instagram...')
        setPaused(false)
        state.cooldown = null
        state.lastPhase = null
        announce('Scan started.')
        let tabId = null

        try {
            const connection = await connectInstagramTab()
            tabId = connection.tabId
            const { viewerId } = connection
            const prev = await loadAccount(viewerId)
            if (prev && Date.now() - prev.lastScanAt < RESCAN_WARNING_MS) {
                const ok = confirm(
                    `Your account was scanned ${formatAgo(prev.lastScanAt)}. Scanning very often raises the risk of Instagram limiting your account. Scan anyway?`
                )
                if (!ok) {
                    throw new CancelledError()
                }
            }
            // Don't let Chrome's memory saver unload the Instagram tab mid-scan.
            await setAutoDiscardable(tabId, false)
            const client = api.createClient({ fetchImpl: makeTabFetch(tabId) })
            setProgress(0, 'Starting...')

            const result = await scan.runScan(
                {
                    client,
                    sleep,
                    isCancelled: () => state.cancelRequested,
                    onProgress: onScanProgress,
                },
                {
                    userId: viewerId,
                    expectedFollowers: prev ? prev.followers.length : undefined,
                    expectedFollowing: prev ? prev.following.length : undefined,
                }
            )

            const { record, summary } = diff.applyScan(prev, result, Date.now())
            await saveAccount(record)
            await refreshAccountList()
            showAccount(record)
            setProgress(100, `Done. ${result.requests} requests.`)

            if (summary.firstScan) {
                showMessage(
                    'First scan saved. From the next scan on you will see who unfollowed in between.',
                    'ok'
                )
            } else if (!summary.trusted) {
                showMessage(
                    'Scan finished, but the follower list was incomplete, so unfollows were not checked this time.',
                    'info'
                )
            } else if (summary.lost === 0) {
                showMessage(
                    `No one unfollowed since the last scan.${summary.gained ? ` ${summary.gained} new follower(s).` : ''}`,
                    'ok'
                )
            } else {
                showMessage(
                    `${summary.lost} account(s) unfollowed since the last scan.${summary.gained ? ` ${summary.gained} new follower(s).` : ''}`,
                    'error'
                )
                selectView('unfollowers')
            }
        } catch (err) {
            console.error(
                '[unfollower-finder] scan stopped:',
                err,
                JSON.stringify(err && err.details, null, 2)
            )
            if (err instanceof CancelledError) {
                showMessage('Scan cancelled. Nothing was saved.', 'info')
            } else {
                showMessage(errorText(err), 'error')
            }
            els.progress.hidden = true
        } finally {
            state.running = false
            setPaused(false)
            setRunningUi(false)
            if (tabId !== null) {
                await setAutoDiscardable(tabId, true)
            }
        }
    }

    async function setAutoDiscardable(tabId, value) {
        try {
            await chrome.tabs.update(tabId, { autoDiscardable: value })
        } catch {
            // Tab already closed: nothing to do.
        }
    }

    function onScanProgress(p) {
        if (p.phase === 'cooldown') {
            // sleep() shows the countdown using this info
            state.cooldown = p
            setPaused(true)
            announce(
                `Scan paused for ${formatDuration(p.waitMs)}. ${cooldownText('').split(' Paused')[0]}`
            )
            console.warn(
                `[unfollower-finder] pausing after "${p.label}" request:`,
                JSON.stringify(
                    { reason: p.reason, message: p.message, ...p.details },
                    null,
                    2
                )
            )
            return
        }
        if (p.phase === 'retrying') {
            setPaused(false)
            const text = `Trying again (retry ${p.attempt} of ${p.maxAttempts - 1})...`
            setProgressText(text)
            announce(text)
            return
        }
        setPaused(false)
        if (p.phase !== state.lastPhase) {
            state.lastPhase = p.phase
            announce(
                p.phase === 'following'
                    ? 'Loading the accounts you follow.'
                    : 'Loading your followers.'
            )
        }
        // Without a previous scan the list sizes are unknown, so the bar
        // only shows which of the two lists is loading.
        const pct = p.expectedRequests
            ? Math.min(99, Math.round((p.requests / p.expectedRequests) * 100))
            : p.phase === 'following'
              ? 25
              : 75
        const what =
            p.phase === 'following' ? 'accounts you follow' : 'your followers'
        const count = p.expected
            ? `${p.fetched} of about ${p.expected}`
            : `${p.fetched} so far`
        const eta = p.etaMs > 0 ? ` About ${formatDuration(p.etaMs)} left.` : ''
        const slow = p.slowedDown ? ' Going slower after the pause.' : ''
        setProgress(pct, `Loading ${what}: ${count}.${eta}${slow}`)
    }

    function errorText(err) {
        if (!(err instanceof IufError)) {
            return `Something went wrong: ${err && err.message ? err.message : err}`
        }
        if (err.code === 'API_CHANGED') {
            return `${err.message}. Instagram probably changed its internal API, so this extension needs an update.`
        }
        return err.message
    }

    // ---------- rendering ----------

    function setRunningUi(running) {
        const active = document.activeElement
        const focusLost =
            !active ||
            active === document.body ||
            active === els.scanBtn ||
            active === els.cancelBtn
        els.scanBtn.disabled = running
        els.cancelBtn.hidden = !running
        els.cancelBtn.disabled = false
        els.accountSelect.disabled = running
        els.deleteBtn.disabled = running
        if (focusLost) {
            ;(running ? els.cancelBtn : els.scanBtn).focus()
        }
    }

    function setProgress(pct, text) {
        els.progress.hidden = false
        els.progressFill.style.width = `${pct}%`
        els.progressBar.setAttribute('aria-valuenow', String(pct))
        els.progressBar.setAttribute('aria-valuetext', `${pct}%. ${text}`)
        setProgressText(text)
    }

    function announce(text) {
        els.announcer.textContent = ''
        // A fresh text node in a new task makes repeated messages announce too.
        setTimeout(() => {
            els.announcer.textContent = text
        }, 50)
    }

    function setProgressText(text) {
        els.progressText.textContent = text
    }

    function showMessage(text, kind = 'info') {
        els.message.hidden = !text
        els.message.textContent = text
        els.message.className = `message ${kind}`
    }

    async function refreshAccountList() {
        const accounts = await loadAccounts()
        els.accountSelect.replaceChildren(
            ...accounts.map((a) => new Option(pickerLabel(a), a.userId))
        )
        els.accountPicker.hidden = accounts.length < 2
        return accounts
    }

    function lists(record) {
        const followingIds = new Set(record.following.map((u) => u.id))
        const followerIds = new Set(record.followers.map((u) => u.id))
        const unfollowEvents = record.events.filter(
            (e) => e.type === 'unfollowed'
        )
        return {
            unfollowers: unfollowEvents.map((e) => ({
                user: e.user,
                at: e.at,
                tags: [
                    followingIds.has(e.user.id)
                        ? { text: 'you still follow them', cls: 'bad' }
                        : null,
                    followerIds.has(e.user.id)
                        ? { text: 'followed again', cls: 'good' }
                        : null,
                ],
            })),
            notback: diff
                .notFollowingBack(record.following, record.followers)
                .map((u) => ({ user: u, tags: [] })),
            fans: diff
                .fansNotFollowedBack(record.following, record.followers)
                .map((u) => ({ user: u, tags: [] })),
            history: record.events.map((e) => ({
                user: e.user,
                at: e.at,
                tags: [
                    e.type === 'unfollowed'
                        ? { text: 'unfollowed', cls: 'bad' }
                        : { text: 'followed', cls: 'good' },
                ],
            })),
        }
    }

    const VIEW_INFO = {
        unfollowers: {
            label: 'Unfollowed',
            help: 'Accounts that followed you at one scan and were gone at the next. That can also mean they blocked you, or deactivated or deleted their own account.',
            empty: 'No unfollowers found yet. Scan again later and anyone who left in between shows up here.',
        },
        notback: {
            label: 'Not following back',
            help: "Accounts you follow that don't follow you back.",
            empty: 'Everyone followed also follows back.',
        },
        fans: {
            label: 'Fans',
            help: "Your followers you don't follow back.",
            empty: 'You follow back all of your followers.',
        },
        history: {
            label: 'History',
            help: 'Every follow and unfollow detected between scans, newest first.',
            empty: 'No changes recorded yet.',
        },
    }

    function showAccount(record) {
        state.current = record
        els.results.hidden = false
        els.accountSelect.value = record.userId
        els.resultsTitle.textContent = 'Your account'
        els.resultsMeta.textContent = `Last scan ${formatAgo(record.lastScanAt)} · ${record.scanCount} scan${record.scanCount === 1 ? '' : 's'} since ${formatDate(record.firstScanAt)}`

        els.warnings.replaceChildren(
            ...record.warnings.map((w) => {
                const li = document.createElement('li')
                li.textContent = w
                return li
            })
        )

        const l = lists(record)
        const stats = [
            ['Followers', record.followers.length],
            ['Following', record.following.length],
            ['Not following back', l.notback.length],
            ['Unfollowed (all time)', l.unfollowers.length],
        ]
        els.stats.replaceChildren(
            ...stats.map(([label, value]) => {
                const div = document.createElement('div')
                div.className = 'stat'
                const dt = document.createElement('dt')
                dt.textContent = label
                const dd = document.createElement('dd')
                dd.textContent = value.toLocaleString(LOCALE)
                div.append(dt, dd)
                return div
            })
        )

        for (const tab of els.tabs) {
            const view = tab.dataset.view
            tab.textContent = `${VIEW_INFO[view].label} (${l[view].length})`
        }
        renderList()
    }

    function selectView(view) {
        state.view = view
        for (const tab of els.tabs) {
            const selected = tab.dataset.view === view
            tab.setAttribute('aria-selected', String(selected))
            tab.tabIndex = selected ? 0 : -1
        }
        els.panel.setAttribute('aria-labelledby', `tab-${view}`)
        renderList()
    }

    function currentRows() {
        if (!state.current) {
            return []
        }
        const rows = lists(state.current)[state.view]
        const q = els.filter.value.trim().toLowerCase()
        if (!q) {
            return rows
        }
        return rows.filter(
            (r) =>
                r.user.username.toLowerCase().includes(q) ||
                r.user.fullName.toLowerCase().includes(q)
        )
    }

    function renderList() {
        const rows = currentRows()
        const info = VIEW_INFO[state.view]
        els.viewHelp.textContent = info.help
        els.list.setAttribute('aria-label', VIEW_INFO[state.view].label)
        els.list.hidden = rows.length === 0
        els.empty.hidden = rows.length > 0
        els.empty.textContent = els.filter.value ? 'No matches.' : info.empty
        els.list.replaceChildren(...rows.map(renderRow))
    }

    function announceFilterResult() {
        const n = currentRows().length
        els.filterStatus.textContent = els.filter.value
            ? `${n} ${n === 1 ? 'match' : 'matches'}`
            : ''
    }

    function renderRow({ user, at, tags }) {
        const li = document.createElement('li')
        li.className = 'row'

        const avatar = document.createElement('div')
        avatar.className = 'avatar'
        avatar.textContent = user.username.slice(0, 1).toUpperCase()
        avatar.style.background = `hsl(${hashHue(user.username)} 45% 30%)`
        avatar.setAttribute('aria-hidden', 'true')

        const who = document.createElement('div')
        who.className = 'who'
        const a = document.createElement('a')
        a.href = `https://www.instagram.com/${encodeURIComponent(user.username)}/`
        a.target = '_blank'
        a.rel = 'noopener noreferrer'
        a.textContent = `@${user.username}`
        const name = document.createElement('div')
        name.className = 'name'
        name.textContent = user.fullName || ' '
        const newTab = document.createElement('span')
        newTab.className = 'sr-only'
        newTab.textContent = ' (Instagram profile, opens in a new tab)'
        a.append(newTab)
        who.append(a)
        if (user.fullName) {
            who.append(name)
        }

        const tagBox = document.createElement('div')
        tagBox.className = 'tags'
        const allTags = [
            ...tags,
            user.isVerified ? { text: 'verified' } : null,
            user.isPrivate ? { text: 'private' } : null,
            at ? { text: formatDate(at) } : null,
        ].filter(Boolean)
        for (const t of allTags) {
            const span = document.createElement('span')
            span.className = `tag${t.cls ? ` ${t.cls}` : ''}`
            span.textContent = t.text
            tagBox.append(span)
        }

        li.append(avatar, who, tagBox)
        return li
    }

    // ---------- helpers ----------

    function hashHue(s) {
        let h = 0
        for (const ch of s) {
            h = (h * 31 + ch.codePointAt(0)) % 360
        }
        return h
    }

    function formatDate(ts) {
        return new Date(ts).toLocaleDateString(LOCALE, {
            day: 'numeric',
            month: 'long',
            year: 'numeric',
        })
    }

    function formatAgo(ts) {
        const mins = Math.round((Date.now() - ts) / 60000)
        if (mins < 1) {
            return 'just now'
        }
        if (mins < 60) {
            return `${mins} min ago`
        }
        const hours = Math.round(mins / 60)
        if (hours < 48) {
            return `${hours} h ago`
        }
        return `${Math.round(hours / 24)} days ago`
    }

    function formatDuration(ms) {
        const secs = Math.max(1, Math.round(ms / 1000))
        if (secs < 60) {
            return `${secs} s`
        }
        const mins = Math.floor(secs / 60)
        const rest = secs % 60
        return rest ? `${mins} min ${rest} s` : `${mins} min`
    }

    // ---------- wiring ----------

    els.form.addEventListener('submit', (e) => {
        e.preventDefault()
        startScan()
    })

    els.cancelBtn.addEventListener('click', () => {
        state.cancelRequested = true
        els.cancelBtn.disabled = true
        setProgressText('Cancelling...')
    })

    els.accountSelect.addEventListener('change', async () => {
        const record = await loadAccount(els.accountSelect.value)
        if (record) {
            els.filter.value = ''
            showAccount(record)
        }
    })

    els.deleteBtn.addEventListener('click', async () => {
        if (!state.current) {
            return
        }
        if (
            !confirm(
                'Delete all saved scans and history for this account? This cannot be undone.'
            )
        ) {
            return
        }
        await chrome.storage.local.remove(accountKey(state.current.userId))
        const accounts = await refreshAccountList()
        if (accounts.length) {
            showAccount(accounts[0])
        } else {
            state.current = null
            els.results.hidden = true
            els.scanBtn.focus()
        }
        showMessage('Saved data deleted.', 'info')
    })

    for (const tab of els.tabs) {
        tab.addEventListener('click', () => selectView(tab.dataset.view))
    }

    els.tabs.forEach((tab, i) =>
        tab.addEventListener('keydown', (e) => {
            const n = els.tabs.length
            const target = {
                ArrowRight: (i + 1) % n,
                ArrowLeft: (i + n - 1) % n,
                Home: 0,
                End: n - 1,
            }[e.key]
            if (target === undefined) {
                return
            }
            e.preventDefault()
            const next = els.tabs[target]
            next.focus()
            selectView(next.dataset.view)
        })
    )

    let filterTimer
    els.filter.addEventListener('input', () => {
        renderList()
        // Announce the match count once typing pauses, not on every key.
        clearTimeout(filterTimer)
        filterTimer = setTimeout(announceFilterResult, 600)
    })

    window.addEventListener('beforeunload', (e) => {
        if (state.running) {
            e.preventDefault()
        }
    })
    ;(async () => {
        try {
            const accounts = await refreshAccountList()
            const { lastUserId } = await chrome.storage.local.get('lastUserId')
            const first =
                accounts.find((a) => a.userId === lastUserId) || accounts[0]
            if (first) {
                showAccount(first)
            }
        } catch (err) {
            showMessage(errorText(err), 'error')
        }
    })()
})()
