// LAN connection monitor.
//
// Staff devices on Wi-Fi can lose the host briefly (router restart, laptop
// sleep, cable change). This keeps the current screen open, shows a clear
// banner, and retries the health endpoint until the server answers again. It
// never redirects to a different address and never puts a token in a URL.

(function () {
  if (window.__nexuzyConnectionMonitor) return;
  window.__nexuzyConnectionMonitor = true;

  var RETRY_MS = 5000;
  var CHECK_MS = 30000;
  var timer = null;
  var checking = false;

  function banner() {
    var el = document.getElementById('nexuzy-connection-banner');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'nexuzy-connection-banner';
    el.style.cssText = [
      'position:fixed', 'left:0', 'right:0', 'top:0', 'z-index:2147483647',
      'display:none', 'align-items:center', 'justify-content:center', 'gap:10px',
      'padding:8px 14px', 'background:#7f1d1d', 'color:#fff',
      'font:600 13px/1.35 -apple-system,Segoe UI,Roboto,Arial,sans-serif',
      'box-shadow:0 2px 10px rgba(0,0,0,.35)'
    ].join(';');
    var text = document.createElement('span');
    text.id = 'nexuzy-connection-text';
    var retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = 'Retry now';
    retry.style.cssText = 'background:#fff;color:#7f1d1d;border:0;border-radius:6px;padding:3px 10px;font-weight:800;cursor:pointer';
    retry.onclick = function () { checkNow(); };
    el.appendChild(text);
    el.appendChild(retry);
    document.body.appendChild(el);
    return el;
  }

  function setOffline(show, detail) {
    var el = banner();
    el.style.display = show ? 'flex' : 'none';
    var text = document.getElementById('nexuzy-connection-text');
    if (text) {
      text.textContent = show
        ? 'Connection to the PMS server was lost. Your screen is kept open; retrying automatically…'
        : '';
      if (show && detail) text.textContent += ' (' + detail + ')';
    }
  }

  function checkNow() {
    if (checking) return Promise.resolve();
    checking = true;
    return fetch('/api/health', { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function () {
        setOffline(false);
      })
      .catch(function (err) {
        setOffline(true, err && err.message ? err.message : 'offline');
      })
      .finally(function () {
        checking = false;
      });
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(function () {
      checkNow().finally(schedule);
    }, RETRY_MS);
  }

  window.addEventListener('offline', function () {
    setOffline(true, navigator.onLine ? 'server unreachable' : 'this device is offline');
    schedule();
  });
  window.addEventListener('online', function () {
    checkNow();
  });

  setInterval(checkNow, CHECK_MS);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', checkNow);
  } else {
    checkNow();
  }
})();
