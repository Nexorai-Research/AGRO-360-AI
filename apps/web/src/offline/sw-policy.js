// What the service worker may cache (UC-275). A classic script on purpose: sw.js loads it with importScripts, and the tests import it as a module (it only sets a global).
// Rules: never touch another origin, never touch the API or the identity provider, never cache anything but GET. The app's own files are served from the cache and refreshed in the
// background, so the app opens without a network. Any page navigation falls back to the cached shell (index.html).
(function () {
  var VERSION = 'a360-shell-65';
  function strategyFor(url, method, ownOrigin, mode) {
    if (method !== 'GET') return 'bypass';
    var u = new URL(url);
    if (u.origin !== ownOrigin) return 'bypass';
    if (u.pathname.indexOf('/api/') === 0 || u.pathname.indexOf('/realms/') === 0) return 'bypass';
    if (mode === 'navigate') return 'shell';
    // films are streamed with byte ranges (partial answers cannot be cached): the browser fetches them itself
    if (/\.(mp4|webm)$/.test(u.pathname)) return 'bypass';
    if (u.pathname === '/index.html' || u.pathname === '/manifest.webmanifest' || u.pathname.indexOf('/src/') === 0) return 'static';
    return 'bypass';
  }
  globalThis.A360SW = {
    VERSION: VERSION,
    strategyFor: strategyFor,
    SHELL: ['/', '/index.html', '/manifest.webmanifest', '/src/main.js', '/src/styles.css'],
  };
})();
