const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);

function setStatus(el, text, kind) {
    el.textContent = text;
    el.className = 'status ' + (kind || '');
}

function setConnection(kind, text, title) {
    $('connDot').className = 'dot ' + kind;
    $('connText').textContent = text;
    $('conn').title = title || 'Connection to your server';
}

document.addEventListener('DOMContentLoaded', async () => {
    $('settingsBtn').onclick = $('setupBtn').onclick = () => chrome.runtime.openOptionsPage();
    $('channelsBtn').onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL('channels.html') });

    const stored = await chrome.storage.local.get(['apiUrl', 'llm', 'detail']);
    const base = normalizeServerUrl(stored.apiUrl);
    $('openAppBtn').onclick = () => base ? chrome.tabs.create({ url: base }) : chrome.runtime.openOptionsPage();
    if (!base) {
        $('setup').hidden = false;
        $('main').hidden = true;
        setConnection('bad', 'Not set up');
        return;
    }

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const videoUrl = canonicalVideoUrl(tab?.url || '');
    if (videoUrl) {
        const id = new URL(videoUrl).searchParams.get('v');
        $('thumb').src = `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
        $('videoTitle').textContent = (tab.title || videoUrl).replace(/^\(\d+\)\s*/, '').replace(/ - YouTube$/, '');
        $('video').hidden = false;
        $('videoControls').hidden = false;
    } else {
        $('noVideo').hidden = false;
    }
    if (isYouTubeChannelPage(tab?.url || '')) $('addChannelSection').hidden = false;

    if (stored.detail) {
        const radio = document.querySelector(`input[name=depth][value="${stored.detail}"]`);
        if (radio) radio.checked = true;
    }
    document.querySelectorAll('input[name=depth]').forEach((r) =>
        r.addEventListener('change', () => chrome.storage.local.set({ detail: parseInt(r.value, 10) })));

    // Model list + connection check in one call.
    const settings = await send({ action: 'getSettings' });
    if (settings.success) {
        const s = settings.data;
        setConnection('ok', 'Connected', base);
        const select = $('model');
        select.options[0].textContent = `Default (${s.effective.label})`;
        select.add(new Option('Gemini', 'gemini'));
        if (s.options.providers.some((p) => p.id === 'claude' && p.available)) {
            for (const m of s.options.claude_models) select.add(new Option(`Claude · ${m}`, `claude:${m}`));
        }
        // A saved choice the server no longer offers falls back to Default.
        select.value = [...select.options].some((o) => o.value === stored.llm) ? stored.llm : '';
        select.onchange = () => chrome.storage.local.set({ llm: select.value });
        send({ action: 'rebuildMenus' });   // keep the right-click menu's model list current
    } else {
        setConnection('bad', settings.status === 401 ? 'Auth needed' : 'Offline', settings.error);
        setStatus($('status'), settings.error, 'err');
    }

    $('summarizeBtn').onclick = async () => {
        const btn = $('summarizeBtn');
        btn.disabled = true;
        setStatus($('status'), 'Sending…', 'info');
        const r = await send({
            action: 'summarize',
            url: videoUrl,
            detail: parseInt(document.querySelector('input[name=depth]:checked').value, 10),
            llm: $('model').value,
        });
        if (r.success) {
            btn.textContent = 'Queued ✓';
            setStatus($('status'), 'Queued. The summary will be emailed when it\'s ready.', 'ok');
        } else {
            btn.disabled = false;
            setStatus($('status'), r.error, 'err');
        }
    };

    $('addChannelBtn').onclick = async () => {
        const btn = $('addChannelBtn');
        btn.disabled = true;
        setStatus($('addChannelStatus'), 'Resolving channel…', 'info');
        const r = await send({ action: 'addChannelFromUrlOrId', urlOrId: tab.url });
        if (r.success) {
            btn.textContent = 'Channel added ✓';
            setStatus($('addChannelStatus'), r.data.channel_name ? `Now following ${r.data.channel_name}.` : 'Channel added.', 'ok');
        } else {
            btn.disabled = false;
            setStatus($('addChannelStatus'), r.error, 'err');
        }
    };
});
