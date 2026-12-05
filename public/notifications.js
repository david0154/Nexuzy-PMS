// Booking notification bell for the PMS header.
//
// Every new booking (front desk or Nexuzy Booking website) is written to the
// property's notification inbox by the server. This file only reads it: it
// polls the unread count, renders the panel and marks alerts as read.
// It never creates or edits a booking.

(function () {
  const POLL_MS = 45000;
  let polling = null;
  let items = [];
  let unread = 0;
  let open = false;
  let firstLoad = true;
  const seen = new Set();

  function esc(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function when(value) {
    if (!value) return '';
    const then = Date.parse(String(value).replace(' ', 'T') + 'Z');
    if (!Number.isFinite(then)) return String(value).slice(0, 16);
    const mins = Math.max(0, Math.round((Date.now() - then) / 60000));
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins} min ago`;
    const hours = Math.round(mins / 60);
    if (hours < 24) return `${hours} hr ago`;
    return `${Math.round(hours / 24)} day(s) ago`;
  }

  const SEVERITY = {
    critical: 'border-l-rose-500 bg-rose-500/5',
    warning: 'border-l-amber-500 bg-amber-500/5',
    success: 'border-l-emerald-500 bg-emerald-500/5',
    info: 'border-l-sky-500 bg-sky-500/5'
  };

  function badge() {
    const el = document.getElementById('notification-badge');
    if (!el) return;
    el.textContent = unread > 99 ? '99+' : String(unread);
    el.classList.toggle('hidden', unread <= 0);
  }

  function updateTitle() {
    const base = document.title.replace(/^\(\d+\+?\)\s*/, '');
    document.title = unread > 0 ? `(${unread > 99 ? '99+' : unread}) ${base}` : base;
  }

  function desktopAllowed() {
    return 'Notification' in window && Notification.permission === 'granted';
  }

  async function requestDesktopNotifications() {
    if (!('Notification' in window)) {
      alert('This browser cannot show desktop notifications.');
      return;
    }
    let permission = Notification.permission;
    if (permission !== 'granted') {
      permission = await Notification.requestPermission();
    }
    const hint = document.getElementById('notification-permission');
    if (hint) hint.classList.toggle('hidden', permission === 'granted');
    if (permission === 'granted') {
      try {
        new Notification('Desktop alerts are on', {
          body: 'New website bookings will pop up even when Nexuzy PMS is minimised in the background.'
        });
      } catch (err) { /* the permission is what matters */ }
    }
  }

  // A minimised or background window still gets a system notification for a
  // new website booking. Only unseen, unread alerts are announced.
  function notifyDesktop(fresh) {
    if (!fresh.length || !desktopAllowed()) return;
    if (!document.hidden && document.hasFocus()) return;
    fresh.slice(0, 3).forEach((n) => {
      try {
        const note = new Notification(n.title || 'New booking', {
          body: n.message || '',
          tag: n.id,
          icon: '/logo.png'
        });
        note.onclick = () => {
          window.focus();
          openNotification(n.id);
          note.close();
        };
      } catch (err) { /* older browsers without Notification constructor options */ }
    });
  }

  function render() {
    badge();
    updateTitle();
    const list = document.getElementById('notification-list');
    if (!list) return;
    if (!items.length) {
      list.innerHTML = '<div class="px-3 py-8 text-center text-xs text-slate-500">No booking notifications yet.</div>';
      return;
    }
    list.innerHTML = items.map((n) => {
      const read = Number(n.is_read) === 1;
      return `
        <button type="button" onclick="openNotification('${esc(n.id)}')"
          class="w-full text-left px-3 py-2.5 border-l-2 ${SEVERITY[n.severity] || SEVERITY.info} hover:bg-slate-800/60 transition ${read ? 'opacity-60' : ''}">
          <div class="flex items-start justify-between gap-2">
            <span class="text-[11px] font-bold text-white leading-snug">${esc(n.title)}</span>
            ${read ? '' : '<span class="mt-1 w-1.5 h-1.5 rounded-full bg-rose-400 shrink-0"></span>'}
          </div>
          ${n.message ? `<div class="text-[10px] text-slate-400 mt-1 whitespace-pre-line leading-snug">${esc(n.message)}</div>` : ''}
          <div class="text-[9px] text-slate-500 mt-1">${esc(when(n.created_at))}</div>
        </button>`;
    }).join('');
  }

  async function loadNotifications() {
    try {
      const data = await api('/notifications?limit=25');
      items = data.notifications || [];
      unread = Number(data.unread) || 0;
      const fresh = items.filter((n) => !seen.has(n.id) && Number(n.is_read) !== 1);
      items.forEach((n) => seen.add(n.id));
      if (!firstLoad) notifyDesktop(fresh);
      firstLoad = false;
      render();
    } catch (err) {
      // The backend may still be starting; the next poll retries silently.
    }
  }

  function toggleNotificationPanel(event) {
    if (event) event.stopPropagation();
    const panel = document.getElementById('notification-panel');
    const bell = document.getElementById('notification-bell');
    if (!panel) return;
    open = panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !open);
    if (bell) bell.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      loadNotifications();
      if ('Notification' in window && Notification.permission === 'default') {
        requestDesktopNotifications();
      }
    }
  }

  function closeNotificationPanel() {
    const panel = document.getElementById('notification-panel');
    const bell = document.getElementById('notification-bell');
    if (!panel || panel.classList.contains('hidden')) return;
    panel.classList.add('hidden');
    open = false;
    if (bell) bell.setAttribute('aria-expanded', 'false');
  }

  async function openNotification(id) {
    const item = items.find((n) => n.id === id);
    try {
      if (!item || Number(item.is_read) !== 1) {
        const data = await api(`/notifications/${encodeURIComponent(id)}/read`, { method: 'POST', body: '{}' });
        unread = Number(data.unread) || 0;
        const row = items.find((n) => n.id === id);
        if (row) row.is_read = 1;
        render();
      }
    } catch (err) {
      // Reading the alert is best-effort.
    }
    closeNotificationPanel();
    if (item && item.entity_type === 'reservation' && item.entity_id &&
        typeof openReservationManage === 'function') {
      openReservationManage(item.entity_id);
    }
  }

  async function markAllNotificationsRead() {
    try {
      const data = await api('/notifications/read-all', { method: 'POST', body: '{}' });
      unread = Number(data.unread) || 0;
      items = items.map((n) => ({ ...n, is_read: 1 }));
      render();
    } catch (err) {
      alert(err.message);
    }
  }

  function startNotificationPolling() {
    loadNotifications();
    if (polling) return;
    polling = setInterval(loadNotifications, POLL_MS);
  }

  document.addEventListener('click', (event) => {
    const panel = document.getElementById('notification-panel');
    const bell = document.getElementById('notification-bell');
    if (!panel || panel.classList.contains('hidden')) return;
    if (panel.contains(event.target) || (bell && bell.contains(event.target))) return;
    closeNotificationPanel();
  });

  // The app hides the header on the login/setup screens; polling simply fails
  // quietly until a session exists, then the next tick fills the bell.
  document.addEventListener('DOMContentLoaded', () => {
    if (localStorage.getItem('nexuzy_token')) startNotificationPolling();
  });

  // Coming back to the window refreshes the list (and the bell) immediately.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && localStorage.getItem('nexuzy_token')) loadNotifications();
  });

  window.loadNotifications = loadNotifications;
  window.toggleNotificationPanel = toggleNotificationPanel;
  window.openNotification = openNotification;
  window.markAllNotificationsRead = markAllNotificationsRead;
  window.requestDesktopNotifications = requestDesktopNotifications;
  window.startNotificationPolling = startNotificationPolling;
})();
