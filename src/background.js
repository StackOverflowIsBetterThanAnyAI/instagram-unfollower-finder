const DASHBOARD_URL = chrome.runtime.getURL('src/dashboard/dashboard.html')

chrome.action.onClicked.addListener(async () => {
    try {
        const [existing] = await chrome.runtime.getContexts({
            contextTypes: ['TAB'],
            documentUrls: [DASHBOARD_URL],
        })
        if (existing && existing.tabId >= 0) {
            await chrome.tabs.update(existing.tabId, { active: true })
            await chrome.windows.update(existing.windowId, { focused: true })
            return
        }
        await chrome.tabs.create({ url: DASHBOARD_URL })
    } catch (err) {
        console.error('Could not open the dashboard:', err)
    }
})
