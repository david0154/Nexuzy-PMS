// Booking notification bell for the PMS header.
//
// Every new booking (front desk or Nexuzy Booking website) is written to the
// property's notification inbox by the server. This file only reads it: it
// polls the unread count, renders the panel, filters and marks alerts as read.
// It never creates or edits a booking.

(function () {
  const POLL_MS = 45000;
  let polling = null;
  let items = [];
  let unread = 0;
  let open = false;
  let firstLoad = true;
  let lastChecked = null;
  let filter = localStorage.getItem('nexuzy_notification_filter') || 'all';
  const seen = new Set();

  const FILTERS = ['all', 'unread', 'bookings', 'alerts'];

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

  function dayGroup(value) {
    const then = Date.parse(String(value || '').replace(' ', 'T') + 'Z');
    if (!Number.isFinite(then)) return 'Earlier';
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const start = startOfToday.getTime();
    if (then >= start) return 'Today';
    if (then >= start - 86400000) return 'Yesterday';
    return 'Earlier';
  }

  function clockTime(value) {
    const then = Date.parse(String(value || '').replace(' ', 'T') + 'Z');
    if (!Number.isFinite(then)) return '';
    return new Date(then).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  const SEVERITY_LABEL = {
    critical: 'Urgent',
    warning: 'Check',
    success: 'Booking',
    info: 'Update'
  };

  function isBooking(n) {
    return n.entity_type === 'reservation' ||
      String(n.type || '').startsWith('booking') ||
      String(n.type || '').startsWith('reservation');
  }

  function isAlert(n) {
    return n.severity === 'critical' || n.severity === 'warning';
  }

  function matches(n) {
    if (filter === 'unread') return Number(n.is_read) !== 1;
    if (filter === 'bookings') return isBooking(n);
    if (filter === 'alerts') return isAlert(n);
    return true;
  }

  function badge() {
    const el = document.getElementById('notification-badge');
    if (el) {
      el.textContent = unread > 99 ? '99+' : String(unread);
      el.classList.toggle('hidden', unread <= 0);
    }
    const chip = document.getElementById('notification-unread-chip');
    if (chip) {
      chip.textContent = `${unread > 99 ? '99+' : unread} new`;
      chip.classList.toggle('hidden', unread <= 0);
    }
    const bell = document.getElementById('notification-bell');
    if (bell) {
      bell.setAttribute('aria-label', unread > 0
        ? `Notifications, ${unread} unread`
        : 'Notifications, none unread');
    }
  }

  function updateTitle() {
    const base = document.title.replace(/^\(\d+\+?\)\s*/, '');
    document.title = unread > 0 ? `(${unread > 99 ? '99+' : unread}) ${base}` : base;
  }

  function footer() {
    const checked = document.getElementById('notification-last-checked');
    if (checked) {
      checked.textContent = lastChecked
        ? `Checked ${lastChecked.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · every 45 s`
        : 'Checking…';
    }
    const state = document.getElementById('notification-desktop-state');
    if (state) {
      const allowed = 'Notification' in window && Notification.permission === 'granted';
      const blocked = 'Notification' in window && Notification.permission === 'denied';
      state.textContent = allowed ? 'Desktop alerts on' : (blocked ? 'Desktop alerts blocked in browser settings' : 'Desktop alerts off');
    }
    const permission = document.getElementById('notification-permission');
    if (permission) {
      const allowed = 'Notification' in window && Notification.permission === 'granted';
      permission.classList.toggle('hidden', allowed);
    }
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
    if (permission === 'denied') {
      // The browser will not ask again until the site setting is changed.
      alert('Notifications are blocked for this site. Open the browser site settings from the padlock or tune icon near the address bar, allow notifications, then try again.');
      return;
    }
    if (permission !== 'granted') {
      permission = await Notification.requestPermission();
    }
    footer();
    if (permission === 'granted') {
      try {
        new Notification('Desktop alerts are on', {
          body: 'New website bookings will pop up even when Nexuzy PMS is minimised in the background.'
        });
      } catch (err) { /* the permission is what matters */ }
    }
  }

  // Every unseen booking, room QR order and guest request gets a system
  // notification, whether the PMS window is in front or minimised. A booking
  // request or a room order is easy to miss in a busy inbox, so the desktop
  // popup is the point of the feature. Three at a time keeps a burst readable.
  function notifyDesktop(fresh) {
    if (!fresh.length || !desktopAllowed()) return;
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

  function renderFilters() {
    const counts = {
      unread: items.filter((n) => Number(n.is_read) !== 1).length,
      bookings: items.filter(isBooking).length,
      alerts: items.filter(isAlert).length
    };
    document.querySelectorAll('[data-notification-filter]').forEach((button) => {
      const key = button.dataset.notificationFilter;
      button.classList.toggle('is-active', key === filter);
      const base = { all: 'All', unread: 'Unread', bookings: 'Bookings', alerts: 'Alerts' }[key] || key;
      button.textContent = counts[key] ? `${base} (${counts[key] > 99 ? '99+' : counts[key]})` : base;
    });
  }

  function row(n) {
    const read = Number(n.is_read) === 1;
    const severity = ['critical', 'warning', 'success', 'info'].includes(n.severity) ? n.severity : 'info';
    return `
      <button type="button" class="nxc-bell-row nxc-bell-row--${severity}${read ? ' is-read' : ''}" data-notification-id="${esc(n.id)}">
        <span class="nxc-bell-row-head">
          <span class="nxc-bell-row-title">${esc(n.title || 'Notification')}</span>
          ${read ? '' : '<span class="nxc-bell-dot" aria-label="Unread"></span>'}
        </span>
        ${n.message ? `<span class="nxc-bell-row-body">${esc(n.message)}</span>` : ''}
        <span class="nxc-bell-row-meta">
          <span class="nxc-bell-tag">${esc(SEVERITY_LABEL[severity])}</span>
          <span>${esc(when(n.created_at))}</span>
        </span>
      </button>`;
  }

  function render() {
    badge();
    updateTitle();
    renderFilters();
    footer();
    const list = document.getElementById('notification-list');
    if (!list) return;

    const visible = items.filter(matches);
    if (!visible.length) {
      const message = !items.length
        ? 'No notifications yet. New bookings from the desk and your website appear here.'
        : (filter === 'unread'
          ? 'Everything is read. New alerts will appear here.'
          : 'Nothing in this filter right now.');
      list.innerHTML = `<div class="nxc-bell-empty">${esc(message)}</div>`;
      return;
    }

    const groups = ['Today', 'Yesterday', 'Earlier'];
    list.innerHTML = groups.map((group) => {
      const rows = visible.filter((n) => dayGroup(n.created_at) === group);
      if (!rows.length) return '';
      return `<div class="nxc-bell-group">
        <div class="nxc-bell-group-label">${group}</div>
        ${rows.map(row).join('')}
      </div>`;
    }).join('');
  }

  function setFilter(next) {
    filter = FILTERS.includes(next) ? next : 'all';
    localStorage.setItem('nexuzy_notification_filter', filter);
    render();
  }

  async function loadNotifications() {
    try {
      const data = await api('/notifications?limit=40');
      items = data.notifications || [];
      unread = Number(data.unread) || 0;
      lastChecked = new Date();
      const fresh = items.filter((n) => !seen.has(n.id) && Number(n.is_read) !== 1);
      items.forEach((n) => seen.add(n.id));
      if (!firstLoad) notifyDesktop(fresh);
      // Remember the newest item id so a restart does not replay old popups.
      if (items.length && items[0].id) {
        localStorage.setItem('nexuzy_notification_last_id', items[0].id);
      }
      firstLoad = false;
      render();
    } catch (err) {
      // Replace the initial loading text so a failed request never looks stuck.
      footer();
      if (firstLoad) {
        const list = document.getElementById('notification-list');
        if (list) list.innerHTML = `<div class="nxc-bell-empty">Could not load notifications. ${esc(err.message || 'Check the server and try Refresh.')}</div>`;
      }
    }
  }

  function refreshNotifications() {
    loadNotifications();
  }

  // A live change event (a new booking, a payment) arrives in seconds, so the
  // bell and the desktop popup no longer wait for the next 45-second poll.
  let refreshTimer = null;
  function scheduleNotificationRefresh(delay = 1200) {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      loadNotifications();
    }, delay);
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
      render();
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

  // Filters and rows are delegated, so re-rendering never loses a handler.
  document.addEventListener('click', (event) => {
    const filterButton = event.target.closest('[data-notification-filter]');
    if (filterButton) {
      setFilter(filterButton.dataset.notificationFilter);
      return;
    }
    const row = event.target.closest('[data-notification-id]');
    if (row) {
      openNotification(row.dataset.notificationId);
      return;
    }
    const panel = document.getElementById('notification-panel');
    const bell = document.getElementById('notification-bell');
    if (!panel || panel.classList.contains('hidden')) return;
    if (panel.contains(event.target) || (bell && bell.contains(event.target))) return;
    closeNotificationPanel();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeNotificationPanel();
  });

  // The app hides the header on the login/setup screens; polling simply fails
  // quietly until a session exists, then the next tick fills the bell.
  function bootNotifications() {
    if (localStorage.getItem('nexuzy_token')) startNotificationPolling();
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootNotifications);
  } else {
    bootNotifications();
  }

  // Coming back to the window refreshes the list (and the bell) immediately.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && localStorage.getItem('nexuzy_token')) loadNotifications();
  });

  window.loadNotifications = loadNotifications;
  window.refreshNotifications = refreshNotifications;
  window.scheduleNotificationRefresh = scheduleNotificationRefresh;
  window.toggleNotificationPanel = toggleNotificationPanel;
  window.openNotification = openNotification;
  window.markAllNotificationsRead = markAllNotificationsRead;
  window.requestDesktopNotifications = requestDesktopNotifications;
  window.startNotificationPolling = startNotificationPolling;
  window.setNotificationFilter = setFilter;
})();
