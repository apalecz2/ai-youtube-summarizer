// Shared by the service worker (importScripts) and the extension pages.

// Any YouTube video URL (watch, youtu.be, shorts, embed) -> canonical watch URL the
// backend accepts, or null. The backend doesn't parse /shorts/, so normalize here.
function canonicalVideoUrl(url) {
    let u;
    try { u = new URL(url); } catch { return null; }
    let id = null;
    if (u.hostname.endsWith('youtu.be')) id = u.pathname.slice(1);
    else if (u.hostname.endsWith('youtube.com')) {
        if (u.pathname === '/watch') id = u.searchParams.get('v');
        else id = (u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]+)/) || [])[1];
    }
    return id && /^[\w-]{6,}$/.test(id) ? `https://www.youtube.com/watch?v=${id}` : null;
}

// Channel pages: /@handle, /channel/UC..., /c/name, /user/name.
function isYouTubeChannelPage(url) {
    return /youtube\.com\/(@[\w.-]+|channel\/UC[\w-]+|c\/[\w-]+|user\/[\w-]+)/.test(url);
}

// "http://box.tailnet.ts.net:8000/" or ".../api" -> "http://box.tailnet.ts.net:8000"
function normalizeServerUrl(url) {
    let s = (url || '').trim().replace(/\/+$/, '').replace(/\/api$/, '');
    if (s && !/^https?:\/\//i.test(s)) s = 'http://' + s;
    return s;
}
