const $ = (id) => document.getElementById(id);

function showResult(ok, title, detail) {
    $('result').hidden = false;
    $('resultDot').className = 'dot ' + (ok ? 'ok' : 'bad');
    $('resultTitle').textContent = title;
    $('resultDetail').textContent = detail;
}

async function testConnection() {
    const r = await chrome.runtime.sendMessage({ action: 'getSettings' });
    if (r.success) showResult(true, 'Connected', `New summaries use ${r.data.effective.label}.`);
    else showResult(false, 'Could not connect', r.error);
}

document.addEventListener('DOMContentLoaded', async () => {
    const { apiUrl, apiKey } = await chrome.storage.local.get(['apiUrl', 'apiKey']);
    if (apiUrl) $('apiUrl').value = apiUrl;
    if (apiKey) $('apiKey').value = apiKey;
    if (apiUrl) testConnection();

    $('toggleKey').onclick = () => {
        const shown = $('apiKey').type === 'text';
        $('apiKey').type = shown ? 'password' : 'text';
        $('toggleKey').textContent = shown ? 'Show' : 'Hide';
    };
    $('channelsBtn').onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL('channels.html') });

    $('form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const url = normalizeServerUrl($('apiUrl').value);
        $('apiUrl').value = url;
        $('saveBtn').disabled = true;
        await chrome.storage.local.set({ apiUrl: url, apiKey: $('apiKey').value.trim() });
        $('status').textContent = 'Saved';
        $('status').className = 'status ok';
        await testConnection();
        $('saveBtn').disabled = false;
        setTimeout(() => { $('status').textContent = ''; }, 2000);
    });
});
