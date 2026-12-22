importScripts('common.js');

const VIDEO_LINKS = ['*://*.youtube.com/watch*', '*://*.youtube.com/shorts/*', '*://youtu.be/*'];
const CHANNEL_LINKS = ['*://*.youtube.com/@*', '*://*.youtube.com/channel/*',
                       '*://*.youtube.com/c/*', '*://*.youtube.com/user/*'];
const DEPTHS = { 1: 'Concise', 2: 'Standard', 3: 'Deep dive' };

chrome.runtime.onInstalled.addListener(() => {
    // Toolbar icon is active only on YouTube (Chrome greys it out elsewhere).
    chrome.action.disable();
    chrome.declarativeContent.onPageChanged.removeRules(undefined, () => {
        chrome.declarativeContent.onPageChanged.addRules([{
            conditions: [new chrome.declarativeContent.PageStateMatcher({ pageUrl: { hostSuffix: 'youtube.com' } })],
            actions: [new chrome.declarativeContent.ShowAction()],
        }]);
    });
    buildMenus();
});
chrome.runtime.onStartup.addListener(buildMenus);
chrome.storage.onChanged.addListener((changes) => {
    if (changes.apiUrl || changes.apiKey || changes.llm) buildMenus();
});

// ── API ───────────────────────────────────────────────────────

async function apiCall(path, method = 'GET', formDataObj = null) {
    const { apiUrl, apiKey } = await chrome.storage.local.get(['apiUrl', 'apiKey']);
    const base = normalizeServerUrl(apiUrl);
    if (!base) return { success: false, error: 'Server URL not set. Open the extension settings.' };

    // Key is optional: with AUTH_DISABLED=true on a Tailscale-only server none is needed.
    const options = { method, headers: apiKey ? { 'x-api-key': apiKey } : {}, signal: AbortSignal.timeout(15000) };
    if (formDataObj) {
        options.headers['Content-Type'] = 'application/x-www-form-urlencoded';
        options.body = new URLSearchParams(formDataObj).toString();
    }
    try {
        const res = await fetch(`${base}/api${path}`, options);
        if (!res.ok) {
            if (res.status === 401) return { success: false, status: 401,
                error: apiKey ? 'API key rejected by the server.' : 'Server requires an API key. Add it in settings.' };
            const text = await res.text();
            let detail = text;
            try { detail = JSON.parse(text).detail || text; } catch {}
            return { success: false, status: res.status, error: `Server error ${res.status}: ${detail}` };
        }
        return { success: true, data: await res.json() };
    } catch (e) {
        const why = e.name === 'TimeoutError' ? 'timed out' : 'unreachable';
        return { success: false, error: `Server ${why}. Is Tailscale connected?` };
    }
}

function summarize(url, detail, llm) {
    const canonical = canonicalVideoUrl(url);
    if (!canonical) return Promise.resolve({ success: false, error: 'Not a YouTube video link.' });
    return apiCall('/summarize', 'POST', { url: canonical, detail: detail || 2, llm: llm || '' });
}

// ── Right-click menus ─────────────────────────────────────────

// The model submenu mirrors the server's options; the choice is shared with the popup.
// Rebuilds are chained: two overlapping removeAll/create runs would collide on ids.
let menuBuild = Promise.resolve();
function buildMenus() {
    menuBuild = menuBuild.then(doBuildMenus, doBuildMenus);
    return menuBuild;
}

async function doBuildMenus() {
    const [{ llm = '' }, settings] = await Promise.all([chrome.storage.local.get('llm'), apiCall('/settings')]);
    const models = modelOptions(settings.success ? settings.data : null);
    const current = models.find((m) => m.spec === llm) || models[0];

    await chrome.contextMenus.removeAll();
    const link = { contexts: ['link'], targetUrlPatterns: VIDEO_LINKS };
    chrome.contextMenus.create({ id: 'summarize', title: `Summarize with ${current.short}`, ...link });
    for (const [d, name] of Object.entries(DEPTHS)) {
        chrome.contextMenus.create({ id: `depth:${d}`, parentId: 'summarize', title: name, ...link });
    }
    chrome.contextMenus.create({ id: 'sep', parentId: 'summarize', type: 'separator', ...link });
    chrome.contextMenus.create({ id: 'models', parentId: 'summarize', title: 'Model', ...link });
    for (const m of models) {
        chrome.contextMenus.create({ id: `llm:${m.spec}`, parentId: 'models', type: 'radio',
                                     checked: m === current, title: m.label, ...link });
    }
    chrome.contextMenus.create({ id: 'addChannel', title: 'Add channel to Summarizer',
                                 contexts: ['link'], targetUrlPatterns: CHANNEL_LINKS });
    chrome.contextMenus.create({ id: 'openApp', title: 'Open Summarizer app', contexts: ['action'] });
    chrome.contextMenus.create({ id: 'manageChannels', title: 'Manage channels', contexts: ['action'] });
}

// Same choices as the web app's LLMSelect. `short` is for the menu title.
function modelOptions(s) {
    const def = s ? s.effective.label : 'server setting';
    const out = [{ spec: '', label: `Default (${def})`, short: def }];
    out.push({ spec: 'gemini', label: 'Gemini', short: 'Gemini' });
    const claudeOk = s && s.options.providers.some((p) => p.id === 'claude' && p.available);
    for (const m of claudeOk ? s.options.claude_models : []) {
        out.push({ spec: `claude:${m}`, label: `Claude · ${m}`, short: `Claude ${m}` });
    }
    return out;
}

// Toolbar badge is the only feedback a context-menu click can give without a page.
function flashBadge(ok, message) {
    chrome.action.setBadgeBackgroundColor({ color: ok ? '#3fbf6f' : '#ff4d4f' });
    chrome.action.setBadgeText({ text: ok ? '✓' : '!' });
    chrome.action.setTitle({ title: message });
    setTimeout(() => {
        chrome.action.setBadgeText({ text: '' });
        chrome.action.setTitle({ title: 'Summarize this video' });
    }, ok ? 4000 : 10000);
}

chrome.contextMenus.onClicked.addListener(async (info) => {
    const id = String(info.menuItemId);
    if (id.startsWith('depth:')) {
        const { llm = '' } = await chrome.storage.local.get('llm');
        const r = await summarize(info.linkUrl, parseInt(id.slice(6), 10), llm);
        flashBadge(r.success, r.success ? 'Queued for summary' : r.error);
    } else if (id.startsWith('llm:')) {
        chrome.storage.local.set({ llm: id.slice(4) });
    } else if (id === 'addChannel') {
        const r = await addChannel(info.linkUrl);
        flashBadge(r.success, r.success ? 'Channel added' : r.error);
    } else if (id === 'manageChannels') {
        chrome.tabs.create({ url: chrome.runtime.getURL('channels.html') });
    } else if (id === 'openApp') {
        const { apiUrl } = await chrome.storage.local.get('apiUrl');
        if (apiUrl) chrome.tabs.create({ url: normalizeServerUrl(apiUrl) });
        else chrome.runtime.openOptionsPage();
    }
});

// ── Messages from extension pages ─────────────────────────────

chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
    const handlers = {
        summarize: () => summarize(request.url, request.detail, request.llm),
        getSettings: () => apiCall('/settings'),
        rebuildMenus: () => buildMenus().then(() => ({ success: true })),
        getChannels: () => apiCall('/channels'),
        removeChannel: () => apiCall(`/channels/${encodeURIComponent(request.channelId)}`, 'DELETE'),
        addChannelFromUrlOrId: () => addChannel(request.urlOrId),
        getFilters: () => apiCall(`/channels/${encodeURIComponent(request.channelId)}/filters`),
        addFilter: () => apiCall(`/channels/${encodeURIComponent(request.channelId)}/filters`, 'POST', {
            value: request.value,
            field: request.field || 'title',
            match_type: request.matchType || 'contains',
            action: request.filterAction || 'include',
        }),
        removeFilter: () => apiCall(`/channels/filters/${request.filterId}`, 'DELETE'),
    };
    const handler = handlers[request.action];
    if (!handler) return false;
    handler().then(sendResponse);
    return true;
});

async function addChannel(urlOrId) {
    const channelId = await resolveChannelId(urlOrId);
    if (!channelId) return { success: false, error: 'Could not find a YouTube channel ID for that input.' };
    return apiCall('/channels', 'POST', { channel_id: channelId });
}

async function resolveChannelId(input) {
    input = (input || '').trim();
    if (/^UC[\w-]{20,}$/.test(input)) return input;

    const match = input.match(/\/channel\/(UC[\w-]+)/);
    if (match) return match[1];

    // Fetch the page to extract it (works for /@handles and custom urls)
    let fetchUrl = input;
    if (!input.includes('youtube.com')) {
        if (!input.startsWith('@')) return null;
        fetchUrl = `https://www.youtube.com/${input}`;
    }
    try {
        const text = await (await fetch(fetchUrl)).text();
        const m = text.match(/<meta property="og:url" content="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]+)">/)
            || text.match(/<meta itemprop="(?:channelId|identifier)" content="(UC[\w-]+)">/);
        return m ? m[1] : null;
    } catch (e) {
        console.error('Error resolving channel ID', e);
        return null;
    }
}
