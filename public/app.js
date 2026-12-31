// Nexuzy PMS - Core Client Application
// Conforms to Nexuzy PMS PRD: Hotel, Restaurant, Group Stays, POS, Folios, GST, Housekeeping, Night Audit, Backups (.nxp), Setup Wizard & SMTP

const API_BASE = '/api/v1';

let currentUser = null;
let currentProperty = null;
let activeTab = 'dashboard';

// Restaurant POS State
let posOrderType = 'dine_in';
let selectedTableId = 'tbl-1';
let selectedRoomId = '';
let posCart = [];
let posCategories = [];
let posMenuItems = [];
let activePosOrderId = '';

// =========================================================
// API HELPER
// =========================================================
// Identifies this browser tab so live-update events it caused itself can be
// ignored instead of re-rendering the screen the user has just changed.
function nexuzyClientId() {
  let id = localStorage.getItem('nexuzy_client_id');
  if (!id) {
    id = (window.crypto && typeof crypto.randomUUID === 'function')
      ? crypto.randomUUID()
      : `c-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    localStorage.setItem('nexuzy_client_id', id);
  }
  return id;
}

// Every log and audit time is stored in UTC. The screen shows it in the hotel's
// time zone (India by default), so the audit ledger and stock log match the
// hotel clock instead of UTC.
function nexuzyTimeZone() {
  const tz = currentProperty && currentProperty.timezone ? String(currentProperty.timezone) : '';
  return tz || 'Asia/Kolkata';
}

function nexuzyParseServerTime(value) {
  const text = String(value === null || value === undefined ? '' : value).trim();
  if (!text) return null;
  // "2026-12-15 05:04:37" from SQLite CURRENT_TIMESTAMP is UTC.
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text)) {
    const d = new Date(text.replace(' ', 'T') + 'Z');
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatNexuzyDateTime(value, options) {
  const d = nexuzyParseServerTime(value);
  if (!d) return String(value === null || value === undefined ? '' : value);
  const opts = Object.assign({
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true
  }, options || {});
  try {
    return new Intl.DateTimeFormat('en-IN', { ...opts, timeZone: nexuzyTimeZone() }).format(d);
  } catch (err) {
    return new Intl.DateTimeFormat('en-IN', { ...opts, timeZone: 'Asia/Kolkata' }).format(d);
  }
}

function formatNexuzyDate(value) {
  return formatNexuzyDateTime(value, { hour: undefined, minute: undefined, second: undefined, hour12: undefined });
}

// Two screens asking for the same list at the same moment share one request.
// Without this, a live-update refresh and a tab switch each opened their own
// copy of the same slow query on a busy hotel server.
const inFlightGets = new Map();

async function api(path, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  if (method !== 'GET') return apiRequest(path, options);
  const cacheKey = `${path}|${localStorage.getItem('nexuzy_token') ? 'auth' : 'anon'}`;
  const running = inFlightGets.get(cacheKey);
  if (running) return running;
  const request = apiRequest(path, options);
  inFlightGets.set(cacheKey, request);
  // Remove it as soon as it settles, so the next click always reads fresh data.
  request.then(() => inFlightGets.delete(cacheKey), () => inFlightGets.delete(cacheKey));
  return request;
}

async function apiRequest(path, options = {}) {
  const token = localStorage.getItem('nexuzy_token');
  const headers = {
    'Content-Type': 'application/json',
    'X-Client-Id': nexuzyClientId(),
    ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
    ...(options.headers || {})
  };
  const { timeoutMs, noLogout, ...fetchOptions } = options;
  const limit = Number(timeoutMs) > 0 ? Number(timeoutMs) : 20000;
  let controller = null;
  let timer = null;
  if (!fetchOptions.signal && typeof AbortController !== 'undefined') {
    controller = new AbortController();
    fetchOptions.signal = controller.signal;
    timer = setTimeout(() => controller.abort(), limit);
  }

  try {
    const res = await fetch(`${API_BASE}${path}`, { ...fetchOptions, headers });
    if (res.status === 401 && !noLogout) {
      handleLogout();
      throw new Error('Session expired. Please log in.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const error = new Error(data.error || `Request failed (HTTP ${res.status})`);
      error.status = res.status;
      error.data = data;
      throw error;
    }
    return data;
  } catch (err) {
    if (err && err.name === 'AbortError') {
      const timeout = new Error(`The server did not answer within ${Math.round(limit / 1000)} seconds.`);
      timeout.code = 'TIMEOUT';
      throw timeout;
    }
    console.error(`API Error [${path}]:`, err);
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// =========================================================
// LIVE UPDATES (Server-Sent Events)
// =========================================================
// A booking, payment or KOT taken on another device is pushed to this screen
// instead of waiting for the next navigation. The stream carries no hotel data
// beyond "something in <entity> changed"; the screen re-reads through the normal
// authenticated endpoints.
let liveEvents = null;
let liveRefreshTimer = null;
let liveReconnectTimer = null;

function stopLiveUpdates() {
  if (liveReconnectTimer) { clearTimeout(liveReconnectTimer); liveReconnectTimer = null; }
  if (liveRefreshTimer) { clearTimeout(liveRefreshTimer); liveRefreshTimer = null; }
  if (liveEvents) {
    try { liveEvents.close(); } catch (err) { /* already closed */ }
    liveEvents = null;
  }
}

function scheduleLiveRefresh() {
  if (liveRefreshTimer) clearTimeout(liveRefreshTimer);
  liveRefreshTimer = setTimeout(() => {
    liveRefreshTimer = null;
    if (document.hidden) return;
    // Never pull a screen out from under someone mid-keystroke; try again.
    const focused = document.activeElement;
    if (focused && ['INPUT', 'TEXTAREA', 'SELECT'].includes(focused.tagName)) {
      scheduleLiveRefresh();
      return;
    }
    if (typeof switchTab === 'function' && activeTab) switchTab(activeTab);
  }, 700);
}

async function startLiveUpdates() {
  if (liveEvents || !localStorage.getItem('nexuzy_token')) return;
  try {
    const ticket = await api('/system/events/ticket', {
      method: 'POST',
      body: JSON.stringify({ client_id: nexuzyClientId() })
    });
    const source = new EventSource(`${API_BASE}/system/events?ticket=${encodeURIComponent(ticket.ticket)}`);
    liveEvents = source;
    source.addEventListener('change', (event) => {
      let data = null;
      try { data = JSON.parse(event.data); } catch (err) { data = null; }
      if (!data) return;
      // Alerts are per property, not per person: a payment confirmed at another
      // desk, or on this one, must raise its popup on every signed-in station.
      if (typeof scheduleNotificationRefresh === 'function') scheduleNotificationRefresh();
      if (data.origin && data.origin === nexuzyClientId()) return;
      scheduleLiveRefresh();
    });
    source.addEventListener('error', () => {
      // The ticket lives two minutes, so every reconnect needs a fresh one.
      try { source.close(); } catch (err) { /* already closed */ }
      if (liveEvents === source) liveEvents = null;
      if (liveReconnectTimer) clearTimeout(liveReconnectTimer);
      liveReconnectTimer = setTimeout(() => { liveReconnectTimer = null; startLiveUpdates(); }, 5000);
    });
    // Coming back to a background tab should show the current state at once.
    if (!window.__nexuzyLiveVisibilityHooked) {
      window.__nexuzyLiveVisibilityHooked = true;
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) return;
        if (!localStorage.getItem('nexuzy_token')) return;
        if (!liveEvents) startLiveUpdates();
        else if (activeTab) switchTab(activeTab);
      });
    }
  } catch (err) {
    // Server restarting or a network blip: retry without bothering the user.
    if (liveReconnectTimer) clearTimeout(liveReconnectTimer);
    liveReconnectTimer = setTimeout(() => { liveReconnectTimer = null; startLiveUpdates(); }, 10000);
  }
}

// =========================================================
// INITIALIZATION & FIRST-TIME SETUP CHECK
// =========================================================
document.addEventListener('DOMContentLoaded', () => {
  // Concierge UI ships light by default; dark is opt-in and remembered.
  applyTheme(localStorage.getItem('nexuzy_theme') === 'dark' ? 'dark' : 'light');
  initAppearanceControls();
  initApp();
});

// Startup state. The screen must always end in login, first-time setup, the
// dashboard or a clear recovery screen with Retry — never on the logo alone.
let startupState = 'starting';
let startupAttempt = 0;

function startupGate() { return document.getElementById('startup-gate'); }

function setStartupStatus(message) {
  const el = document.getElementById('startup-status');
  if (el) el.textContent = message;
}

function hideStartupGate() {
  startupState = 'ready';
  const gate = startupGate();
  if (gate) gate.style.display = 'none';
  const detail = document.getElementById('startup-detail');
  if (detail) detail.style.display = 'none';
  const retry = document.getElementById('startup-retry');
  if (retry) retry.style.display = 'none';
}

// Shows why the app could not start, keeps the technical detail for support,
// and offers a safe Retry. It never resets data or the saved session.
function showStartupFailure(category, err) {
  startupState = 'failed';
  const gate = startupGate();
  if (gate) gate.style.display = 'flex';
  const text = {
    server: 'Nexuzy PMS could not be reached. Check that the application is still running.',
    database: 'The hotel database did not answer. It was not changed. Wait a moment and press Retry.',
    setup: 'The setup status could not be read. Press Retry.',
    auth: 'The sign-in check failed. Press Retry.',
    app: 'The screen could not finish loading. Press Retry.',
    script: 'A part of the application did not load. Check the network connection and press Retry.'
  }[category] || 'Nexuzy PMS could not start. Press Retry.';
  setStartupStatus(text);
  const detail = document.getElementById('startup-detail');
  if (detail) {
    const technical = err && (err.message || String(err));
    detail.textContent = `Error type: ${category}${technical ? ` — ${technical}` : ''}`;
    detail.style.display = 'block';
  }
  const retry = document.getElementById('startup-retry');
  if (retry) retry.style.display = 'inline-block';
  document.getElementById('login-modal')?.classList.add('hidden');
  document.getElementById('modal-setup-wizard')?.classList.add('hidden');
  console.error(`[startup:${category}]`, err);
}

function retryStartup() {
  const retry = document.getElementById('startup-retry');
  if (retry) retry.style.display = 'none';
  const detail = document.getElementById('startup-detail');
  if (detail) detail.style.display = 'none';
  initApp();
}

// An unexpected script error while the gate is still showing must become a
// recovery screen, not a frozen logo.
window.addEventListener('error', (event) => {
  if (startupState === 'starting' && startupGate() && startupGate().style.display !== 'none') {
    showStartupFailure('script', new Error(event.message || 'Script error'));
  }
});

async function initApp() {
  startupAttempt += 1;
  const attempt = startupAttempt;
  startupState = 'starting';
  const gate = startupGate();
  if (gate) gate.style.display = 'flex';
  const retry = document.getElementById('startup-retry');
  if (retry) retry.style.display = 'none';
  const detail = document.getElementById('startup-detail');
  if (detail) detail.style.display = 'none';
  document.getElementById('login-modal')?.classList.add('hidden');
  document.getElementById('modal-setup-wizard')?.classList.add('hidden');

  // 1. Server and database readiness. A failed check never looks like
  // "please log in": on a new installation there is no account yet.
  setStartupStatus('Checking the server and database...');
  let statusRes;
  try {
    statusRes = await api('/setup/status', { timeoutMs: 15000, noLogout: true });
  } catch (err) {
    if (attempt !== startupAttempt) return;
    if (err && err.status === 503) showStartupFailure('database', err);
    else showStartupFailure('server', err);
    return;
  }
  if (attempt !== startupAttempt) return;
  if (!statusRes || statusRes.ready === false || (statusRes.database && statusRes.database !== 'ok')) {
    showStartupFailure('database', new Error('Database check did not pass.'));
    return;
  }
  window.pmsSetupStatus = statusRes;

  // 2. Setup state.
  if (!statusRes.initialized) {
    hideStartupGate();
    showSetupWizard();
    return;
  }

  // 3. Saved session. No token means the login screen; an expired or revoked
  // token also means login. A server or database error does not.
  const token = localStorage.getItem('nexuzy_token');
  if (!token) {
    hideStartupGate();
    showLoginModal();
    return;
  }

  setStartupStatus('Signing in to the saved session...');
  let meRes;
  try {
    meRes = await api('/auth/me', { timeoutMs: 15000, noLogout: true });
  } catch (err) {
    if (attempt !== startupAttempt) return;
    if (err && (err.status === 401 || err.status === 403)) {
      localStorage.removeItem('nexuzy_token');
      currentUser = null;
      hideStartupGate();
      showLoginModal();
      const errorEl = document.getElementById('login-error');
      if (errorEl) {
        errorEl.textContent = 'Your session has ended. Please sign in again.';
        errorEl.classList.remove('hidden');
      }
      return;
    }
    if (err && err.status === 503) showStartupFailure('database', err);
    else showStartupFailure('auth', err);
    return;
  }
  if (attempt !== startupAttempt) return;

  try {
    currentUser = meRes.user;
    updateUserUI();
    setStartupStatus('Loading the hotel...');
    const propRes = await api('/properties/current', { timeoutMs: 15000 });
    currentProperty = propRes.property;
    updatePropertyUI();

    hideLoginModal();
    hideSetupWizard();
    hideStartupGate();
    switchTab(defaultTabForCurrentUser());
    applyDeepLink();
    startKitchenOrderPolling();
    startLiveUpdates();
    if (typeof startNotificationPolling === 'function') startNotificationPolling();
    if (typeof maybeAutoCheckUpdates === 'function') maybeAutoCheckUpdates();
  } catch (err) {
    if (attempt !== startupAttempt) return;
    showStartupFailure(err && err.status === 503 ? 'database' : 'app', err);
  }
}

let serverNotReadyTimer = null;

// Kept for older callers: the recovery screen now lives on the startup gate.
function showServerNotReady(message) {
  showStartupFailure('server', new Error(message || 'The server did not answer.'));
}

// If the main script itself never runs (missing file, failed download), the
// gate must still not sit forever. Show a recovery screen after 25 seconds.
setTimeout(() => {
  if (startupState === 'starting' && document.getElementById('startup-status')?.textContent === 'Starting Nexuzy PMS...') {
    showStartupFailure('script', new Error('The application script did not start. Reload the window or press Retry.'));
  }
}, 25000);

function revealSetupWizard() {
  hideStartupGate();
  document.getElementById('modal-setup-wizard').classList.remove('hidden');
  document.getElementById('login-modal').classList.add('hidden');
  document.getElementById('setup-terms-note')?.classList.add('hidden');
}

function showSetupWizard() {
  const terms = document.getElementById('modal-terms');
  const note = document.getElementById('setup-terms-note');
  document.getElementById('login-modal')?.classList.add('hidden');

  // Already visible: the user is reading it, so just wait for "I agree".
  if (terms && !terms.classList.contains('hidden')) {
    if (note) note.classList.remove('hidden');
    document.addEventListener('nexuzy:terms-accepted', revealSetupWizard, { once: true });
    return;
  }

  // The status request that calls this normally answers before the terms check
  // does, so the window is still hidden at this point. Wait for the check
  // itself instead of trusting that hidden state — otherwise the terms window
  // opens on top of the wizard and swallows its clicks.
  const pending = typeof window.pmsTermsReady === 'function'
    ? window.pmsTermsReady()
    : window.pmsTermsReady;
  if (!pending || typeof pending.then !== 'function') {
    revealSetupWizard();
    return;
  }

  Promise.resolve(pending).then((data) => {
    if (!data || data.accepted !== false) {
      revealSetupWizard();
      return;
    }
    // Terms were not accepted: keep the wizard hidden and show the terms
    // window, then reveal the wizard once they agree.
    if (note) note.classList.remove('hidden');
    document.getElementById('login-modal')?.classList.add('hidden');
    if (terms && terms.classList.contains('hidden')) window.openTermsModal(false);
    document.addEventListener('nexuzy:terms-accepted', revealSetupWizard, { once: true });
  }).catch(() => revealSetupWizard());
}

function hideSetupWizard() {
  document.getElementById('modal-setup-wizard').classList.add('hidden');
}

function showLoginModal() {
  hideStartupGate();
  document.getElementById('login-modal').classList.remove('hidden');
  document.getElementById('modal-setup-wizard').classList.add('hidden');
}

function hideLoginModal() {
  document.getElementById('login-modal').classList.add('hidden');
}

const LOGO_MAX_BYTES = 1.5 * 1024 * 1024;
const LOGO_MAX_DIMENSION = 1024;

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.readAsDataURL(file);
  });
}

function dataUrlBytes(dataUrl) {
  const base64 = String(dataUrl).split(',')[1] || '';
  return Math.floor((base64.length * 3) / 4);
}

// Resize and re-encode logos before upload. Phone photos are often larger than
// the server limit, and WebP cannot be embedded in PDF bills. 1024 px is ample
// for a header mark or printed invoice.
async function readImageFileAsDataUrl(file) {
  if (!file) throw new Error('Choose an image file.');
  if (!/^image\/(png|jpe?g|webp)$/i.test(file.type || '')) {
    throw new Error('Upload a PNG, JPG or WebP image file.');
  }

  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, LOGO_MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, width, height);
    if (typeof bitmap.close === 'function') bitmap.close();

    let dataUrl = canvas.toDataURL('image/png');
    if (dataUrlBytes(dataUrl) > LOGO_MAX_BYTES) {
      // JPEG keeps photographic logos under the limit; paint white first so
      // transparent areas do not turn black.
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    }
    if (dataUrlBytes(dataUrl) > LOGO_MAX_BYTES) {
      throw new Error('Logo is still larger than 1.5 MB after resizing. Try a simpler image.');
    }
    return dataUrl;
  } catch (err) {
    if (err && /larger than 1\.5 MB/.test(err.message || '')) throw err;
    const raw = await readFileAsDataUrl(file);
    if (dataUrlBytes(raw) > LOGO_MAX_BYTES) {
      throw new Error('Logo must be 1.5 MB or smaller. Resize the image and try again.');
    }
    return raw;
  }
}

function previewSetupLogo(input) {
  const preview = document.getElementById('setup-logo-preview');
  if (!preview || !input.files || !input.files.length) return;
  readImageFileAsDataUrl(input.files[0])
    .then(dataUrl => { preview.src = dataUrl; })
    .catch(err => { input.value = ''; alert(err.message); });
}

// Handle First Time Hotel Setup
async function handleFirstTimeSetup(e) {
  e.preventDefault();
  const errorEl = document.getElementById('setup-error');
  errorEl.classList.add('hidden');

  const payload = {
    hotel_name: document.getElementById('setup-hotel-name').value.trim(),
    hotel_code: document.getElementById('setup-hotel-code').value.trim(),
    phone: document.getElementById('setup-phone').value.trim(),
    email: document.getElementById('setup-email').value.trim(),
    address: document.getElementById('setup-address').value.trim(),
    city: document.getElementById('setup-city').value.trim(),
    state: document.getElementById('setup-state').value.trim(),
    country: document.getElementById('setup-country').value.trim(),
    gstin: document.getElementById('setup-gstin').value.trim(),
    bank_name: document.getElementById('setup-bank-name').value.trim(),
    bank_account_number: document.getElementById('setup-bank-acc').value.trim(),
    bank_ifsc: document.getElementById('setup-bank-ifsc').value.trim(),
    bank_branch: document.getElementById('setup-bank-branch').value.trim(),
    upi_id: document.getElementById('setup-upi-id').value.trim(),
    upi_name: document.getElementById('setup-upi-name').value.trim(),
    default_room_tax_rate: Number(document.getElementById('setup-room-tax').value) || 12.0,
    default_restaurant_tax_rate: Number(document.getElementById('setup-rest-tax').value) || 5.0,
    currency_symbol: document.getElementById('setup-currency-sym').value.trim() || '₹',
    admin_full_name: document.getElementById('setup-admin-name').value.trim(),
    admin_email: document.getElementById('setup-admin-email').value.trim(),
    admin_username: document.getElementById('setup-admin-username').value.trim(),
    admin_password: document.getElementById('setup-admin-password').value
  };

  const logoInput = document.getElementById('setup-logo-input');
  if (logoInput && logoInput.files.length) {
    try {
      payload.logo_data_url = await readImageFileAsDataUrl(logoInput.files[0]);
    } catch (readErr) {
      errorEl.textContent = readErr.message;
      errorEl.classList.remove('hidden');
      return;
    }
  }

  const submitBtn = e.submitter || document.querySelector('#form-setup-wizard button[type="submit"]');
  const originalLabel = submitBtn ? submitBtn.textContent : '';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = 'Setting up... please wait';
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);

  try {
    const res = await api('/setup/initialize', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    localStorage.setItem('nexuzy_token', res.token);
    currentUser = res.user;
    currentProperty = res.property;
  } catch (err) {
    // The setup may have been saved while its answer never reached this browser
    // (timeout, dropped connection, closed tab). Retrying is refused as a
    // duplicate, which left the user stuck on the wizard with no way to the
    // login screen even though the account exists.
    if (err && /already initialized/i.test(err.message || '')) {
      hideSetupWizard();
      showLoginModal();
      alert('Setup was already saved. Please log in with the administrator account you just created.');
      return;
    }
    errorEl.textContent = err && err.name === 'AbortError'
      ? 'The server did not answer within 45 seconds. Close any other Nexuzy PMS window and try again.'
      : err.message;
    errorEl.classList.remove('hidden');
    return;
  } finally {
    clearTimeout(timer);
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = originalLabel;
    }
  }

  // Setup is saved. Open the app before anything else, and never let a later
  // error hide this success behind the wizard.
  try {
    updateUserUI();
    updatePropertyUI();
    hideSetupWizard();
    switchTab(defaultTabForCurrentUser());
    applyDeepLink();
    startKitchenOrderPolling();
    startLiveUpdates();
    if (typeof startNotificationPolling === 'function') startNotificationPolling();
    if (typeof maybeAutoCheckUpdates === 'function') maybeAutoCheckUpdates();
  } catch (uiErr) {
    console.error('Post-setup UI error:', uiErr);
    // The account exists, so a reload shows the login screen instead of a blank
    // page.
    location.reload();
    return;
  }

  alert('Hotel setup complete! Welcome to Nexuzy PMS.');

  // Not awaited: a slow PowerShell must not hold up the screen. The Windows
  // installer already ships a desktop icon, so it is not offered there.
  const status = window.pmsSetupStatus || {};
  if (status.shortcut_supported && confirm('Create a desktop shortcut for Nexuzy PMS on this computer?')) {
    api('/setup/shortcut', { method: 'POST', body: '{}' })
      .then(() => alert('Desktop shortcut created.'))
      .catch(shortcutErr => alert(`${shortcutErr.message} You can create it later from Settings.`));
  }
}

// Handle Login
document.getElementById('login-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const username = document.getElementById('login-username').value;
  const password = document.getElementById('login-password').value;
  const errorEl = document.getElementById('login-error');
  errorEl.classList.add('hidden');

  try {
    const res = await fetch(`${API_BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Login failed');

    localStorage.setItem('nexuzy_token', data.token);
    currentUser = data.user;
    updateUserUI();

    const propRes = await api('/properties/current');
    currentProperty = propRes.property;
    updatePropertyUI();

    hideLoginModal();
    hideStartupGate();
    errorEl.classList.add('hidden');
    switchTab(defaultTabForCurrentUser());
    startKitchenOrderPolling();
    startLiveUpdates();
    if (typeof startNotificationPolling === 'function') startNotificationPolling();
    // The login click is a user action, which is the one moment a browser
    // accepts a request for desktop notification permission. Without it, the
    // popup for a new booking or payment stays off until someone finds the
    // button in the notification panel.
    if ('Notification' in window && Notification.permission === 'default' &&
        typeof requestDesktopNotifications === 'function') {
      requestDesktopNotifications();
    }
    if (typeof maybeAutoCheckUpdates === 'function') maybeAutoCheckUpdates();
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.classList.remove('hidden');
  }
});

function handleLogout() {
  const token = localStorage.getItem('nexuzy_token');
  if (token) {
    fetch(`${API_BASE}/auth/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      keepalive: true
    }).catch(() => {});
  }
  localStorage.removeItem('nexuzy_token');
  currentUser = null;
  stopKitchenOrderPolling();
  stopLiveUpdates();
  showLoginModal();
}

// =========================================================
// ROLE BASED ACCESS
// A role only receives the screens it needs. `null` means every screen.
// This mirrors the server-side requireRoles guards: hiding a button is a
// usability aid, the API still rejects an out-of-role action.
// =========================================================
const ROLE_TAB_ACCESS = {
  admin: null,
  general_manager: null,
  // Front office owns arrivals, bookings, folios and the guest-facing screens.
  front_desk: ['dashboard', 'frontdesk', 'groups', 'reservations', 'rooms', 'allocation', 'roomqr', 'reviewqr', 'revenue', 'restaurant', 'folios', 'cashier', 'reports'],
  cashier: ['dashboard', 'frontdesk', 'reservations', 'folios', 'cashier', 'expenses', 'restaurant', 'reports'],
  // The accountant owns the books and reads financial reports, but does not
  // need the front-office booking screens.
  accountant: ['dashboard', 'folios', 'cashier', 'expenses', 'inventory', 'accounting', 'revenue', 'reports'],
  // Operational roles never receive the management dashboard or booking screens.
  captain: ['restaurant'],
  waiter: ['restaurant'],
  kitchen: ['restaurant'],
  housekeeping: ['rooms'],
  maintenance: ['rooms'],
  inventory: ['inventory']
};

// The first screen a role lands on. There is no point opening a dashboard a role
// cannot use, especially on a kitchen tablet or a housekeeping phone.
const ROLE_DEFAULT_TAB = {
  captain: 'restaurant',
  waiter: 'restaurant',
  kitchen: 'restaurant',
  housekeeping: 'rooms',
  maintenance: 'rooms',
  inventory: 'inventory'
};

// Feature-level permissions inside a screen. Hiding a control is a usability
// aid; the server still rejects an out-of-role action.
const ROLE_FEATURES = {
  pos_order: ['admin', 'general_manager', 'front_desk', 'cashier', 'captain', 'waiter'],
  manage_menu: ['admin', 'general_manager'],
  manage_tables: ['admin', 'general_manager'],
  table_bookings: ['admin', 'general_manager', 'front_desk', 'cashier', 'captain'],
  kds: ['admin', 'general_manager', 'front_desk', 'cashier', 'captain', 'waiter', 'kitchen'],
  serve_order: ['admin', 'general_manager', 'front_desk', 'cashier', 'captain', 'waiter'],
  manage_rooms: ['admin', 'general_manager', 'front_desk'],
  housekeeping_board: ['admin', 'general_manager', 'front_desk', 'housekeeping'],
  raise_maintenance: ['admin', 'general_manager', 'front_desk', 'cashier', 'housekeeping', 'maintenance'],
  resolve_maintenance: ['admin', 'general_manager', 'front_desk', 'maintenance'],
  guest_request_inbox: ['admin', 'general_manager', 'front_desk', 'cashier', 'housekeeping', 'maintenance'],
  manage_review_qr: ['admin', 'general_manager']
};

// Roles that receive live guest-service request alerts (matches the server inbox).
const GUEST_REQUEST_ALERT_ROLES = ['admin', 'general_manager', 'front_desk', 'cashier', 'housekeeping', 'maintenance', 'reception'];

function canAccessTab(tabId) {
  if (!currentUser) return true;
  const allowed = ROLE_TAB_ACCESS[currentUser.role];
  if (allowed === undefined || allowed === null) return true;
  return allowed.includes(tabId);
}

function canDo(feature) {
  if (!currentUser) return true;
  if (!currentUser.role) return false;
  if (['admin', 'general_manager'].includes(currentUser.role)) return true;
  const allowed = ROLE_FEATURES[feature];
  if (!allowed) return true;
  return allowed.includes(currentUser.role);
}

// Deep links such as /kitchen, /reception and /service open the matching screen
// after sign-in, on the one staff hostname.
function applyDeepLink() {
  const params = new URLSearchParams(window.location.search);
  const tab = params.get('tab');
  const sub = params.get('sub');
  if (!tab) return false;
  if (!canAccessTab(tab)) return false;
  switchTab(tab);
  if (sub && typeof setPosSubTab === 'function') setPosSubTab(sub);
  return true;
}

function defaultTabForCurrentUser() {
  if (!currentUser) return 'dashboard';
  const preferred = ROLE_DEFAULT_TAB[currentUser.role];
  if (preferred && canAccessTab(preferred)) return preferred;
  return canAccessTab('dashboard') ? 'dashboard' : 'restaurant';
}

function applyRolePermissions() {
  document.querySelectorAll('[id^="tab-btn-"]').forEach(btn => {
    const tabId = btn.id.replace('tab-btn-', '');
    btn.classList.toggle('hidden', !canAccessTab(tabId));
  });

  document.querySelectorAll('[data-perm]').forEach(el => {
    el.classList.toggle('hidden', !canDo(el.dataset.perm));
  });

  // The maintenance queue takes the full width when the cleaning board is hidden.
  const maintCard = document.getElementById('maint-tickets-card');
  if (maintCard) {
    maintCard.classList.toggle('lg:col-span-3', !canDo('housekeeping_board'));
    maintCard.classList.toggle('lg:col-span-1', canDo('housekeeping_board'));
  }

  // A section heading in the More menu is pointless when all its items are hidden.
  const menu = document.getElementById('nav-more-menu');
  if (menu) {
    menu.querySelectorAll(':scope > div').forEach(heading => {
      const buttons = [];
      let next = heading.nextElementSibling;
      while (next && next.tagName === 'BUTTON') { buttons.push(next); next = next.nextElementSibling; }
      heading.classList.toggle('hidden', buttons.length > 0 && buttons.every(b => b.classList.contains('hidden')));
    });
    const moreBtn = document.getElementById('nav-more-btn');
    if (moreBtn) {
      const anyVisible = [...menu.querySelectorAll('button')].some(b => !b.classList.contains('hidden'));
      moreBtn.classList.toggle('hidden', !anyVisible);
    }
  }
}

function updateUserUI() {
  if (!currentUser) return;
  document.getElementById('header-user-name').textContent = currentUser.full_name;
  document.getElementById('header-user-role').textContent = currentUser.role.replace('_', ' ');
  applyRolePermissions();
}

function updatePropertyUI() {
  if (!currentProperty) return;
  document.getElementById('header-prop-name').textContent = currentProperty.name;
  document.getElementById('header-prop-code').textContent = currentProperty.code;
  document.getElementById('header-gstin').textContent = currentProperty.gstin || 'Not Configured';
  document.getElementById('header-business-date').textContent = currentProperty.business_date;
  const logo = document.getElementById('header-logo');
  if (logo && currentProperty.logo_url) logo.src = currentProperty.logo_url;
  // The hotel logo is the brand mark inside the app only. The window and
  // application icon stay the Nexuzy PMS icon, so a logo change never swaps it.
  // The saved hotel theme applies to every user of this property.
  if (currentProperty.ui_theme && typeof applyUiTheme === 'function') {
    applyUiTheme(currentProperty.ui_theme, true);
    if (typeof renderThemePicker === 'function') renderThemePicker();
  }
}

// =========================================================
// TAB SWITCHING
// =========================================================
function toggleMoreMenu(event) {
  if (event) event.stopPropagation();
  const menu = document.getElementById('nav-more-menu');
  const button = document.getElementById('nav-more-btn');
  if (!menu) return;
  const willOpen = menu.classList.contains('hidden');
  menu.classList.toggle('hidden', !willOpen);
  if (button) button.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
  if (!willOpen) return;
  const anchor = button ? button.getBoundingClientRect() : null;
  if (anchor) {
    menu.style.top = `${Math.round(anchor.bottom + 6)}px`;
    menu.style.right = `${Math.round(Math.max(8, window.innerWidth - anchor.right))}px`;
    menu.style.left = 'auto';
  }
}

function closeMoreMenu() {
  const menu = document.getElementById('nav-more-menu');
  const button = document.getElementById('nav-more-btn');
  if (menu) menu.classList.add('hidden');
  if (button) button.setAttribute('aria-expanded', 'false');
}

document.addEventListener('click', (event) => {
  const menu = document.getElementById('nav-more-menu');
  if (!menu || menu.classList.contains('hidden')) return;
  if (!menu.contains(event.target) && event.target.id !== 'nav-more-btn') closeMoreMenu();
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    closeMoreMenu();
    if (typeof closeSidebar === 'function') closeSidebar();
  }
});

function switchTab(tabId) {
  // Never leave a staff member on a screen their role does not own, even when a
  // shortcut or a stale link asks for it.
  if (!canAccessTab(tabId)) tabId = defaultTabForCurrentUser();
  activeTab = tabId;
  closeMoreMenu();
  // On a phone the sidebar is an overlay; picking a module closes it.
  if (typeof closeSidebar === 'function') closeSidebar();

  document.querySelectorAll('.tab-button').forEach(btn => {
    btn.classList.remove('active-tab');
  });
  const activeBtn = document.getElementById(`tab-btn-${tabId}`);
  if (activeBtn) activeBtn.classList.add('active-tab');

  document.querySelectorAll('.tab-content').forEach(el => {
    el.classList.add('hidden');
  });

  const activeContent = document.getElementById(`tab-${tabId}`);
  if (activeContent) activeContent.classList.remove('hidden');

  if (tabId === 'dashboard') loadDashboardData();
  else if (tabId === 'frontdesk') loadFrontDeskData();
  else if (tabId === 'groups') loadGroupsData();
  else if (tabId === 'reservations') loadReservationsData();
  else if (tabId === 'rooms') loadRoomsHousekeepingData();
  else if (tabId === 'allocation' && typeof loadAllocationPage === 'function') loadAllocationPage();
  else if (tabId === 'roomqr' && typeof loadRoomQrManagement === 'function') loadRoomQrManagement();
  else if (tabId === 'reviewqr' && typeof loadReviewQr === 'function') loadReviewQr();
  else if (tabId === 'restaurant') loadRestaurantPosData();
  else if (tabId === 'folios') loadFoliosData();
  else if (tabId === 'cashier') loadCashierShiftData();
  else if (tabId === 'expenses') loadExpensesData();
  else if (tabId === 'accounting' && typeof loadAccountingPage === 'function') loadAccountingPage();
  else if (tabId === 'revenue' && typeof loadRevenuePage === 'function') {
    loadRevenuePage();
    if (typeof loadRevenuePreviewOptions === 'function') loadRevenuePreviewOptions();
  }
  else if (tabId === 'inventory') { loadInventoryData(); if (typeof loadPurchasingData === 'function') loadPurchasingData(); }
  else if (tabId === 'nightaudit') loadNightAuditData();
  else if (tabId === 'reports') loadReportsData();
  else if (tabId === 'settings') {
    loadSettingsData();
    if (typeof showSettingsGroup === 'function') showSettingsGroup(localStorage.getItem('nexuzy_settings_group') || 'all');
  }
}

// =========================================================
// 1. DASHBOARD
// =========================================================
async function loadDashboardData() {
  // A role without the dashboard must not fetch management figures at all.
  if (!canAccessTab('dashboard')) return;
  if (typeof loadBookingOptions === 'function') loadBookingOptions();
  try {
    // The figures and the room rack are independent: ask for both at once
    // instead of one after the other.
    const [data, roomsRes] = await Promise.all([api('/reports/dashboard'), api('/rooms')]);
    const hm = data.hotel_metrics;
    const rm = data.restaurant_metrics;
    const fm = data.financial_metrics;

    document.getElementById('stat-occupancy-rate').textContent = `${hm.occupancy_percentage}%`;
    document.getElementById('stat-occupied-rooms').textContent = hm.occupied_rooms;
    document.getElementById('stat-total-rooms').textContent = hm.total_rooms;
    document.getElementById('stat-available-rooms').textContent = hm.available_rooms;
    document.getElementById('stat-clean-rooms').textContent = hm.clean_rooms;
    document.getElementById('stat-inhouse-guests').textContent = hm.in_house_guests;
    document.getElementById('stat-today-arrivals').textContent = hm.today_arrivals;
    document.getElementById('stat-open-kots').textContent = rm.open_kots;
    document.getElementById('stat-active-tables').textContent = rm.occupied_tables;
    document.getElementById('stat-today-collections').textContent = `₹${(fm.total_collections_today || 0).toLocaleString()}`;
    document.getElementById('stat-expenses-today').textContent = `₹${(fm.expenses_today || 0).toLocaleString()}`;
    const netEl = document.getElementById('stat-net-today');
    netEl.textContent = `₹${(fm.net_today || 0).toLocaleString()}`;
    netEl.className = `text-2xl font-black mt-1 ${Number(fm.net_today) < 0 ? 'text-rose-400' : 'text-emerald-400'}`;

    renderRoomRack(roomsRes.rooms);
    if (typeof loadWeatherWidget === 'function') loadWeatherWidget();
    if (typeof loadDashboardDemandPricing === 'function') loadDashboardDemandPricing();
  } catch (err) {
    console.error('Error loading dashboard:', err);
  }
}

// Demand pricing summary on the dashboard. The Revenue Management screen owns
// the settings; this panel only shows today's levels and selling rates.
async function loadDashboardDemandPricing() {
  const host = document.getElementById('dashboard-demand-body');
  if (!host) return;
  const today = new Date().toLocaleDateString('en-CA');
  try {
    const data = await api(`/revenue/analytics?from=${today}&to=${today}`, { timeoutMs: 10000 });
    const settings = data.settings || {};
    const enabled = Number(settings.is_enabled) === 1;
    const days = data.trend || [];
    const day = days[0] || {};
    const level = String(day.demand_level || 'normal');
    const levelTone = level === 'high' ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
      : (level === 'low' ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
        : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300');
    const categories = data.categories || [];
    const rows = categories.map(c => {
      const high = Number(c.high_days) > 0;
      const low = Number(c.low_days) > 0 && !high;
      const tone = high ? 'text-rose-300' : (low ? 'text-amber-300' : 'text-emerald-300');
      return `<tr class="border-t border-slate-800">
        <td class="p-2 text-slate-100">${escapeHtml(c.room_type_name)}</td>
        <td class="p-2 text-slate-300">${escapeHtml(c.ac_label || c.ac_type)}</td>
        <td class="p-2 font-bold ${tone}">${high ? 'High demand' : (low ? 'Low demand' : 'Normal')}</td>
        <td class="p-2 text-slate-400">${Number(c.occupancy_percent || 0)}%</td>
        <td class="p-2 text-slate-400">₹${Number(c.base_rate || 0).toLocaleString()}</td>
        <td class="p-2 font-bold text-slate-100">₹${Number(c.average_selling_rate || 0).toLocaleString()}</td>
      </tr>`;
    }).join('');
    host.innerHTML = `
      <div class="flex flex-wrap items-center gap-3 mb-3 text-xs">
        <span class="px-2.5 py-1 rounded-lg border font-bold ${enabled ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' : 'border-amber-500/40 bg-amber-500/10 text-amber-300'}">
          ${enabled ? 'Dynamic pricing ON' : 'Dynamic pricing OFF'}
        </span>
        <span class="px-2.5 py-1 rounded-lg border font-bold ${levelTone}">Today: ${escapeHtml(level)} demand · ${Number(day.occupancy_percent || 0)}% occupancy</span>
        <span class="text-slate-400">Average selling rate today: <b class="text-slate-100">₹${Number(day.average_selling_rate || 0).toLocaleString()}</b></span>
        ${Number(data.kpi && data.kpi.pending_recommendations) ? `<span class="text-amber-300">${Number(data.kpi.pending_recommendations)} low-demand offer(s) pending</span>` : ''}
      </div>
      ${enabled ? '' : '<div class="text-[11px] text-amber-300 mb-2">Demand pricing is off. Turn it on in Revenue Management → Dynamic Pricing Settings.</div>'}
      <div class="overflow-x-auto rounded-xl border border-slate-700">
        <table class="w-full text-left text-xs">
          <thead class="bg-slate-800/60 text-slate-400"><tr>
            <th class="p-2">Category</th><th class="p-2">Type</th><th class="p-2">Demand</th><th class="p-2">Occupancy</th><th class="p-2">Base rate</th><th class="p-2">Selling rate</th>
          </tr></thead>
          <tbody>${rows || '<tr><td class="p-2 text-slate-400" colspan="6">No room categories found.</td></tr>'}</tbody>
        </table>
      </div>`;
  } catch (err) {
    host.innerHTML = `<div class="text-rose-300">Could not load demand pricing: ${escapeHtml(err.message || 'try again')}</div>`;
  }
}

// Weather for the front desk. It is a small reading of the hotel's own city and
// never blocks the dashboard when the internet is down.
const WEATHER_ICONS = {
  clear: '☀', partly: '⛅', cloudy: '☁', fog: '🌫',
  drizzle: '🌦', rain: '🌧', snow: '❄', storm: '⛈'
};

function weatherIcon(code) {
  const n = Number(code);
  if (n === 0 || n === 1) return WEATHER_ICONS.clear;
  if (n === 2) return WEATHER_ICONS.partly;
  if (n === 3) return WEATHER_ICONS.cloudy;
  if (n === 45 || n === 48) return WEATHER_ICONS.fog;
  if ((n >= 51 && n <= 57) || (n >= 80 && n <= 82)) return WEATHER_ICONS.drizzle;
  if (n >= 61 && n <= 67) return WEATHER_ICONS.rain;
  if (n >= 71 && n <= 86) return WEATHER_ICONS.snow;
  if (n >= 95) return WEATHER_ICONS.storm;
  return WEATHER_ICONS.clear;
}

let lastWeather = null;

function weatherNumber(value, suffix = '') {
  return value === null || value === undefined || value === '' || !Number.isFinite(Number(value))
    ? '—'
    : `${Math.round(Number(value) * 10) / 10}${suffix}`;
}

function weatherEsc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function weatherCompass(degrees) {
  if (!Number.isFinite(Number(degrees))) return '—';
  const points = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return points[Math.round(((Number(degrees) % 360) / 45)) % 8];
}

function weatherDay(date) {
  if (!date) return '';
  const value = new Date(`${date}T00:00:00`);
  return Number.isNaN(value.getTime()) ? date : value.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
}

function weatherRiskClass(level) {
  if (level === 'high') return 'border-rose-500/40 bg-rose-500/10 text-rose-300';
  if (level === 'watch') return 'border-amber-500/40 bg-amber-500/10 text-amber-300';
  return 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300';
}

async function loadWeatherWidget() {
  const widget = document.getElementById('weather-widget');
  const text = document.getElementById('weather-text');
  const icon = document.getElementById('weather-icon');
  const locate = document.getElementById('weather-locate');
  const details = document.getElementById('weather-details');
  if (!widget || !text || !icon) return;
  widget.classList.remove('hidden');
  widget.classList.add('flex');
  if (details) details.onclick = () => openWeatherDetails();
  if (locate) {
    locate.classList.toggle('hidden', !(currentUser && currentUser.role === 'admin'));
    locate.onclick = async () => {
      try {
        await api('/weather/location/from-address', { method: 'POST', body: '{}' });
        await loadWeatherWidget();
        if (lastWeather) renderWeatherDetails(lastWeather);
        alert('Weather location updated from the hotel address.');
      } catch (err) {
        alert(err.message);
      }
    };
  }
  try {
    const data = await api('/weather');
    if (!data.success || !data.current) {
      icon.textContent = '☁';
      text.textContent = 'Weather not available';
      return;
    }
    lastWeather = data;
    icon.textContent = weatherIcon(data.current.weather_code);
    const temperature = Math.round(Number(data.current.temperature));
    const pressure = data.current.pressure_msl === null || data.current.pressure_msl === undefined
      ? '' : ` · ${Math.round(Number(data.current.pressure_msl))} hPa`;
    text.textContent = `${data.place || 'Hotel'} · ${temperature}°C · ${data.current.description}${pressure}`;
  } catch (err) {
    // Keep the card visible with a clear message instead of an endless spinner.
    icon.textContent = '☁';
    text.textContent = `Weather not available: ${err.message || 'could not reach the weather service'}`;
  }
}

async function openWeatherDetails(force = false) {
  openModal('modal-weather');
  const content = document.getElementById('weather-detail-content');
  if (content && !lastWeather) content.innerHTML = '<div class="text-xs text-slate-500">Loading weather...</div>';
  if (lastWeather && !force) renderWeatherDetails(lastWeather);
  try {
    const data = await api(`/weather${force ? '?refresh=1' : ''}`);
    if (!data.success) throw new Error(data.error || 'Weather is not available.');
    lastWeather = data;
    renderWeatherDetails(data);
  } catch (err) {
    if (content) content.innerHTML = `<div class="text-xs text-rose-300">${weatherEsc(err.message)}</div>`;
  }
}

function renderWeatherDetails(data) {
  const content = document.getElementById('weather-detail-content');
  const place = document.getElementById('weather-detail-place');
  if (!content) return;
  const current = data.current || {};
  const today = data.today || {};
  const cyclone = data.cyclone || { level: 'low', label: 'Low', reasons: [], note: '' };
  const marine = data.marine;
  const admin = currentUser && currentUser.role === 'admin';
  if (place) {
    place.textContent = `${data.place || 'Hotel'} · ${Number(data.latitude).toFixed(4)}, ${Number(data.longitude).toFixed(4)} · Open-Meteo`;
  }

  const tiles = [
    ['Temperature', weatherNumber(current.temperature, '°C')],
    ['Feels like', weatherNumber(current.feels_like, '°C')],
    ['Humidity', weatherNumber(current.humidity, '%')],
    ['Dew point', weatherNumber(current.dew_point, '°C')],
    ['Pressure at sea level', weatherNumber(current.pressure_msl, ' hPa')],
    ['Local air pressure', weatherNumber(current.surface_pressure, ' hPa')],
    ['Wind', `${weatherNumber(current.wind_speed, ' km/h')} ${weatherCompass(current.wind_direction)}`],
    ['Wind gusts', weatherNumber(current.wind_gusts, ' km/h')],
    ['Cloud cover', weatherNumber(current.cloud_cover, '%')],
    ['Visibility', current.visibility === null || current.visibility === undefined ? '—' : `${Math.round(Number(current.visibility) / 100) / 10} km`],
    ['Rain now', weatherNumber(current.precipitation, ' mm')],
    ['Rain chance today', weatherNumber(today.rain_chance, '%')]
  ].map(([label, value]) => `
    <div class="p-3 bg-slate-800/60 border border-slate-700 rounded-xl">
      <div class="text-[10px] uppercase tracking-wide text-slate-400">${label}</div>
      <div class="text-sm font-bold text-white mt-1">${value}</div>
    </div>`).join('');

  const reasons = (cyclone.reasons || []).map(reason => `<li>${weatherEsc(reason)}</li>`).join('');
  const days = (data.daily || []).map(item => `
    <div class="p-3 bg-slate-800/50 border border-slate-700 rounded-xl">
      <div class="text-[11px] font-bold text-white">${weatherDay(item.date)}</div>
      <div class="text-xl mt-1">${weatherIcon(item.weather_code)}</div>
      <div class="text-[11px] text-slate-300">${weatherEsc(item.description)}</div>
      <div class="text-xs font-mono text-white mt-1">${weatherNumber(item.max, '°')} / ${weatherNumber(item.min, '°')}</div>
      <div class="text-[10px] text-sky-300 mt-1">Rain ${weatherNumber(item.rain_chance, '%')}</div>
      <div class="text-[10px] text-slate-400">Wind ${weatherNumber(item.gust_max, ' km/h')}</div>
    </div>`).join('');

  content.innerHTML = `
    <div class="flex flex-wrap items-center gap-3 mb-4">
      <div class="text-4xl">${weatherIcon(current.weather_code)}</div>
      <div>
        <div class="text-3xl font-black text-white">${weatherNumber(current.temperature, '°C')}</div>
        <div class="text-xs text-slate-300">${weatherEsc(current.description)} · feels ${weatherNumber(current.feels_like, '°C')}</div>
      </div>
      <div class="ml-auto flex flex-wrap gap-2">
        <button type="button" onclick="openWeatherDetails(true)" class="btn-secondary text-xs">Refresh</button>
        ${admin ? '<button type="button" onclick="locateWeatherFromAddress()" class="btn-secondary text-xs">Use hotel address</button>' : ''}
        ${admin ? '<button type="button" onclick="setWeatherCoordinates()" class="btn-secondary text-xs">Set exact point</button>' : ''}
      </div>
    </div>
    <p class="text-[11px] text-slate-400 mb-4">${weatherEsc(data.address || '')}${data.location_source === 'address' ? ' · located from the saved address' : data.location_source === 'city' ? ' · located from the saved city (Open-Meteo does not map street numbers)' : ''}</p>

    <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2 mb-4">${tiles}</div>

    <div class="p-4 rounded-xl border ${weatherRiskClass(cyclone.level)} mb-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="text-sm font-black uppercase tracking-wide">Cyclone potential: ${weatherEsc(cyclone.label)}</div>
        <div class="text-[10px] font-mono">score ${weatherEsc(cyclone.score)}</div>
      </div>
      <ul class="list-disc pl-5 text-[11px] mt-2 space-y-1">${reasons}</ul>
      <p class="text-[10px] opacity-80 mt-2">${weatherEsc(cyclone.note)}</p>
    </div>

    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-4">
      <div class="p-3 bg-slate-800/60 border border-slate-700 rounded-xl text-[11px] text-slate-300">
        <div class="font-bold text-white mb-1">Sun &amp; UV</div>
        Sunrise ${weatherEsc((today.sunrise || '').slice(11, 16) || '—')} · Sunset ${weatherEsc((today.sunset || '').slice(11, 16) || '—')} · UV ${weatherNumber(today.uv_index)}
      </div>
      <div class="p-3 bg-slate-800/60 border border-slate-700 rounded-xl text-[11px] text-slate-300">
        <div class="font-bold text-white mb-1">${marine ? 'Sea level and waves' : 'Sea level and waves'}</div>
        ${marine
          ? `Sea level ${weatherNumber(marine.sea_level_height, ' m')} · Wave ${weatherNumber(marine.wave_height, ' m')} from ${weatherCompass(marine.wave_direction)} · Period ${weatherNumber(marine.wave_period, ' s')}`
          : 'No marine point near this hotel. Open-Meteo marine data is for coastal water, so an inland hotel shows no sea reading.'}
      </div>
    </div>

    <div class="text-xs font-bold text-white mb-2">7-day forecast</div>
    <div class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">${days}</div>
    <p class="text-[10px] text-slate-500 mt-4">Updated ${weatherEsc((data.fetched_at || '').slice(0, 16).replace('T', ' '))}${data.stale ? ' (last saved reading)' : ''}. Data from Open-Meteo.</p>
  `;
}

async function locateWeatherFromAddress() {
  try {
    const res = await api('/weather/location/from-address', { method: 'POST', body: '{}' });
    await openWeatherDetails(true);
    alert(res.message);
    loadWeatherWidget();
  } catch (err) {
    alert(err.message);
  }
}

async function setWeatherCoordinates() {
  const latitude = prompt('Exact hotel latitude (for example 12.9716)');
  if (latitude === null) return;
  const longitude = prompt('Exact hotel longitude (for example 77.5946)');
  if (longitude === null) return;
  const place = prompt('Place name for this point (optional)') || '';
  try {
    await api('/weather/location', {
      method: 'PATCH',
      body: JSON.stringify({ latitude: Number(latitude), longitude: Number(longitude), place })
    });
    await openWeatherDetails(true);
    loadWeatherWidget();
  } catch (err) {
    alert(err.message);
  }
}

function renderRoomRack(rooms) {
  const container = document.getElementById('dashboard-room-rack');
  container.innerHTML = '';

  if (!rooms.length) {
    container.innerHTML = `<div class="col-span-5 text-center py-6 text-slate-500 text-xs">No rooms configured yet. Add your rooms in Rooms & HK.</div>`;
    return;
  }

  rooms.forEach(r => {
    let colorClass = 'bg-slate-800/80 border-slate-700 text-slate-300';
    let statusText = 'Available';

    if (r.operational_status === 'occupied') {
      colorClass = 'bg-indigo-950/50 border-indigo-500/50 text-indigo-300';
      statusText = 'Occupied';
    } else if (r.operational_status === 'out_of_order') {
      colorClass = 'bg-rose-950/50 border-rose-500/50 text-rose-300';
      statusText = 'Out of Order';
    } else if (r.housekeeping_status === 'dirty') {
      colorClass = 'bg-amber-950/50 border-amber-500/50 text-amber-300';
      statusText = 'Vacant Dirty';
    } else if (r.housekeeping_status === 'clean' || r.housekeeping_status === 'inspected') {
      colorClass = 'bg-emerald-950/50 border-emerald-500/50 text-emerald-300';
      statusText = 'Ready Clean';
    }

    const card = document.createElement('div');
    card.className = `p-3 rounded-xl border ${colorClass} flex flex-col justify-between transition hover:scale-[1.02] cursor-pointer shadow-sm`;
    card.innerHTML = `
      <div class="flex items-center justify-between">
        <span class="text-base font-black text-white">#${escapeHtml(r.room_number)}</span>
        <span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-900/60 uppercase">${escapeHtml(r.room_type_code)}</span>
      </div>
      <div class="mt-2 text-[11px] truncate font-medium">
        ${r.current_guest_name ? escapeHtml(r.current_guest_name) : statusText}
      </div>
      <div class="mt-1 flex items-center justify-between text-[10px] text-slate-400">
        <span>${r.floor || 'Floor 1'}</span>
        <span class="font-mono">₹${r.base_rate}</span>
      </div>
    `;

    card.onclick = () => {
      if (r.active_stay_id) {
        switchTab('frontdesk');
      } else {
        openWalkInModalWithRoom(r.id);
      }
    };

    container.appendChild(card);
  });
}

// Booking edits are for Admin and General Manager only, and only when the
// hotel turns the edit option on in Settings.
function canEditBookings() {
  return Boolean(currentUser && ['admin', 'general_manager'].includes(currentUser.role)
    && Number(currentUser.booking_edit_enabled) === 1);
}

// Generate Bill without checkout can be switched off in Settings.
function canGenerateBill() {
  if (currentProperty && currentProperty.generate_bill_enabled !== undefined) {
    return Number(currentProperty.generate_bill_enabled) !== 0;
  }
  if (currentUser && currentUser.generate_bill_enabled !== undefined) {
    return Number(currentUser.generate_bill_enabled) !== 0;
  }
  return true;
}

// =========================================================
// 2. FRONT DESK & STAYS\n// =========================================================
async function loadFrontDeskData() {
  try {
    const [inHouseRes, arrivalsRes] = await Promise.all([api('/stays/in-house'), api('/stays/arrivals')]);
    document.getElementById('inhouse-count').textContent = inHouseRes.in_house_count;
    renderInHouseTable(inHouseRes.stays);
    renderArrivalsTable(arrivalsRes.individual_arrivals, arrivalsRes.group_arrivals);
  } catch (err) {
    console.error('Error loading front desk:', err);
  }
}

function renderInHouseTable(stays) {
  const tbody = document.getElementById('tbody-inhouse');
  tbody.innerHTML = '';

  if (!stays.length) {
    tbody.innerHTML = `<tr><td colspan="8" class="text-center py-6 text-slate-500">No active in-house stays right now.</td></tr>`;
    return;
  }

  stays.forEach(s => {
    const tr = document.createElement('tr');
    tr.className = 'hover:bg-slate-800/40 transition';
    tr.innerHTML = `
      <td class="px-4 py-3 font-black text-white">Room ${escapeHtml(s.room_number)}</td>
      <td class="px-4 py-3 font-mono text-[11px] text-indigo-400">${escapeHtml(s.stay_number)}</td>
      <td class="px-4 py-3 font-medium text-white">${escapeHtml(s.guest_name)}</td>
      <td class="px-4 py-3 text-slate-400 font-mono">${escapeHtml(s.guest_phone || '—')}</td>
      <td class="px-4 py-3 text-slate-400">${s.check_in_time.slice(0, 16)}</td>
      <td class="px-4 py-3 text-slate-400">${s.expected_check_out}</td>
      <td class="px-4 py-3 text-right font-mono font-bold ${s.balance > 0 ? 'text-amber-400' : 'text-emerald-400'}">
        ₹${(s.balance || 0).toLocaleString()}
      </td>        <td class="px-4 py-3 text-center space-x-1 whitespace-nowrap">
        ${canEditBookings() && !s.reservation_id && !s.group_room_reservation_id
          ? `<button onclick="openEditBooking('stay', '${s.id}')" class="px-2 py-1 bg-indigo-600/20 hover:bg-indigo-600 text-indigo-300 hover:text-white rounded text-[11px] font-semibold border border-indigo-500/30">Edit</button>`
          : ''}
        <button onclick="viewFolio('${s.folio_id}')" class="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-indigo-300 rounded text-[11px] font-semibold border border-slate-700">Folio</button>
        ${canGenerateBill() ? `<button onclick="generateBillWithoutCheckout('stay','${s.id}')" class="px-2 py-1 bg-emerald-600/20 hover:bg-emerald-600 text-emerald-300 hover:text-white rounded text-[11px] font-semibold border border-emerald-500/30">Generate Bill</button>` : ''}
        <button onclick="extendStay('${s.id}')" class="px-2 py-1 bg-amber-600/20 hover:bg-amber-600 text-amber-300 hover:text-white rounded text-[11px] font-semibold border border-amber-500/30">Extend</button>
        <button onclick="openCheckoutPreview('${s.id}')" class="px-2 py-1 bg-rose-600/20 hover:bg-rose-600 text-rose-300 hover:text-white rounded text-[11px] font-semibold border border-rose-500/30">Checkout Bill</button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

function renderArrivalsTable(indArrivals = [], grpArrivals = []) {
  const tbody = document.getElementById('tbody-arrivals');
  tbody.innerHTML = '';

  const allArrivals = [
    ...indArrivals.map(a => ({ ...a, is_group: false })),
    ...grpArrivals.map(a => ({ ...a, is_group: true }))
  ];

  if (!allArrivals.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="text-center py-6 text-slate-500">No arrivals scheduled for today.</td></tr>`;
    return;
  }

  allArrivals.forEach(a => {
    const tr = document.createElement('tr');
    tr.className = 'hover:bg-slate-800/40 transition';
    tr.innerHTML = `
      <td class="px-4 py-3 font-mono text-[11px] text-indigo-400">
        ${escapeHtml(a.is_group ? a.group_booking_number : a.booking_reference)}
        ${a.is_group ? '<span class="ml-1 text-[9px] px-1 bg-indigo-500/20 text-indigo-300 rounded">Group</span>' : ''}
      </td>
      <td class="px-4 py-3 font-medium text-white">${escapeHtml(a.guest_name)}</td>
      <td class="px-4 py-3 text-slate-400">${escapeHtml(a.room_type_name)}</td>
      <td class="px-4 py-3 font-bold text-white">${(a.room_numbers || a.room_number) ? `#${escapeHtml(a.room_numbers || a.room_number)}` : '<span class="text-amber-400">Unassigned</span>'}</td>
      <td class="px-4 py-3 font-mono text-emerald-400">₹${a.is_group ? 'Master' : (a.deposit_paid || 0)}</td>
      <td class="px-4 py-3 text-center">
        ${a.is_group 
          ? `<button onclick="switchTab('groups')" class="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-500 text-white rounded text-[11px] font-semibold">Group Actions</button>`
          : `<button onclick="handleCheckInReservation('${a.id}')" class="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded text-[11px] font-semibold">Check-In</button>`
        }
      </td>
    `;
    tbody.appendChild(tr);
  });
}

async function handleCheckInReservation(resId) {
  try {
    const res = await api('/stays/check-in-reservation', {
      method: 'POST',
      body: JSON.stringify({ reservation_id: resId })
    });
    alert(`Guest checked in successfully!${res.rooms && res.rooms.length ? ` Rooms ${res.rooms.map(item => item.roomNumber).join(', ')}.` : (res.room ? ` Room ${res.room.room_number}.` : '')}`);
    loadFrontDeskData();
    if (typeof loadAllocationPage === 'function') loadAllocationPage();
  } catch (err) {
    const rec = err.data && (err.data.recommendation || (err.data.recommendations || [])[0]);
    if (err.data && err.data.requires_room_selection && rec) {
      if (!confirm(`${err.message}\n\nRecommended: Room ${rec.room_number} — ${rec.recommendation || rec.room_type_name}.\nAssign this room and check in?`)) {
        if (typeof openAllocationAssignModal === 'function') openAllocationAssignModal(resId);
        return;
      }
      try {
        await api('/stays/check-in-reservation', {
          method: 'POST',
          body: JSON.stringify({ reservation_id: resId, assigned_room_id: rec.id })
        });
        alert(`Guest checked in to Room ${rec.room_number}.`);
        loadFrontDeskData();
        if (typeof loadAllocationPage === 'function') loadAllocationPage();
        return;
      } catch (inner) {
        alert(inner.message);
        return;
      }
    }
    alert(err.message);
  }
}



// =========================================================
// 3. GROUP BOOKINGS (STAGGERED CHECK-IN/OUT)
// =========================================================
let groupListCards = [];

function groupTodayIso() {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: nexuzyTimeZone(), year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date());
    const map = {};
    for (const part of parts) map[part.type] = part.value;
    if (map.year && map.month && map.day) return `${map.year}-${map.month}-${map.day}`;
  } catch (err) { /* fall through */ }
  return new Date().toISOString().slice(0, 10);
}

function groupSummaryCard(label, value, note, tone) {
  const card = document.createElement('div');
  card.className = 'rounded-2xl border border-slate-800 bg-slate-900 p-4';
  const title = document.createElement('div');
  title.className = 'text-[10px] uppercase font-bold tracking-wide text-slate-400';
  title.textContent = label;
  const number = document.createElement('div');
  number.className = `text-2xl font-black mt-1 ${tone || 'text-white'}`;
  number.textContent = String(value);
  const sub = document.createElement('div');
  sub.className = 'text-[11px] text-slate-400 mt-0.5';
  sub.textContent = note;
  card.appendChild(title);
  card.appendChild(number);
  card.appendChild(sub);
  return card;
}

function renderGroupTodaySummary(groupsData, today) {
  const host = document.getElementById('group-today-summary');
  if (!host) return;
  host.replaceChildren();
  let todayIn = 0;
  let todayOut = 0;
  let overdueIn = 0;
  let activeGroups = 0;
  for (const entry of groupsData) {
    const group = entry.group;
    if (!['cancelled', 'completed'].includes(group.status)) activeGroups += 1;
    for (const room of entry.rooms || []) {
      if (room.status === 'reserved') {
        if (room.planned_check_in === today) todayIn += 1;
        else if (room.planned_check_in < today) overdueIn += 1;
      }
      if (room.status === 'checked_in' && room.planned_check_out === today) todayOut += 1;
    }
  }
  host.appendChild(groupSummaryCard('Today check-in (arrivals)', todayIn, 'Reserved group rooms due to arrive today', 'text-emerald-300'));
  host.appendChild(groupSummaryCard('Today expected check-out', todayOut, 'Checked-in group rooms due to leave today', 'text-sky-300'));
  host.appendChild(groupSummaryCard('Overdue check-in', overdueIn, 'Reserved rooms with arrival date before today', 'text-amber-300'));
  host.appendChild(groupSummaryCard('Active group bookings', activeGroups, `Today: ${today}`, 'text-indigo-300'));
}

async function loadGroupsData() {
  try {
    const data = await api('/groups');
    const container = document.getElementById('groups-list-container');
    container.innerHTML = '';
    groupListCards = [];

    if (!data.groups.length) {
      container.innerHTML = `<div class="bg-slate-900 border border-slate-800 rounded-2xl p-8 text-center text-slate-500">No group reservations found. Click "Create Group Booking" above.</div>`;
      renderGroupTodaySummary([], groupTodayIso());
      updateGroupStatusTabs({ reserved: 0, check_in: 0, checked_out: 0 });
      updateGroupSearchCount(0, 0);
      return;
    }

    const today = groupTodayIso();
    const groupsData = [];
    for (const g of data.groups) {
      try {
        groupsData.push(await api(`/groups/${g.id}`));
      } catch (err) {
        console.error('Error loading group', g.id, err);
      }
    }

    // Today's arrivals and check-ins come first, upcoming bookings follow by
    // date, completed ones come after them, and cancelled bookings stay last.
    const arrivalRank = (entry) => {
      const group = entry.group || {};
      if (group.status === 'cancelled') return 3;
      if (group.status === 'completed') return 2;
      const start = String(group.planned_start_date || '').slice(0, 10);
      const end = String(group.planned_end_date || '').slice(0, 10);
      const roomArrivingToday = (entry.rooms || []).some(room =>
        room.status === 'reserved' && String(room.planned_check_in || '').slice(0, 10) <= today
        && String(room.planned_check_out || '').slice(0, 10) > today
      );
      const groupInHouseToday = start <= today && end >= today && !['cancelled', 'completed'].includes(group.status);
      return (roomArrivingToday || groupInHouseToday || start === today) ? 0 : 1;
    };
    groupsData.sort((a, b) => {
      const rankDiff = arrivalRank(a) - arrivalRank(b);
      if (rankDiff !== 0) return rankDiff;
      const aDate = String((a.group || {}).planned_start_date || '');
      const bDate = String((b.group || {}).planned_start_date || '');
      if (aDate !== bDate) return aDate.localeCompare(bDate);
      return String((a.group || {}).group_booking_number || '').localeCompare(String((b.group || {}).group_booking_number || ''));
    });

    const tabCounts = { reserved: 0, check_in: 0, checked_out: 0 };
    for (const fullGroup of groupsData) {
      const card = renderGroupCard(fullGroup.group, fullGroup.rooms, fullGroup.masterFolio, container, fullGroup.payments || [], fullGroup.refunds || [], fullGroup.settlement || null, fullGroup.advanceAllocation || null);
      const group = fullGroup.group;
      const searchParts = [
        group.group_name, group.group_booking_number, group.status, group.contact_name,
        group.contact_phone, group.contact_email, group.planned_start_date, group.planned_end_date,
        ...(fullGroup.rooms || []).flatMap(room => [room.room_number, room.guest_name, room.status, room.ac_type])
      ];
      card.dataset.groupSearch = searchParts.filter(Boolean).join(' ').toLowerCase();
      const tab = groupBookingTab(fullGroup);
      card.dataset.groupTab = tab;
      tabCounts[tab] += 1;
      groupListCards.push(card);
    }
    if (!window.groupStatusTab) {
      window.groupStatusTab = tabCounts.check_in > 0 ? 'check_in'
        : (tabCounts.reserved > 0 ? 'reserved' : 'checked_out');
    }
    renderGroupTodaySummary(groupsData, today);
    updateGroupStatusTabs(tabCounts);
    filterGroupsList();
  } catch (err) {
    console.error('Error loading groups:', err);
  }
}

function groupBookingTab(entry) {
  const group = entry.group || {};
  const rooms = (entry.rooms || []).filter(room => room.status !== 'cancelled');
  if (group.status === 'cancelled') return 'checked_out';
  if (rooms.some(room => room.status === 'checked_in')) return 'check_in';
  if (group.status === 'completed' || (rooms.length > 0 && rooms.every(room => room.status === 'checked_out'))) return 'checked_out';
  return 'reserved';
}

function currentGroupStatusTab() {
  const tab = window.groupStatusTab || 'reserved';
  return ['reserved', 'check_in', 'checked_out'].includes(tab) ? tab : 'reserved';
}

function groupStatusTabLabel(tab) {
  if (tab === 'check_in') return 'Check In';
  if (tab === 'checked_out') return 'Already Checked Out';
  return 'Reserved';
}

function setGroupStatusTab(tab) {
  if (!['reserved', 'check_in', 'checked_out'].includes(tab)) return;
  window.groupStatusTab = tab;
  updateGroupStatusTabs(window.groupStatusTabCounts || {});
  filterGroupsList();
}

function updateGroupStatusTabs(counts) {
  window.groupStatusTabCounts = counts || {};
  ['reserved', 'check_in', 'checked_out'].forEach(tab => {
    const btn = document.getElementById(`group-status-tab-${tab}`);
    if (!btn) return;
    const count = Number((counts || {})[tab] || 0);
    btn.textContent = `${groupStatusTabLabel(tab)} (${count})`;
    btn.className = `${tab === currentGroupStatusTab() ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'} px-3 py-1.5 rounded-lg text-xs font-bold transition`;
  });
}

function updateGroupSearchCount(shown, total) {
  const counter = document.getElementById('group-search-count');
  if (counter) counter.textContent = total ? `Showing ${shown} of ${total} group booking${total === 1 ? '' : 's'}` : '';
  const empty = document.getElementById('group-search-empty');
  if (empty) empty.classList.toggle('hidden', shown > 0 || total === 0);
}

function filterGroupsList() {
  const input = document.getElementById('group-search-input');
  const query = input ? input.value.trim().toLowerCase() : '';
  const tab = currentGroupStatusTab();
  const tabCards = groupListCards.filter(card => (card.dataset.groupTab || 'reserved') === tab);
  let shown = 0;
  for (const card of groupListCards) {
    const matchTab = (card.dataset.groupTab || 'reserved') === tab;
    const matchQuery = !query || (card.dataset.groupSearch || '').includes(query);
    const match = matchTab && matchQuery;
    card.classList.toggle('hidden', !match);
    if (match) shown += 1;
  }
  updateGroupStatusTabs(window.groupStatusTabCounts || {});
  updateGroupSearchCount(shown, tabCards.length);
  const empty = document.getElementById('group-search-empty');
  if (empty && groupListCards.length > 0) {
    if (tabCards.length === 0) {
      empty.textContent = `No group bookings in ${groupStatusTabLabel(tab)} tab.`;
      empty.classList.remove('hidden');
    } else if (shown === 0) {
      empty.textContent = 'No group booking matches your search.';
      empty.classList.remove('hidden');
    }
  }
}

async function saveGroupGst(groupId) {
  const val = id => { const el = document.getElementById(id); return el ? el.value.trim() : ''; };
  const btn = document.getElementById(`group-save-gst-${groupId}`);
  if (btn) { btn.disabled = true; btn.textContent = 'Saving...'; }
  try {
    const res = await api(`/groups/${groupId}/billing`, {
      method: 'PATCH',
      body: JSON.stringify({
        gstin: val(`group-gstin-${groupId}`),
        reason: 'Updated from group booking'
      })
    });
    alert(res.message || 'Group GST information saved.');
    if (typeof loadGroupsData === 'function') await loadGroupsData();
  } catch (err) {
    alert(err.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Save / Update Group GSTIN'; }
  }
}

function toggleGroupGstPanel(groupId) {
  const panel = document.getElementById(`group-gst-panel-${groupId}`);
  if (panel) panel.classList.toggle('hidden');
}

function toggleGroupActionsPanel(groupId) {
  const panel = document.getElementById(`group-actions-panel-${groupId}`);
  if (panel) panel.classList.toggle('hidden');
}

function toggleGroupBillingMore(groupId) {
  const panel = document.getElementById(`group-billing-more-${groupId}`);
  if (panel) panel.classList.toggle('hidden');
}

function toggleGroupRoomMore(id) {
  const menu = document.getElementById(id);
  if (menu) menu.classList.toggle('hidden');
}

async function editGroupRoomGst(groupId, roomReservationId) {
  try {
    const current = await api(`/groups/${groupId}/rooms/${roomReservationId}/billing`);
    const b = current.billing || {};
    const gstin = prompt('Guest GSTIN (leave blank to skip / remove):', b.gstin || '');
    if (gstin === null) return;
    const res = await api(`/groups/${groupId}/rooms/${roomReservationId}/billing`, {
      method: 'PATCH',
      body: JSON.stringify({ gstin: gstin.trim(), reason: 'Updated from group room row' })
    });
    alert(res.message || 'Individual guest GST information saved.');
    if (typeof loadGroupsData === 'function') await loadGroupsData();
  } catch (err) {
    alert(err.message);
  }
}

function renderGroupCard(group, rooms, masterFolio, container, groupPayments = [], groupRefunds = [], settlement = null, advanceAllocation = null) {
  const money2 = value => Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const advanceShare = rooms.length ? Math.round((Number(group.deposit_amount || 0) / rooms.length) * 100) / 100 : 0;
  const st = (settlement && settlement.totals) || {};
  const settlementRooms = new Map(((settlement && settlement.rooms) || []).map(row => [row.room_slot_id, row]));
  const allocationRooms = new Map(((advanceAllocation && advanceAllocation.rooms) || []).map(row => [row.room_slot_id, row]));
  const activeRoomRows = rooms.filter(room => room.status !== 'cancelled');
  const checkedInRoomCount = rooms.filter(room => room.status === 'checked_in').length;
  const checkedOutRoomCount = rooms.filter(room => room.status === 'checked_out').length;
  const cancelledRoomCount = rooms.filter(room => room.status === 'cancelled').length;
  const reservedRoomCount = rooms.filter(room => room.status === 'reserved').length;

  const canEditGroup = canEditBookings() && group.status !== 'cancelled'
    && rooms.some(room => room.status === 'reserved');
  const paymentsTotal = groupPayments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  const refundsTotal = groupRefunds.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
  const acRooms = rooms.filter(room => String(room.ac_type || 'ac') !== 'non_ac').length;
  const nonAcRooms = rooms.length - acRooms;
  // A whole group can be cancelled only while every room is still reserved.
  // Once a room is in house, those rooms must be checked out or cancelled one
  // by one, so an occupied room is never released by mistake.
  const liveRooms = rooms.filter(room => room.status !== 'cancelled');
  // Every active room is checked out and the balance is settled: the next PDF
  // is the final checkout invoice, not a preview.
  const checkoutReady = group.status === 'completed' || (group.status !== 'cancelled'
    && liveRooms.length > 0
    && liveRooms.every(room => room.status === 'checked_out')
    && Number(st.outstanding || 0) <= 0.004 && Number(st.refund_due || 0) <= 0.004);
  const inHouseRooms = liveRooms.filter(room => ['checked_in', 'checked_out'].includes(room.status));
  const reservedRooms = liveRooms.filter(room => room.status === 'reserved');
  const canCancelGroup = !['cancelled', 'completed'].includes(group.status)
    && inHouseRooms.length === 0
    && reservedRooms.length > 0;
  const cancelBlockedNote = !canCancelGroup
    && !['cancelled', 'completed'].includes(group.status)
    && inHouseRooms.length > 0
    ? `Cancel each checked-in room separately`
    : '';
  let statusBadge = 'bg-slate-800 text-slate-300 border-slate-700';
  if (group.status === 'partially_checked_in') statusBadge = 'bg-amber-500/20 text-amber-300 border-amber-500/30';
  else if (group.status === 'fully_checked_in') statusBadge = 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30';
  else if (group.status === 'partially_checked_out') statusBadge = 'bg-sky-500/20 text-sky-300 border-sky-500/30';
  else if (group.status === 'completed') statusBadge = 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30';
  else if (group.status === 'cancelled') statusBadge = 'bg-rose-500/20 text-rose-300 border-rose-500/30';

  const card = document.createElement('div');
  card.className = 'group-card bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-6 shadow-xl overflow-hidden max-w-full';
  card.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-800">
      <div class="min-w-0 max-w-full">
        <div class="flex flex-wrap items-center gap-2">
          <h3 class="text-lg font-black text-white break-words min-w-0">${escapeHtml(group.group_name)}</h3>
          <span class="px-2 py-0.5 text-xs font-mono rounded bg-slate-800 text-indigo-400 border border-slate-700 whitespace-nowrap shrink-0">${escapeHtml(group.group_booking_number)}</span>
          <span class="px-2 py-0.5 text-xs font-bold rounded uppercase tracking-wider border whitespace-nowrap shrink-0 ${statusBadge}">${group.status.replace(/_/g, ' ')}</span>
        </div>
        <p class="text-xs text-slate-400 mt-1">
          Organizer: <span class="text-white">${escapeHtml(group.contact_name || group.group_name)}</span>${group.contact_phone ? ` (${escapeHtml(group.contact_phone)})` : ''} | 
          Planning Dates: <span class="text-white">${group.planned_start_date}</span> to <span class="text-white">${group.planned_end_date}</span>
        </p>
        <div class="flex flex-wrap items-center gap-2 mt-2 text-[10px] font-bold uppercase tracking-wide">
          <span class="px-2 py-0.5 rounded border border-slate-700 bg-slate-800 text-slate-300">${rooms.length} room${rooms.length === 1 ? '' : 's'}</span>
          <span class="px-2 py-0.5 rounded border border-emerald-500/30 bg-emerald-500/10 text-emerald-300">AC ${acRooms}</span>
          <span class="px-2 py-0.5 rounded border border-sky-500/30 bg-sky-500/10 text-sky-300">Non-AC ${nonAcRooms}</span>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-3 sm:justify-end max-w-full">
        <div class="text-left sm:text-right">
          <div class="text-[11px] text-slate-400 uppercase font-semibold">Master Deposit / Balance</div>
          <div class="text-sm font-mono font-bold ${masterFolio && masterFolio.balance > 0 ? 'text-amber-400' : 'text-emerald-400'}">
            Deposit: ₹${(group.deposit_amount || 0).toLocaleString()} | Balance: ₹${masterFolio ? (masterFolio.balance || 0).toLocaleString() : 0}
          </div>
          <div class="text-[10px] text-slate-400 font-mono">
            Paid: ₹${paymentsTotal.toLocaleString()}${refundsTotal > 0 ? ` | Refunded: ₹${refundsTotal.toLocaleString()}` : ''}
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-2 justify-end">
          ${!['cancelled', 'completed'].includes(group.status) && canGenerateBill()
            ? `<button onclick="generateBillWithoutCheckout('group','${group.id}')" class="px-3 py-1.5 bg-emerald-600/20 hover:bg-emerald-600 text-emerald-300 hover:text-white border border-emerald-500/30 rounded-lg text-xs font-bold transition">Generate Bill</button>`
            : ''}
          ${!['cancelled', 'completed'].includes(group.status)
            ? `<button onclick="completeGroupCheckout('${group.id}')" class="px-3 py-1.5 bg-indigo-600/20 hover:bg-indigo-600 text-indigo-200 border border-indigo-500/30 rounded-lg text-xs font-bold transition">Group Checkout</button>`
            : ''}
          ${group.status !== 'cancelled'
            ? `<button onclick="downloadAuthorizedFile('/groups/${group.id}/checkout-pdf', 'group-checkout-${escapeHtml(group.group_booking_number || group.id)}.pdf')" class="btn-secondary text-xs">${checkoutReady ? 'Checkout PDF' : 'Preview PDF'}</button>
               <button onclick="whatsappGroupCheckoutBill('${group.id}', '${escapeHtml(group.group_booking_number || group.id)}')" class="btn-secondary text-xs">WhatsApp Bill</button>`
            : ''}
          ${canEditGroup
            ? `<button onclick="openEditGroupModal('${group.id}')" class="btn-secondary text-xs">Edit / Rooms</button>`
            : ''}
          <button type="button" onclick="toggleGroupActionsPanel('${group.id}')" class="btn-secondary text-xs">More &#9662;</button>
        </div>
      </div>
    </div>

    <div id="group-actions-panel-${group.id}" class="hidden mt-3 p-3 bg-slate-800/40 border border-slate-700 rounded-xl">
      <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-2">More group actions</div>
      <div class="flex flex-wrap items-center gap-2">
        <button onclick="viewFolio('${group.master_folio_id}')" class="btn-secondary text-xs">Master Folio</button>
        ${!['cancelled', 'completed'].includes(group.status)
          ? `<button onclick="openGroupCollectPayment('${group.id}')" class="btn-primary text-xs">Collect Payment</button>`
          : ''}
        ${group.status !== 'cancelled'
          ? `<button onclick="offerGroupAdvanceInvoice('${group.id}')" class="btn-secondary text-xs">Advance Bill</button>`
          : ''}
        <button onclick="showGroupPaymentHistory('${group.id}')" class="btn-secondary text-xs">Payment History</button>
        <button onclick="showGroupInvoices('${group.id}')" class="btn-secondary text-xs">Group Invoices</button>
        <button onclick="toggleGroupGstPanel('${group.id}')" class="btn-secondary text-xs">Group GST / Reprint</button>
        ${canEditGroup && advanceAllocation
          ? `<button onclick="openGroupAdvanceAllocation('${group.id}')" class="btn-secondary text-xs">Allocate Advance</button>`
          : ''}
        ${canEditGroup && advanceAllocation
          ? `<button onclick="redistributeGroupAdvance('${group.id}')" class="btn-secondary text-xs">Redistribute Advance Equally</button>`
          : ''}
        ${!['cancelled', 'completed'].includes(group.status) && canEditGroup
          ? `<button onclick="openGroupRefund('${group.id}')" class="btn-secondary text-xs">Group Refund</button>`
          : ''}
        ${canCancelGroup
          ? `<button onclick="openGroupCancelDialog('${group.id}', ${Number(group.deposit_amount) || 0}, '${escapeHtml(group.group_booking_number || '')}')" class="px-3 py-1.5 bg-rose-600/20 hover:bg-rose-600 text-rose-300 hover:text-white border border-rose-500/30 rounded-lg text-xs font-bold transition">Cancel Group</button>`
          : ''}
        ${cancelBlockedNote
          ? `<span class="px-2 py-1 rounded bg-slate-800 text-slate-400 border border-slate-700 text-[10px] font-bold" title="A room of this group is already checked in. Cancel those rooms one by one.">${cancelBlockedNote}</span>`
          : ''}
      </div>
    </div>

    <div class="mt-4 grid grid-cols-1 min-[420px]:grid-cols-2 lg:grid-cols-4 gap-2 text-xs">
      <div class="p-2.5 bg-slate-800/50 border border-slate-700 rounded-xl"><div class="text-[10px] text-slate-400 uppercase">Active / Total rooms</div><div class="font-mono font-bold text-white text-base">${activeRoomRows.length} / ${rooms.length}</div><div class="text-[10px] text-slate-500">${reservedRoomCount} reserved · ${checkedInRoomCount} in · ${checkedOutRoomCount} out · ${cancelledRoomCount} cancelled</div></div>
      <div class="p-2.5 bg-slate-800/50 border border-slate-700 rounded-xl"><div class="text-[10px] text-slate-400 uppercase">Total charges</div><div class="font-mono font-bold text-white text-base">₹${money2(st.total_charges)}</div></div>
      <div class="p-2.5 bg-slate-800/50 border border-slate-700 rounded-xl"><div class="text-[10px] text-slate-400 uppercase">Payments received</div><div class="font-mono font-bold text-emerald-300 text-base">₹${money2(st.total_payments)}</div><div class="text-[10px] text-slate-500">Advance ₹${money2(st.total_advance)}</div></div>
      <div class="p-2.5 bg-slate-800/50 border border-slate-700 rounded-xl"><div class="text-[10px] text-slate-400 uppercase">Balance due</div><div class="font-mono font-bold ${Number(st.outstanding || 0) > 0.004 ? 'text-amber-300' : 'text-emerald-300'} text-base">₹${money2(st.outstanding)}</div></div>
    </div>
    <div class="mt-2">
      <button type="button" onclick="toggleGroupBillingMore('${group.id}')" class="text-[11px] text-slate-400 hover:text-white">More billing details &#9662;</button>
      <div id="group-billing-more-${group.id}" class="hidden mt-2 grid grid-cols-2 gap-2 text-xs">
        <div class="p-2.5 bg-slate-800/50 border border-slate-700 rounded-xl"><div class="text-[10px] text-slate-400 uppercase">Transferred balances</div><div class="font-mono font-bold text-sky-300 text-base">₹${money2(st.transferred_balance)}</div></div>
        <div class="p-2.5 bg-slate-800/50 border border-slate-700 rounded-xl"><div class="text-[10px] text-slate-400 uppercase">Unallocated advance</div><div class="font-mono font-bold text-indigo-300 text-base">₹${money2(advanceAllocation ? advanceAllocation.unallocated_advance : 0)}</div><div class="text-[10px] text-slate-500">Total advance ₹${money2(advanceAllocation ? advanceAllocation.total_advance : group.deposit_amount)}</div></div>
      </div>
    </div>

    <div id="group-gst-panel-${group.id}" class="hidden mt-4 p-3 bg-slate-800/40 border border-slate-700 rounded-xl">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="text-[10px] font-bold uppercase tracking-wider text-indigo-300">Group Billing GST Information (Consolidated Invoice / Settlement)</div>
        <div class="flex flex-wrap gap-2">
          ${checkoutReady
            ? `<button onclick="downloadAuthorizedFile('/groups/${group.id}/checkout-pdf', 'group-checkout-${escapeHtml(group.group_booking_number || group.id)}.pdf')" class="btn-secondary text-[11px] py-1">Reprint Group Checkout Invoice PDF</button>
               <button onclick="whatsappGroupCheckoutBill('${group.id}', '${escapeHtml(group.group_booking_number || group.id)}')" class="btn-secondary text-[11px] py-1">WhatsApp Bill</button>`
            : `<button onclick="downloadAuthorizedFile('/groups/${group.id}/bill/pdf', 'group-bill-${escapeHtml(group.group_booking_number || group.id)}.pdf')" class="btn-secondary text-[11px] py-1">Reprint Consolidated Bill PDF</button>
               <button onclick="whatsappGroupBill('${group.id}')" class="btn-secondary text-[11px] py-1">WhatsApp Bill</button>`}
        </div>
      </div>
      <div class="flex flex-wrap items-end gap-2 mt-2">
        <div class="min-w-[220px] flex-1"><label class="input-label">Group GSTIN</label><input id="group-gstin-${group.id}" maxlength="20" value="${escapeHtml(group.billing_gstin || '')}" class="input-field text-xs py-1.5 font-mono" placeholder="Optional GSTIN, e.g. 27AAPFU0939F1ZV"></div>
        <button id="group-save-gst-${group.id}" onclick="saveGroupGst('${group.id}')" class="btn-primary text-xs">Save / Update Group GSTIN</button>
      </div>
      <div class="text-[10px] text-slate-500 mt-2">Only GSTIN is needed. Billing name, address and state come from the existing group/guest details. Each guest has a separate GSTIN. Use More &rarr; Guest GST on a room row to update only that guest.</div>
    </div>

    <div class="mt-4">
      <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <div class="text-xs font-bold text-slate-300">Rooms (${rooms.length})</div>
          <div class="text-[10px] text-slate-500">Tick rooms to check in or out together. Use More on a row for food, bill, payment, transfer and GST.</div>
        </div>
        <div class="flex items-center space-x-2">
          <button onclick="handleBulkGroupCheckIn('${group.id}')" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold transition shadow-sm">
            Check In Selected
          </button>
          <button onclick="handleBulkGroupCheckOut('${group.id}')" class="px-3 py-1.5 bg-sky-600 hover:bg-sky-500 text-white rounded-lg text-xs font-bold transition shadow-sm">
            Check Out Selected
          </button>
        </div>
      </div>

      <div class="ncui-table-scroll max-w-full rounded-xl border border-slate-800">
        <table class="group-rooms-table w-full min-w-[1040px] text-left text-xs text-slate-300">
          <thead class="bg-slate-800/80 text-slate-400 uppercase tracking-wider text-[10px]">
            <tr>
              <th class="px-2 py-2.5 w-8 text-center">
                <input type="checkbox" onchange="toggleAllGroupCheckboxes('${group.id}', this)" class="rounded bg-slate-700 border-slate-600">
              </th>
              <th class="px-2 py-2.5">Room</th>
              <th class="px-2 py-2.5">Guest</th>
              <th class="px-2 py-2.5">Planned</th>
              <th class="px-2 py-2.5">Actual In / Out</th>
              <th class="px-2 py-2.5">Status</th>
              <th class="px-2 py-2.5 text-right">Bill</th>
              <th class="px-2 py-2.5 text-right">Advance</th>
              <th class="px-2 py-2.5 text-right">Paid</th>
              <th class="px-2 py-2.5 text-right">Outstanding</th>
              <th class="px-2 py-2.5">Actions</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-800" id="tbody-group-${group.id}">
            ${rooms.map(r => {
              const sr = settlementRooms.get(r.id) || {};
              const roomAdvance = Number((allocationRooms.get(r.id) || {}).advance_allocated ?? sr.advance_allocated ?? 0);
              const roomBill = Number(sr.total_charges ?? ((r.folio_id ? (r.balance || 0) : 0) || 0));
              const roomPaid = Number(sr.payments || 0);
              const roomDue = Number(sr.outstanding ?? (r.folio_id ? Math.max(0, Number(r.balance || 0)) : 0));
              return `
              <tr class="grp-room-row hover:bg-slate-800/40 align-top">
                <td class="px-2 py-2.5 text-center">
                  <input type="checkbox" name="grp-room-check-${group.id}" value="${r.id}" class="rounded bg-slate-700 border-slate-600">
                </td>
                <td class="px-2 py-2.5 font-bold text-white">#${escapeHtml(r.room_number || 'Unassigned')}<div class="text-[9px] font-normal text-slate-500">${groupAcLabel(r.ac_type)}</div></td>
                <td class="px-2 py-2.5 text-white font-medium max-w-[130px]">${escapeHtml(r.guest_name || 'Group Guest')}</td>
                <td class="px-2 py-2.5 text-slate-400 whitespace-nowrap">${r.planned_check_in}<div>to ${r.planned_check_out}</div></td>
                <td class="px-2 py-2.5 font-mono text-[10px] text-slate-400 whitespace-nowrap">${r.actual_check_in ? r.actual_check_in.slice(0, 16) : '—'}<div>${r.actual_check_out ? r.actual_check_out.slice(0, 16) : '—'}</div></td>
                <td class="px-2 py-2.5">
                  <span class="px-2 py-0.5 text-[10px] font-bold rounded uppercase ${getStayStatusBadge(r.status)}">${r.status.replace(/_/g, ' ')}</span>
                </td>
                <td class="px-2 py-2.5 text-right font-mono">₹${money2(roomBill)}${r.folio_id ? `<div><button onclick="viewFolio('${r.folio_id}')" class="text-[10px] text-indigo-400 hover:underline">View Folio</button></div>` : ''}</td>
                <td class="px-2 py-2.5 text-right font-mono text-indigo-300">₹${money2(roomAdvance)}</td>
                <td class="px-2 py-2.5 text-right font-mono text-emerald-300">₹${money2(roomPaid)}</td>
                <td class="px-2 py-2.5 text-right font-mono font-bold ${roomDue > 0.004 ? 'text-amber-300' : 'text-emerald-300'}">₹${money2(roomDue)}</td>
                <td class="px-2 py-2.5">
                  <div class="flex flex-wrap gap-1 max-w-[260px]">
                    ${r.status === 'checked_in' ? `<button onclick="openGroupRoomCheckout('${group.id}','${r.id}')" class="px-2 py-1 rounded bg-sky-600/20 text-sky-300 text-[10px] font-bold">Checkout</button>` : ''}
                    ${canEditGroup && r.status === 'reserved' ? `<button onclick="removeGroupRoomDirect('${group.id}','${r.id}')" class="px-2 py-1 rounded bg-rose-600/20 text-rose-300 text-[10px] font-bold">Remove Room</button>` : ''}
                    ${(r.status === 'checked_in' || sr.invoice_id || r.folio_id || r.stay_id) ? `<button type="button" onclick="toggleGroupRoomMore('grp-more-${group.id}-${r.id}')" class="px-2 py-1 rounded bg-slate-800 text-slate-300 text-[10px] font-bold">More &#9662;</button>` : ''}
                  </div>
                  ${(r.status === 'checked_in' || sr.invoice_id || r.folio_id || r.stay_id) ? `<div id="grp-more-${group.id}-${r.id}" class="hidden flex-wrap gap-1 mt-1">
                    ${r.status === 'checked_in' && r.assigned_room_id ? `<button onclick="openGroupRoomOrder('${r.assigned_room_id}')" class="px-1.5 py-1 rounded bg-slate-800 text-amber-300 text-[10px] font-bold">Food</button>` : ''}
                    ${r.status === 'checked_in' && r.stay_id && canGenerateBill() ? `<button onclick="generateBillWithoutCheckout('stay','${r.stay_id}')" class="px-1.5 py-1 rounded bg-slate-800 text-emerald-300 text-[10px] font-bold">Generate Bill</button>` : ''}
                    ${r.folio_id && r.status === 'checked_in' ? `<button onclick="openGroupRoomPayment('${group.id}','${r.id}','${r.folio_id}', ${money2(roomDue)})" class="px-1.5 py-1 rounded bg-slate-800 text-emerald-300 text-[10px] font-bold">Collect Payment</button>` : ''}
                    ${r.folio_id && (r.status === 'checked_in' || Number(r.balance || 0) > 0.004) ? `<button onclick="openGroupTransferBalance('${group.id}','${r.id}')" class="px-1.5 py-1 rounded bg-slate-800 text-purple-300 text-[10px] font-bold">Transfer Balance</button>` : ''}
                    ${r.status === 'checked_out' && sr.invoice_id ? `<button onclick="showGroupInvoice('${sr.invoice_id}')" class="px-1.5 py-1 rounded bg-slate-800 text-indigo-300 text-[10px] font-bold">View Invoice</button>` : ''}
                    ${r.folio_id ? `<button onclick="downloadAuthorizedFile('/folios/${r.folio_id}/invoice/pdf', 'guest-invoice-${escapeHtml(r.room_number || r.id)}.pdf')" class="px-1.5 py-1 rounded bg-slate-800 text-emerald-300 text-[10px] font-bold">${sr.invoice_id ? 'Download PDF' : 'Reprint Bill'}</button>` : ''}
                    ${r.stay_id || r.folio_id ? `<button onclick="editGroupRoomGst('${group.id}','${r.id}')" class="px-1.5 py-1 rounded bg-slate-800 text-indigo-300 text-[10px] font-bold">Guest GST</button>` : ''}
                  </div>` : ''}
                </td>
              </tr>
            `; }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  container.appendChild(card);
  return card;
}

function getStayStatusBadge(status) {
  if (status === 'checked_in') return 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30';
  if (status === 'checked_out') return 'bg-slate-800 text-slate-400 border border-slate-700';
  if (status === 'reserved') return 'bg-amber-500/20 text-amber-300 border border-amber-500/30';
  return 'bg-rose-500/20 text-rose-300';
}

function toggleAllGroupCheckboxes(groupId, masterCheckbox) {
  const checkboxes = document.querySelectorAll(`input[name="grp-room-check-${groupId}"]`);
  checkboxes.forEach(cb => cb.checked = masterCheckbox.checked);
}

async function handleBulkGroupCheckIn(groupId) {
  const checkboxes = document.querySelectorAll(`input[name="grp-room-check-${groupId}"]:checked`);
  const selectedIds = Array.from(checkboxes).map(cb => cb.value);

  if (!selectedIds.length) {
    alert('Please select at least one reserved room to check in.');
    return;
  }

  try {
    const res = await api(`/groups/${groupId}/check-in-selected`, {
      method: 'POST',
      body: JSON.stringify({ room_reservation_ids: selectedIds })
    });
    alert(res.message);
    loadGroupsData();
    loadDashboardData();
  } catch (err) {
    alert(err.message);
  }
}

async function handleBulkGroupCheckOut(groupId) {
  const checkboxes = document.querySelectorAll(`input[name="grp-room-check-${groupId}"]:checked`);
  const selectedIds = Array.from(checkboxes).map(cb => cb.value);

  if (!selectedIds.length) {
    alert('Please select at least one occupied room to check out.');
    return;
  }

  const transferToMaster = confirm('Transfer outstanding balances of selected rooms to the Group Master Folio?');

  try {
    const res = await api(`/groups/${groupId}/check-out-selected`, {
      method: 'POST',
      body: JSON.stringify({
        room_reservation_ids: selectedIds,
        transfer_balance_to_master: transferToMaster
      })
    });
    alert(res.message);
    loadGroupsData();
    loadDashboardData();
  } catch (err) {
    alert(err.message);
  }
}

/** Open the restaurant POS with this group room already selected. */
function openGroupRoomOrder(roomId) {
  if (!roomId) return;
  switchTab('restaurant');
  setTimeout(() => {
    const select = document.getElementById('pos-room-select');
    if (!select) return;
    if (!select.querySelector(`option[value="${roomId}"]`)) {
      alert('This room has no guest checked in yet. Check in the room first, then order food.');
      return;
    }
    selectOrderType('room_service');
    select.value = roomId;
    select.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, 700);
}

let groupRoomCheckoutState = null;

function closeGroupRoomCheckout() {
  const overlay = document.getElementById('group-room-checkout-overlay');
  if (overlay) overlay.remove();
  groupRoomCheckoutState = null;
}

/** Full bill for one checked-in group room, with discount, payment and transfer. */
async function openGroupRoomCheckout(groupId, roomReservationId, billingMode = 'with_gst') {
  try {
    const mode = billingMode === 'without_gst' ? 'without_gst' : (billingMode === 'including_gst' ? 'including_gst' : 'with_gst');
    const [data, detail] = await Promise.all([
      api(`/groups/${groupId}/rooms/${roomReservationId}/checkout-preview?gst_mode=${mode}`),
      api(`/groups/${groupId}`)
    ]);
    data.checkoutDestinations = (detail.rooms || []).filter(room => room.id !== roomReservationId && room.status === 'checked_in');
    data.masterFolio = detail.masterFolio || null;
    const priorKey = groupRoomCheckoutState && groupRoomCheckoutState.groupId === groupId
      && groupRoomCheckoutState.roomReservationId === roomReservationId
      ? groupRoomCheckoutState.idempotencyKey : null;
    groupRoomCheckoutState = {
      groupId,
      roomReservationId,
      billingMode: (data.preview && data.preview.billing_mode) || mode,
      idempotencyKey: priorKey || (crypto.randomUUID ? crypto.randomUUID() : `room-${Date.now()}-${Math.random().toString(16).slice(2)}`)
    };
    renderGroupRoomCheckout(data);
  } catch (err) {
    alert(err.message);
  }
}

function changeGroupRoomBillingMode(mode) {
  if (!groupRoomCheckoutState) return;
  openGroupRoomCheckout(groupRoomCheckoutState.groupId, groupRoomCheckoutState.roomReservationId, mode);
}

function renderGroupRoomCheckout(data) {
  const preview = data.preview;
  const t = preview.totals;
  const room = data.group_room || {};
  const withoutGstEnabled = preview.without_gst_enabled !== false;
  const billingMode = preview.billing_mode === 'without_gst' ? 'without_gst' : (preview.billing_mode === 'including_gst' ? 'including_gst' : 'with_gst');
  const withoutGst = billingMode === 'without_gst';
  const includingGst = billingMode === 'including_gst';
  const old = document.getElementById('group-room-checkout-overlay');
  if (old) old.remove();
  const fmt = (value) => `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const entries = (preview.entries || [])
    .filter(e => !(e.department === 'discount' && !Number(e.is_transferred)))
    .map(e => `
    <div class="flex justify-between gap-2 py-0.5">
      <span class="text-slate-300">${escapeHtml(e.description)}${e.pending ? ' <span class="text-amber-400">(not posted yet)</span>' : ''}</span>
      <span class="font-mono text-white">${fmt(e.total_amount)}</span>
    </div>`).join('') || '<div class="text-slate-500">No charges posted.</div>';
  const payments = (preview.payments || []).map(p => `
    <div class="flex justify-between gap-2 py-0.5">
      <span class="text-slate-300">${escapeHtml(p.receipt_number)} · ${escapeHtml(String(p.payment_method || '').replace(/_/g, ' ').toUpperCase())}</span>
      <span class="font-mono text-emerald-300">${fmt(p.amount)}</span>
    </div>`).join('');
  const refunds = (preview.refunds || []).map(r => `
    <div class="flex justify-between gap-2 py-0.5">
      <span class="text-slate-300">${escapeHtml(r.receipt_number)} · Refund (${escapeHtml(String(r.refund_method || '').toUpperCase())})</span>
      <span class="font-mono text-rose-300">${fmt(r.amount)}</span>
    </div>`).join('');
  const overlay = document.createElement('div');
  overlay.id = 'group-room-checkout-overlay';
  overlay.className = 'fixed inset-0 z-[130] flex items-center justify-center bg-black/70 p-3 overflow-y-auto';
  overlay.innerHTML = `
    <div class="bg-slate-900 border border-slate-700 rounded-2xl max-w-2xl w-full max-h-[92vh] overflow-y-auto p-4 sm:p-5 space-y-3 text-xs">
      <div class="flex justify-between items-start gap-3 pb-2 border-b border-slate-800">
        <div>
          <h3 class="text-base font-black text-white">Room ${escapeHtml(room.room_number || '')} Checkout Bill</h3>
          <p class="text-[11px] text-slate-400">${escapeHtml(room.guest_name || preview.stay.guest.name || 'Group guest')} · ${escapeHtml(data.group ? data.group.group_name : '')} · ${preview.stay.billable_nights || preview.stay.nights} night(s)</p>
        </div>
        <div class="text-right">
          <div class="text-[10px] uppercase font-bold text-slate-500">${t.balance_due > 0.004 ? 'Balance due' : (t.refund_due > 0.004 ? 'Refund due' : 'Settled')}</div>
          <div class="text-xl font-mono font-black ${t.balance_due > 0.004 ? 'text-rose-400' : (t.refund_due > 0.004 ? 'text-amber-400' : 'text-emerald-400')}">${fmt(t.balance_due > 0.004 ? t.balance_due : t.refund_due)}</div>
        </div>
      </div>

      <div class="p-3 bg-slate-800/50 border border-slate-700 rounded-xl space-y-2">
        <div class="text-[10px] font-bold uppercase text-indigo-300">Bill type</div>
        <div class="flex flex-wrap gap-3 text-[11px] text-slate-200">
          <label class="flex items-center gap-2 cursor-pointer"><input type="radio" name="grp-room-billing-mode" value="with_gst" ${billingMode === 'with_gst' ? 'checked' : ''} onchange="changeGroupRoomBillingMode('with_gst')" class="accent-indigo-500"> <span><b>With GST</b> (default)</span></label>
          <label class="flex items-center gap-2 cursor-pointer"><input type="radio" name="grp-room-billing-mode" value="including_gst" ${includingGst ? 'checked' : ''} onchange="changeGroupRoomBillingMode('including_gst')" class="accent-indigo-500"> <span><b>Including GST</b> (room price already includes GST)</span></label>
          ${withoutGstEnabled ? `<label class="flex items-center gap-2 cursor-pointer"><input type="radio" name="grp-room-billing-mode" value="without_gst" ${withoutGst ? 'checked' : ''} onchange="changeGroupRoomBillingMode('without_gst')" class="accent-indigo-500"> <span><b>Without GST</b> (no GST, CGST or SGST)</span></label>` : ''}
        </div>
        <p class="text-[10px] text-slate-500">With GST is selected by default. Including GST shows GST as included in the room price, not added on top. Choose Without GST only when the hotel wants a bill with no GST.</p>
      </div>
      ${withoutGst ? '<div class="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200"><b>Without GST bill selected.</b> No GST is added to this room bill.</div>' : ''}
      ${includingGst ? '<div class="p-2.5 rounded-lg bg-indigo-500/10 border border-indigo-500/30 text-[11px] text-indigo-200"><b>Including GST bill selected.</b> The room price already includes GST. CGST/SGST are shown as included and not added on top.</div>' : ''}

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div class="p-3 bg-slate-800/50 border border-slate-700 rounded-xl">
          <div class="text-[10px] font-bold uppercase text-slate-400 mb-1">Bill lines</div>
          ${entries}
          <div class="mt-2 pt-2 border-t border-slate-700 flex justify-between font-bold text-white"><span>Total charges</span><span class="font-mono">${fmt(t.gross_charges)}</span></div>
        </div>
        <div class="p-3 bg-slate-800/50 border border-slate-700 rounded-xl space-y-2">
          <div>
            <div class="text-[10px] font-bold uppercase text-emerald-300 mb-1">Payments received</div>
            ${payments || '<div class="text-slate-500">No payment recorded yet.</div>'}
            ${refunds ? `<div class="mt-1 pt-1 border-t border-slate-700">${refunds}</div>` : ''}
          </div>
          <div class="grid grid-cols-2 gap-2 text-[11px]">
            <div><span class="text-slate-500">Room</span><div class="font-mono text-white">${fmt(t.room_charges)}</div></div>
            <div><span class="text-slate-500">Food / other</span><div class="font-mono text-white">${fmt(t.restaurant_charges + t.other_charges)}</div></div>
            <div><span class="text-slate-500">Tax</span><div class="font-mono text-white">${fmt(t.total_tax)}</div></div>
            <div><span class="text-slate-500">Discount</span><div class="font-mono text-white">${fmt(-Math.abs(Number(t.discount_total || 0)))}</div></div>
            <div><span class="text-slate-500">Paid + advance</span><div class="font-mono text-emerald-400">${fmt(t.total_payments)}</div></div>
            <div><span class="text-slate-500">Refunds</span><div class="font-mono text-rose-300">${fmt(t.total_refunds)}</div></div>
          </div>
        </div>
      </div>

      <div class="p-3 bg-slate-800/50 border border-slate-700 rounded-xl space-y-2">
        <div class="text-[10px] font-bold uppercase text-indigo-300">Guest GSTIN (optional)</div>
        <p class="text-[10px] text-slate-500">Enter only the GSTIN. Name, address and place of supply come from the guest and hotel details already on the bill. Leave blank to checkout without GSTIN.</p>
        <div class="max-w-xs"><label class="input-label">Guest GSTIN</label><input id="grp-chk-gstin" maxlength="20" value="${escapeHtml(((preview.stay && preview.stay.guest && preview.stay.guest.gstin) || ''))}" class="input-field text-xs py-1.5 font-mono" placeholder="Optional GSTIN, e.g. 27AAPFU0939F1ZV"></div>
      </div>

      <div class="p-3 bg-slate-800/50 border border-slate-700 rounded-xl space-y-2">
        <div class="text-[10px] font-bold uppercase text-indigo-300">Discount on room rent (optional)</div>
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div><label class="input-label">Amount (₹)</label><input type="number" id="grp-chk-discount-amount" min="0" step="0.01" placeholder="0" class="input-field text-xs py-1.5"></div>
          <div><label class="input-label">or Percent (%)</label><input type="number" id="grp-chk-discount-percent" min="0" max="100" step="0.01" placeholder="0" class="input-field text-xs py-1.5"></div>
          <div class="sm:col-span-2"><label class="input-label">Discount reason</label><input type="text" id="grp-chk-discount-reason" maxlength="200" placeholder="e.g. Manager approval" class="input-field text-xs py-1.5"></div>
        </div>
      </div>

      <div class="p-3 bg-slate-800/50 border border-slate-700 rounded-xl space-y-2">
        <div class="text-[10px] font-bold uppercase text-emerald-300">Collect payment at checkout (partial allowed)</div>
        <div class="grid grid-cols-1 sm:grid-cols-4 gap-2">
          <div><label class="input-label">Amount to collect now (₹)</label><input type="number" id="grp-chk-pay-amount" min="0" step="0.01" value="${Math.max(0, Number(t.balance_due || 0)).toFixed(2)}" class="input-field text-xs py-1.5 font-mono"></div>
          <div>
            <label class="input-label">Payment method</label>
            <select id="grp-chk-method" class="input-field text-xs py-1.5">
              <option value="cash">Cash</option>
              <option value="upi">UPI</option>
              <option value="card">Card</option>
              <option value="bank_transfer">Bank transfer</option>
            </select>
          </div>
          <div class="sm:col-span-2"><label class="input-label">Payment / UPI / card reference (optional)</label><input type="text" id="grp-chk-ref" maxlength="120" class="input-field text-xs py-1.5"></div>
        </div>
        <div>
          <label class="input-label">Transfer unpaid remaining balance to</label>
          <select id="grp-chk-transfer-to" class="input-field text-xs py-1.5" onchange="onGroupCheckoutTransferTargetChange()">
            <option value="master">Group Master Folio (${escapeHtml((data.masterFolio && data.masterFolio.folio_number) || 'master')})</option>
            ${(data.checkoutDestinations || []).map(room => `<option value="room:${room.id}">Room #${escapeHtml(room.room_number || '')} — ${escapeHtml(room.guest_name || 'Group guest')}</option>`).join('')}
          </select>
        </div>
        <p class="text-[10px] text-slate-500">Partial payment first, then the remaining unpaid balance is transferred to the selected room folio or group master folio. Refund due is recorded with the method above. Source invoice keeps its original amount.</p>
      </div>

      <div class="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-800">
        <button type="button" onclick="downloadAuthorizedFile('/groups/${groupRoomCheckoutState.groupId}/checkout-pdf?gst_mode=${groupRoomCheckoutState.billingMode || 'with_gst'}', 'group-checkout-preview.pdf')" class="btn-secondary text-xs">Preview PDF</button>
        <button type="button" onclick="whatsappGroupCheckoutBill('${groupRoomCheckoutState.groupId}', 'preview')" class="btn-secondary text-xs">WhatsApp Bill</button>
        <button type="button" onclick="closeGroupRoomCheckout()" class="btn-secondary text-xs">Close</button>
        <button type="button" onclick="submitGroupRoomCheckout(false)" class="btn-primary text-xs" id="grp-chk-submit-pay">Collect &amp; Checkout</button>
        <button type="button" onclick="submitGroupRoomCheckout(true)" class="btn-secondary text-xs" id="grp-chk-submit-transfer">Transfer Remaining Balance &amp; Checkout</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
}

function onGroupCheckoutTransferTargetChange() {
  // Kept as a hook for future preview updates; the selected target is read on submit.
}

async function submitGroupRoomCheckout(transferRequested) {
  if (!groupRoomCheckoutState) return;
  const amount = Number((document.getElementById('grp-chk-discount-amount') || {}).value) || 0;
  const percent = Number((document.getElementById('grp-chk-discount-percent') || {}).value) || 0;
  const reason = ((document.getElementById('grp-chk-discount-reason') || {}).value || '').trim();
  const method = (document.getElementById('grp-chk-method') || {}).value || 'cash';
  const ref = ((document.getElementById('grp-chk-ref') || {}).value || '').trim();
  const payAmount = Number((document.getElementById('grp-chk-pay-amount') || {}).value) || 0;
  const target = (document.getElementById('grp-chk-transfer-to') || {}).value || 'master';
  const transfer = Boolean(transferRequested);
  const targetRoomId = target.startsWith('room:') ? target.slice(5) : null;
  const targetLabel = targetRoomId ? 'selected room folio' : 'group master folio';
  if (!confirm(`Check out this group room${amount > 0 || percent > 0 ? ' with discount' : ''}?${payAmount > 0 ? ` Collect ₹${payAmount.toFixed(2)} by ${String(method).toUpperCase()}.` : ''}${transfer ? ` Transfer the remaining unpaid balance to the ${targetLabel}.` : ' No balance is transferred.'}`)) return;
  try {
    const res = await api(`/groups/${groupRoomCheckoutState.groupId}/rooms/${groupRoomCheckoutState.roomReservationId}/checkout`, {
      method: 'POST',
      headers: { 'Idempotency-Key': groupRoomCheckoutState.idempotencyKey },
      body: JSON.stringify({
        discount_amount: amount,
        discount_percent: percent,
        discount_reason: reason,
        billing_mode: groupRoomCheckoutState.billingMode || 'with_gst',
        payment_amount: payAmount,
        payment_method: method,
        transaction_ref: ref || null,
        transfer_balance_to_master: transfer && !targetRoomId,
        transfer_to_room_reservation_id: transfer ? targetRoomId : null,
        idempotency_key: groupRoomCheckoutState.idempotencyKey,
        gstin: ((document.getElementById('grp-chk-gstin') || {}).value || '').trim()
      })
    });
    alert(res.message);
    closeGroupRoomCheckout();
    if (res.invoice && typeof showInvoiceDocument === 'function') showInvoiceDocument(res.invoice);
    loadGroupsData();
    loadDashboardData();
    if (typeof loadFrontDeskData === 'function') loadFrontDeskData();
  } catch (err) {
    alert(err.message);
  }
}

function closeGroupActionOverlay(id) {
  const el = document.getElementById(id);
  if (el) el.remove();
}

async function showGroupInvoice(invoiceId) {
  try {
    const res = await api(`/bills/invoices/${invoiceId}`);
    if (res.invoice && typeof showInvoiceDocument === 'function') showInvoiceDocument(res.invoice);
    else alert('Invoice could not be loaded.');
  } catch (err) {
    alert(err.message);
  }
}

async function showGroupPaymentHistory(groupId) {
  try {
    const data = await api(`/groups/${groupId}`);
    const payments = data.payments || [];
    const refunds = data.refunds || [];
    const transfers = data.transfers || [];
    const old = document.getElementById('group-payment-history-overlay');
    if (old) old.remove();
    const overlay = document.createElement('div');
    overlay.id = 'group-payment-history-overlay';
    overlay.className = 'fixed inset-0 z-[130] flex items-center justify-center bg-black/70 p-3 overflow-y-auto';
    overlay.innerHTML = `
      <div class="bg-slate-900 border border-slate-700 rounded-2xl max-w-3xl w-full max-h-[92vh] overflow-y-auto p-4 sm:p-5 space-y-3 text-xs">
        <div class="flex justify-between items-center border-b border-slate-800 pb-2">
          <h3 class="text-base font-black text-white">Payment History · ${escapeHtml((data.group && data.group.group_booking_number) || '')}</h3>
          <button onclick="closeGroupActionOverlay('group-payment-history-overlay')" class="text-slate-400 text-lg">&times;</button>
        </div>
        <div class="text-[11px] text-slate-400">Group: ${escapeHtml((data.group && data.group.group_name) || '')} · Advance: ₹${Number((data.group && data.group.deposit_amount) || 0).toLocaleString()}</div>
        <div class="overflow-x-auto rounded-xl border border-slate-800">
          <table class="w-full text-left text-xs text-slate-300">
            <thead class="bg-slate-800/80 text-[10px] uppercase text-slate-400"><tr><th class="px-2 py-2">Receipt</th><th class="px-2 py-2">Date</th><th class="px-2 py-2">Type</th><th class="px-2 py-2">Method</th><th class="px-2 py-2">Room / Folio</th><th class="px-2 py-2 text-right">Amount</th><th class="px-2 py-2">PDF</th></tr></thead>
            <tbody class="divide-y divide-slate-800">
              ${payments.length ? payments.map(p => `<tr>
                <td class="px-2 py-2 font-mono text-indigo-300">${escapeHtml(p.receipt_number || '')}</td>
                <td class="px-2 py-2 text-slate-400">${String(p.created_at || '').slice(0, 16)}</td>
                <td class="px-2 py-2">${escapeHtml(String(p.payment_type || 'payment').replace(/_/g, ' '))}</td>
                <td class="px-2 py-2 uppercase">${escapeHtml(String(p.payment_method || '').replace(/_/g, ' '))}</td>
                <td class="px-2 py-2 text-slate-400">${escapeHtml(p.room_number ? `Room ${p.room_number}` : '')} ${escapeHtml(p.folio_number || '')}</td>
                <td class="px-2 py-2 text-right font-mono text-emerald-300">₹${Number(p.amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                <td class="px-2 py-2"><button onclick="downloadAuthorizedFile('/groups/${groupId}/payments/${p.id}/receipt/pdf', 'receipt-${escapeHtml(p.receipt_number || p.id)}.pdf')" class="text-emerald-300 font-bold">PDF</button></td>
              </tr>`).join('') : '<tr><td colspan="7" class="px-3 py-4 text-center text-slate-500">No payments recorded.</td></tr>'}
            </tbody>
          </table>
        </div>
        ${refunds.length ? `<div><div class="text-[10px] font-bold uppercase text-rose-300 mb-1">Refunds</div>${refunds.map(r => `<div class="flex justify-between py-1 border-b border-slate-800"><span>${escapeHtml(r.receipt_number || '')} · ${escapeHtml(r.reason || '')}</span><span class="font-mono text-rose-300">₹${Number(r.amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span></div>`).join('')}</div>` : ''}
        ${transfers.length ? `<div><div class="text-[10px] font-bold uppercase text-purple-300 mb-1">Balance Transfers</div>${transfers.map(t => `<div class="flex flex-wrap justify-between gap-2 py-1 border-b border-slate-800"><span>${escapeHtml(t.transfer_reference || '')} · ${escapeHtml(t.source_folio_number || '')} → ${escapeHtml(t.destination_folio_number || '')} · ${escapeHtml(t.status)}</span><span class="font-mono text-purple-300">₹${Number(t.amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span></div>`).join('')}</div>` : ''}
        <div class="flex flex-wrap justify-end gap-2"><button onclick="downloadAuthorizedFile('/groups/${groupId}/checkout-pdf', 'group-checkout-settlement.pdf')" class="btn-primary text-xs">Download Group Checkout PDF</button><button onclick="whatsappGroupCheckoutBill('${groupId}', 'settlement')" class="btn-secondary text-xs">Share Bill on WhatsApp</button></div>
      </div>`;
    document.body.appendChild(overlay);
  } catch (err) {
    alert(err.message);
  }
}

async function showGroupInvoices(groupId) {
  try {
    const res = await api(`/groups/${groupId}/invoices`);
    const invoices = res.invoices || [];
    const old = document.getElementById('group-invoices-overlay');
    if (old) old.remove();
    const overlay = document.createElement('div');
    overlay.id = 'group-invoices-overlay';
    overlay.className = 'fixed inset-0 z-[130] flex items-center justify-center bg-black/70 p-3 overflow-y-auto';
    overlay.innerHTML = `
      <div class="bg-slate-900 border border-slate-700 rounded-2xl max-w-3xl w-full max-h-[92vh] overflow-y-auto p-4 sm:p-5 space-y-3 text-xs">
        <div class="flex justify-between items-center border-b border-slate-800 pb-2">
          <h3 class="text-base font-black text-white">Group Invoices · ${escapeHtml(groupId)}</h3>
          <button onclick="closeGroupActionOverlay('group-invoices-overlay')" class="text-slate-400 text-lg">&times;</button>
        </div>
        <div class="flex flex-wrap justify-end gap-2"><button onclick="downloadAuthorizedFile('/groups/${groupId}/checkout-pdf', 'group-checkout-settlement.pdf')" class="btn-secondary text-xs">Consolidated Group Settlement PDF</button><button onclick="whatsappGroupCheckoutBill('${groupId}', 'settlement')" class="btn-secondary text-xs">Share Bill on WhatsApp</button></div>
        <div class="overflow-x-auto rounded-xl border border-slate-800">
          <table class="w-full text-left text-xs text-slate-300">
            <thead class="bg-slate-800/80 text-[10px] uppercase text-slate-400"><tr><th class="px-2 py-2">Invoice</th><th class="px-2 py-2">Room / Folio</th><th class="px-2 py-2">Customer</th><th class="px-2 py-2 text-right">Total</th><th class="px-2 py-2 text-right">Paid</th><th class="px-2 py-2 text-right">Due</th><th class="px-2 py-2">Actions</th></tr></thead>
            <tbody class="divide-y divide-slate-800">
              ${invoices.length ? invoices.map(inv => `<tr>
                <td class="px-2 py-2 font-mono text-indigo-300">${escapeHtml(inv.invoice_number || '')}<div class="text-[10px] text-slate-500">${escapeHtml(inv.invoice_date || '')}</div></td>
                <td class="px-2 py-2">${inv.room_number ? `Room ${escapeHtml(inv.room_number)}` : 'Group master'}<div class="text-[10px] text-slate-500">${escapeHtml(inv.folio_number || '')}</div></td>
                <td class="px-2 py-2">${escapeHtml(inv.customer_name || '')}${inv.customer_gstin ? `<div class="text-[10px] font-mono text-slate-400">${escapeHtml(inv.customer_gstin)}</div>` : ''}</td>
                <td class="px-2 py-2 text-right font-mono">₹${Number(inv.grand_total || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                <td class="px-2 py-2 text-right font-mono text-emerald-300">₹${Number(inv.paid_amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                <td class="px-2 py-2 text-right font-mono">₹${Number(inv.balance_due || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                <td class="px-2 py-2 whitespace-nowrap"><button onclick="showGroupInvoice('${inv.id}')" class="text-indigo-300 font-bold mr-2">View</button><button onclick="downloadAuthorizedFile('/bills/invoices/${inv.id}/pdf', '${escapeHtml(inv.invoice_number || inv.id)}.pdf')" class="text-emerald-300 font-bold">PDF</button></td>
              </tr>`).join('') : '<tr><td colspan="7" class="px-3 py-4 text-center text-slate-500">No invoices issued yet.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>`;
    document.body.appendChild(overlay);
  } catch (err) {
    alert(err.message);
  }
}

async function openGroupTransferBalance(groupId, roomReservationId) {
  try {
    const data = await api(`/groups/${groupId}`);
    const rooms = (data.rooms || []).filter(room => !['cancelled', 'checked_out'].includes(room.status));
    const source = rooms.find(room => room.id === roomReservationId);
    if (!source) return alert('Room not found.');
    const destinations = rooms.filter(room => room.id !== roomReservationId && room.status === 'checked_in');
    const old = document.getElementById('group-transfer-overlay');
    if (old) old.remove();
    const overlay = document.createElement('div');
    overlay.id = 'group-transfer-overlay';
    overlay.className = 'fixed inset-0 z-[130] flex items-center justify-center bg-black/70 p-3 overflow-y-auto';
    overlay.innerHTML = `
      <div class="bg-slate-900 border border-slate-700 rounded-2xl max-w-xl w-full max-h-[92vh] overflow-y-auto p-4 sm:p-5 space-y-3 text-xs">
        <div class="flex justify-between items-center border-b border-slate-800 pb-2">
          <h3 class="text-base font-black text-white">Transfer Unpaid Balance · Room ${escapeHtml(source.room_number || '')}</h3>
          <button onclick="closeGroupActionOverlay('group-transfer-overlay')" class="text-slate-400 text-lg">&times;</button>
        </div>
        <div class="text-[11px] text-slate-400">Current room folio balance: <b class="text-amber-300 font-mono">₹${Number(source.balance || 0).toFixed(2)}</b>. Only receivable balance is moved; no new sale or payment is created, and the source invoice keeps its original number and amount.</div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div><label class="input-label">Amount (₹)</label><input type="number" id="grp-tr-amount" min="0.01" step="0.01" value="${Math.max(0, Number(source.balance || 0)).toFixed(2)}" class="input-field text-xs py-1.5 font-mono"></div>
          <div><label class="input-label">Destination</label><select id="grp-tr-dest" class="input-field text-xs py-1.5"><option value="master">Group Master Folio</option>${destinations.map(r => `<option value="room:${r.id}">Room #${escapeHtml(r.room_number || '')} — ${escapeHtml(r.guest_name || 'Group guest')}</option>`).join('')}</select></div>
        </div>
        <div><label class="input-label">Reason (optional)</label><input type="text" id="grp-tr-reason" maxlength="300" class="input-field text-xs py-1.5" placeholder="e.g. Room guest leaves; group pays"></div>
        <div class="flex justify-end gap-2"><button onclick="closeGroupActionOverlay('group-transfer-overlay')" class="btn-secondary text-xs">Cancel</button><button onclick="submitGroupTransferBalance('${groupId}','${roomReservationId}')" class="btn-primary text-xs">Transfer Balance</button></div>
        <div class="pt-2 border-t border-slate-800">
          <div class="text-[10px] font-bold uppercase text-purple-300 mb-1">Transfer History</div>
          ${(data.transfers || []).length ? data.transfers.map(t => `<div class="flex flex-wrap items-center justify-between gap-2 py-1.5 border-b border-slate-800"><div><span class="font-mono text-slate-200">${escapeHtml(t.transfer_reference || '')}</span> · ₹${Number(t.amount || 0).toFixed(2)} · ${escapeHtml(t.status)}<div class="text-[10px] text-slate-500">${escapeHtml(t.reason || '')} ${t.reversal_reason ? `· Reversal: ${escapeHtml(t.reversal_reason)}` : ''}</div></div>${t.status === 'posted' ? `<button onclick="reverseGroupTransfer('${groupId}','${t.id}')" class="text-rose-300 font-bold text-[10px]">Reverse</button>` : ''}</div>`).join('') : '<div class="text-slate-500">No transfers yet.</div>'}
        </div>
      </div>`;
    document.body.appendChild(overlay);
  } catch (err) {
    alert(err.message);
  }
}

async function submitGroupTransferBalance(groupId, roomReservationId) {
  const amount = Number((document.getElementById('grp-tr-amount') || {}).value);
  const dest = (document.getElementById('grp-tr-dest') || {}).value || 'master';
  const reason = ((document.getElementById('grp-tr-reason') || {}).value || '').trim();
  if (!(amount > 0)) return alert('Enter a valid transfer amount.');
  const key = (crypto.randomUUID ? crypto.randomUUID() : `tr-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  try {
    const res = await api(`/groups/${groupId}/transfer-balance`, {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: JSON.stringify({
        source_room_reservation_id: roomReservationId,
        destination: dest === 'master' ? 'master' : undefined,
        destination_master: dest === 'master',
        destination_room_reservation_id: dest.startsWith('room:') ? dest.slice(5) : null,
        amount,
        reason: reason || null,
        idempotency_key: key
      })
    });
    alert(res.message || 'Balance transferred.');
    closeGroupActionOverlay('group-transfer-overlay');
    loadGroupsData();
    loadDashboardData();
  } catch (err) {
    alert(err.message);
  }
}

async function reverseGroupTransfer(groupId, transferId) {
  const reason = prompt('Enter reversal reason:', 'Transfer reversed');
  if (reason === null) return;
  if (!confirm('Reverse this balance transfer? Linked debit/credit entries are reversed and the audit trail is kept.')) return;
  try {
    const res = await api(`/groups/${groupId}/transfers/${transferId}/reverse`, { method: 'POST', body: JSON.stringify({ reason }) });
    alert(res.message || 'Transfer reversed.');
    closeGroupActionOverlay('group-transfer-overlay');
    loadGroupsData();
    loadDashboardData();
  } catch (err) {
    alert(err.message);
  }
}

function openGroupRoomPayment(groupId, roomReservationId, folioId, due) {
  const old = document.getElementById('group-room-payment-overlay');
  if (old) old.remove();
  const overlay = document.createElement('div');
  overlay.id = 'group-room-payment-overlay';
  overlay.className = 'fixed inset-0 z-[130] flex items-center justify-center bg-black/70 p-3 overflow-y-auto';
  overlay.innerHTML = `
    <div class="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-4 sm:p-5 space-y-3 text-xs">
      <div class="flex justify-between items-center border-b border-slate-800 pb-2"><h3 class="text-base font-black text-white">Collect Room Payment</h3><button onclick="closeGroupActionOverlay('group-room-payment-overlay')" class="text-slate-400 text-lg">&times;</button></div>
      <div class="text-[11px] text-slate-400">Outstanding room balance: <b class="text-amber-300 font-mono">₹${Number(due || 0).toFixed(2)}</b>. Partial room payment is allowed; a receipt is issued immediately.</div>
      <div><label class="input-label">Amount (₹)</label><input type="number" id="grp-rp-amount" min="0.01" step="0.01" value="${Math.max(0, Number(due || 0)).toFixed(2)}" class="input-field text-xs py-1.5 font-mono"></div>
      <div><label class="input-label">Payment method</label><select id="grp-rp-method" class="input-field text-xs py-1.5"><option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option><option value="bank_transfer">Bank transfer</option><option value="cheque">Cheque</option></select></div>
      <div><label class="input-label">Reference (optional)</label><input type="text" id="grp-rp-ref" maxlength="120" class="input-field text-xs py-1.5"></div>
      <div><label class="input-label">Notes (optional)</label><input type="text" id="grp-rp-notes" maxlength="200" class="input-field text-xs py-1.5"></div>
      <div class="flex justify-end gap-2"><button onclick="closeGroupActionOverlay('group-room-payment-overlay')" class="btn-secondary text-xs">Cancel</button><button onclick="submitGroupRoomPayment('${groupId}','${folioId}')" class="btn-primary text-xs">Record Payment</button></div>
    </div>`;
  document.body.appendChild(overlay);
}

async function submitGroupRoomPayment(groupId, folioId) {
  const amount = Number((document.getElementById('grp-rp-amount') || {}).value);
  const method = (document.getElementById('grp-rp-method') || {}).value || 'cash';
  const ref = ((document.getElementById('grp-rp-ref') || {}).value || '').trim();
  const notes = ((document.getElementById('grp-rp-notes') || {}).value || '').trim();
  if (!(amount > 0)) return alert('Enter a valid payment amount.');
  const key = (crypto.randomUUID ? crypto.randomUUID() : `rp-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  try {
    const res = await api(`/folios/${folioId}/payments`, {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: JSON.stringify({ amount, payment_method: method, transaction_ref: ref || null, notes: notes || null, idempotency_key: key })
    });
    alert(res.duplicate ? `Payment already recorded. Receipt ${res.receiptNumber}` : `Payment recorded. Receipt ${res.receiptNumber}`);
    closeGroupActionOverlay('group-room-payment-overlay');
    loadGroupsData();
    loadDashboardData();
  } catch (err) {
    alert(err.message);
  }
}

const groupCollectDoneCallbacks = {};
const groupRefundDoneCallbacks = {};
// One idempotency key per open Collect Payment dialog. A double click or a
// retried request reuses the same key, so the server records the payment once.
const groupCollectKeys = {};

async function openGroupCollectPayment(groupId, onDone) {
  try {
    const res = await api(`/groups/${groupId}/settlement-preview`);
    const outstanding = Number((res.settlement && res.settlement.totals && res.settlement.totals.outstanding) || 0);
    if (!(outstanding > 0.004)) return alert('This group has no outstanding balance to collect.');
    groupCollectDoneCallbacks[groupId] = typeof onDone === 'function' ? onDone : null;
    groupCollectKeys[groupId] = (crypto.randomUUID ? crypto.randomUUID() : `cp-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const old = document.getElementById('group-collect-overlay');
    if (old) old.remove();
    const overlay = document.createElement('div');
    overlay.id = 'group-collect-overlay';
    overlay.className = 'fixed inset-0 z-[130] flex items-center justify-center bg-black/70 p-3 overflow-y-auto';
    overlay.innerHTML = `
      <div class="bg-slate-900 border border-slate-700 rounded-2xl max-w-2xl w-full max-h-[92vh] overflow-y-auto p-4 sm:p-5 space-y-3 text-xs">
        <div class="flex justify-between items-center border-b border-slate-800 pb-2"><h3 class="text-base font-black text-white">Collect Group Payment</h3><button onclick="closeGroupActionOverlay('group-collect-overlay')" class="text-slate-400 text-lg">&times;</button></div>
        <div class="text-[11px] text-slate-400">Group outstanding: <b class="text-amber-300 font-mono">₹${outstanding.toFixed(2)}</b>. Split the payment across cash, UPI, card and bank transfer rows. Partial collection is allowed.</div>
        <div id="grp-cp-rows" class="space-y-2"></div>
        <button type="button" onclick="addGroupCollectRow()" class="btn-secondary text-xs">+ Add Split Tender Row</button>
        <div class="flex justify-end gap-2 pt-2 border-t border-slate-800"><button onclick="closeGroupActionOverlay('group-collect-overlay')" class="btn-secondary text-xs">Cancel</button><button id="group-collect-submit" onclick="submitGroupCollectPayment('${groupId}')" class="btn-primary text-xs">Record Group Payment</button></div>
      </div>`;
    document.body.appendChild(overlay);
    addGroupCollectRow(outstanding.toFixed(2));
  } catch (err) {
    alert(err.message);
  }
}

function addGroupCollectRow(defaultAmount = '') {
  const container = document.getElementById('grp-cp-rows');
  if (!container) return;
  const row = document.createElement('div');
  row.className = 'grid grid-cols-2 sm:grid-cols-12 gap-2 items-end p-2 bg-slate-800/60 border border-slate-700 rounded-lg';
  row.innerHTML = `
    <div class="sm:col-span-3"><label class="input-label">Amount (₹)</label><input type="number" name="cp-amount" min="0.01" step="0.01" value="${escapeHtml(String(defaultAmount))}" class="input-field text-xs py-1.5 font-mono"></div>
    <div class="sm:col-span-3"><label class="input-label">Method</label><select name="cp-method" class="input-field text-xs py-1.5"><option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option><option value="bank_transfer">Bank transfer</option><option value="cheque">Cheque</option><option value="other">Other</option></select></div>
    <div class="sm:col-span-5"><label class="input-label">Reference / Notes</label><input type="text" name="cp-ref" maxlength="160" class="input-field text-xs py-1.5"></div>
    <div class="sm:col-span-1"><button type="button" onclick="this.closest('div.grid').remove()" class="text-rose-400 font-bold pb-1" title="Remove row">&times;</button></div>`;
  container.appendChild(row);
}

async function submitGroupCollectPayment(groupId) {
  const button = document.getElementById('group-collect-submit');
  // A second click while the first request is running must do nothing.
  if (button && button.disabled) return;
  const rows = [...document.querySelectorAll('#grp-cp-rows > div')].map(row => ({
    amount: Number((row.querySelector('[name="cp-amount"]') || {}).value) || 0,
    payment_method: (row.querySelector('[name="cp-method"]') || {}).value || 'cash',
    transaction_ref: ((row.querySelector('[name="cp-ref"]') || {}).value || '').trim() || null
  })).filter(row => row.amount > 0);
  if (!rows.length) return alert('Enter at least one payment amount.');
  const key = groupCollectKeys[groupId] || (crypto.randomUUID ? crypto.randomUUID() : `cp-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  groupCollectKeys[groupId] = key;
  const total = rows.reduce((sum, row) => sum + row.amount, 0);
  if (!confirm(`Record group payment of ₹${total.toFixed(2)} across ${rows.length} tender row(s)?`)) return;
  if (button) { button.disabled = true; button.textContent = 'Recording...'; }
  try {
    const res = await api(`/groups/${groupId}/collect-payment`, {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: JSON.stringify({ payments: rows, idempotency_key: key })
    });
    alert(res.duplicate ? 'This payment was already recorded. No second entry was made.' : (res.message || 'Group payment recorded.'));
    delete groupCollectKeys[groupId];
    closeGroupActionOverlay('group-collect-overlay');
    const doneCb = groupCollectDoneCallbacks[groupId];
    delete groupCollectDoneCallbacks[groupId];
    await loadGroupsData();
    loadDashboardData();
    if (typeof doneCb === 'function') await doneCb();
  } catch (err) {
    alert(err.message);
    // Keep the same key so a retry after a network error cannot add a second entry.
    if (button) { button.disabled = false; button.textContent = 'Record Group Payment'; }
  }
}

async function openGroupAdvanceAllocation(groupId) {
  try {
    const summary = await api(`/groups/${groupId}/advance-allocation`);
    const rows = summary.rooms || [];
    const old = document.getElementById('group-advance-overlay');
    if (old) old.remove();
    const overlay = document.createElement('div');
    overlay.id = 'group-advance-overlay';
    overlay.className = 'fixed inset-0 z-[130] flex items-center justify-center bg-black/70 p-3 overflow-y-auto';
    overlay.innerHTML = `
      <div class="bg-slate-900 border border-slate-700 rounded-2xl max-w-2xl w-full max-h-[92vh] overflow-y-auto p-4 sm:p-5 space-y-3 text-xs">
        <div class="flex justify-between items-center border-b border-slate-800 pb-2"><h3 class="text-base font-black text-white">Allocate Group Advance</h3><button onclick="closeGroupActionOverlay('group-advance-overlay')" class="text-slate-400 text-lg">&times;</button></div>
        <div class="text-[11px] text-slate-400">Total advance received: <b class="text-emerald-300 font-mono">₹${Number(summary.total_advance || 0).toFixed(2)}</b> · Allocated: <b class="text-indigo-300 font-mono">₹${Number(summary.allocated_advance || 0).toFixed(2)}</b> · Unallocated: <b class="text-amber-300 font-mono">₹${Number(summary.unallocated_advance || 0).toFixed(2)}</b>. Original receipts never change; only planned shares for reserved rooms or applied shares for checked-in rooms are adjusted.</div>
        <div class="overflow-x-auto rounded-xl border border-slate-800"><table class="w-full text-left text-xs text-slate-300"><thead class="bg-slate-800/80 text-[10px] uppercase text-slate-400"><tr><th class="px-2 py-2">Room</th><th class="px-2 py-2">Guest</th><th class="px-2 py-2">Status</th><th class="px-2 py-2">Stage</th><th class="px-2 py-2 text-right">Allocation (₹)</th></tr></thead><tbody class="divide-y divide-slate-800">
          ${rows.map(row => `<tr><td class="px-2 py-2 font-bold text-white">#${escapeHtml(row.room_number || '—')}</td><td class="px-2 py-2">${escapeHtml(row.guest_name || 'Group guest')}</td><td class="px-2 py-2">${escapeHtml(row.status || '')}</td><td class="px-2 py-2 text-[10px] text-slate-400">${row.applied_at ? 'Applied on check-in' : 'Planned (not applied)'}</td><td class="px-2 py-2 text-right">${row.status === 'checked_in' && row.applied_at ? `<span class="font-mono text-emerald-300">₹${Number(row.advance_allocated || 0).toFixed(2)}</span>` : `<input type="number" min="0" step="0.01" data-room-id="${row.room_slot_id}" data-original="${Number(row.advance_allocated || 0)}" value="${Number(row.advance_allocated || 0).toFixed(2)}" class="w-28 px-2 py-1 bg-slate-900 border border-slate-700 rounded text-right font-mono">`}</td></tr>`).join('') || '<tr><td colspan="5" class="px-3 py-4 text-center text-slate-500">No eligible rooms.</td></tr>'}
        </tbody></table></div>
        <div class="flex justify-end gap-2"><button onclick="closeGroupActionOverlay('group-advance-overlay')" class="btn-secondary text-xs">Cancel</button><button onclick="submitGroupAdvanceAllocation('${groupId}')" class="btn-primary text-xs">Save Allocation</button></div>
      </div>`;
    document.body.appendChild(overlay);
  } catch (err) {
    alert(err.message);
  }
}

async function submitGroupAdvanceAllocation(groupId) {
  const inputs = [...document.querySelectorAll('#group-advance-overlay input[data-room-id]')];
  const changes = inputs.filter(input => Math.abs(Number(input.value || 0) - Number(input.dataset.original || 0)) > 0.004);
  if (!changes.length) return alert('No allocation change to save.');
  try {
    for (const input of changes) {
      await api(`/groups/${groupId}/allocate-advance`, {
        method: 'POST',
        body: JSON.stringify({ room_reservation_id: input.dataset.roomId, amount: Number(input.value || 0) })
      });
    }
    alert('Group advance allocation saved.');
    closeGroupActionOverlay('group-advance-overlay');
    loadGroupsData();
  } catch (err) {
    alert(err.message);
    loadGroupsData();
  }
}

async function redistributeGroupAdvance(groupId) {
  if (!confirm('Redistribute the remaining unapplied group advance equally across eligible rooms? No new payment or receipt will be created; applied allocations are not changed silently.')) return;
  try {
    const res = await api(`/groups/${groupId}/redistribute-advance`, { method: 'POST', body: JSON.stringify({ notes: 'Equal redistribution from group card' }) });
    alert(res.message || 'Advance redistributed.');
    loadGroupsData();
  } catch (err) {
    alert(err.message);
  }
}

async function openGroupRefund(groupId, onDone) {
  try {
    const res = await api(`/groups/${groupId}/settlement-preview`);
    const refundDue = Number((res.settlement && res.settlement.totals && res.settlement.totals.refund_due) || 0);
    if (!(refundDue > 0.004)) return alert('This group has no refundable credit balance.');
    groupRefundDoneCallbacks[groupId] = typeof onDone === 'function' ? onDone : null;
    const old = document.getElementById('group-refund-overlay');
    if (old) old.remove();
    const overlay = document.createElement('div');
    overlay.id = 'group-refund-overlay';
    overlay.className = 'fixed inset-0 z-[130] flex items-center justify-center bg-black/70 p-3 overflow-y-auto';
    overlay.innerHTML = `
      <div class="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-4 sm:p-5 space-y-3 text-xs">
        <div class="flex justify-between items-center border-b border-slate-800 pb-2"><h3 class="text-base font-black text-white">Record Group Refund</h3><button onclick="closeGroupActionOverlay('group-refund-overlay')" class="text-slate-400 text-lg">&times;</button></div>
        <div class="text-[11px] text-slate-400">Refundable credit: <b class="text-emerald-300 font-mono">₹${refundDue.toFixed(2)}</b></div>
        <div><label class="input-label">Refund amount (₹)</label><input type="number" id="grp-rf-amount" min="0.01" step="0.01" value="${refundDue.toFixed(2)}" class="input-field text-xs py-1.5 font-mono"></div>
        <div><label class="input-label">Refund method</label><select id="grp-rf-method" class="input-field text-xs py-1.5"><option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option><option value="bank_transfer">Bank transfer</option><option value="cheque">Cheque</option></select></div>
        <div><label class="input-label">Reason</label><input type="text" id="grp-rf-reason" maxlength="300" class="input-field text-xs py-1.5" placeholder="e.g. Excess group advance returned"></div>
        <div class="flex justify-end gap-2"><button onclick="closeGroupActionOverlay('group-refund-overlay')" class="btn-secondary text-xs">Cancel</button><button onclick="submitGroupRefund('${groupId}')" class="btn-primary text-xs">Record Refund</button></div>
      </div>`;
    document.body.appendChild(overlay);
  } catch (err) {
    alert(err.message);
  }
}

async function submitGroupRefund(groupId) {
  const amount = Number((document.getElementById('grp-rf-amount') || {}).value);
  const method = (document.getElementById('grp-rf-method') || {}).value || 'cash';
  const reason = ((document.getElementById('grp-rf-reason') || {}).value || '').trim();
  if (!(amount > 0)) return alert('Enter a valid refund amount.');
  try {
    const res = await api(`/groups/${groupId}/refund`, { method: 'POST', body: JSON.stringify({ amount, refund_method: method, reason: reason || null }) });
    alert(res.message || 'Refund recorded.');
    closeGroupActionOverlay('group-refund-overlay');
    const doneCb = groupRefundDoneCallbacks[groupId];
    delete groupRefundDoneCallbacks[groupId];
    await loadGroupsData();
    loadDashboardData();
    if (typeof doneCb === 'function') await doneCb();
  } catch (err) {
    alert(err.message);
  }
}

let groupCheckoutState = null;

function groupCheckoutSettleAmounts(totals) {
  const t = totals || {};
  // Reserved rooms are released on completion, so their estimate is never charged.
  const reserved = Number(t.reserved_estimate || 0);
  const raw = Number(t.balance_raw !== undefined
    ? t.balance_raw
    : (Number(t.total_charges || 0) - Number(t.total_payments || 0))) - reserved;
  const net = Math.round(raw * 100) / 100;
  return {
    charges: Math.round((Number(t.total_charges || 0) - reserved) * 100) / 100,
    reservedEstimate: reserved,
    due: net > 0.004 ? net : 0,
    refund: net < -0.004 ? Math.abs(net) : 0
  };
}

async function loadGroupCheckoutPreview(groupId, billingMode = 'with_gst') {
  const mode = billingMode === 'without_gst' ? 'without_gst' : (billingMode === 'including_gst' ? 'including_gst' : 'with_gst');
  const [previewRes, detail] = await Promise.all([
    api(`/groups/${groupId}/settlement-preview?gst_mode=${mode}`),
    api(`/groups/${groupId}`)
  ]);
  const settlement = previewRes.settlement || previewRes;
  return {
    settlement,
    group: detail.group || {},
    rooms: detail.rooms || [],
    amounts: groupCheckoutSettleAmounts(settlement.totals)
  };
}

async function completeGroupCheckout(groupId) {
  try {
    const data = await loadGroupCheckoutPreview(groupId);
    if (data.group.status === 'completed') return alert('This group checkout is already complete.');
    if (data.group.status === 'cancelled') return alert('A cancelled group cannot be checked out.');
    groupCheckoutState = {
      groupId,
      ...data,
      billingMode: (data.settlement && data.settlement.billing_mode) || 'with_gst',
      idempotencyKey: (crypto.randomUUID ? crypto.randomUUID() : `grp-chk-${Date.now()}-${Math.random().toString(16).slice(2)}`)
    };
    renderGroupCheckoutModal();
  } catch (err) {
    alert(err.message);
  }
}

function closeGroupCheckoutModal() {
  const overlay = document.getElementById('group-checkout-overlay');
  if (overlay) overlay.remove();
  groupCheckoutState = null;
}

async function changeGroupCheckoutBillingMode(mode) {
  const state = groupCheckoutState;
  if (!state) return;
  const val = id => { const el = document.getElementById(id); return el ? el.value : ''; };
  state.draft = {
    discountAmount: val('grp-co-discount-amount'),
    discountPercent: val('grp-co-discount-percent'),
    discountReason: val('grp-co-discount-reason'),
    gstin: val('grp-co-gstin')
  };
  const nextMode = mode === 'without_gst' ? 'without_gst' : (mode === 'including_gst' ? 'including_gst' : 'with_gst');
  try {
    const data = await loadGroupCheckoutPreview(state.groupId, nextMode);
    state.group = data.group || state.group;
    state.rooms = data.rooms || state.rooms;
    state.settlement = data.settlement || state.settlement;
    state.amounts = data.amounts;
    state.billingMode = (data.settlement && data.settlement.billing_mode) || nextMode;
    renderGroupCheckoutModal();
  } catch (err) {
    alert(err.message);
  }
}

function renderGroupCheckoutModal() {
  const state = groupCheckoutState;
  if (!state) return;
  const group = state.group || {};
  const rooms = state.rooms || [];
  const settlement = state.settlement || {};
  const t = settlement.totals || {};
  const amounts = state.amounts || groupCheckoutSettleAmounts(t);
  const settlementRooms = new Map((settlement.rooms || []).map(row => [row.room_slot_id, row]));
  const withoutGstEnabled = Number((state.group && state.group.without_gst_billing_enabled) ?? (typeof currentProperty !== 'undefined' && currentProperty && currentProperty.without_gst_billing_enabled !== undefined ? currentProperty.without_gst_billing_enabled : 1)) !== 0;
  const billingMode = ((settlement && settlement.billing_mode) === 'without_gst' || state.billingMode === 'without_gst')
    ? 'without_gst'
    : (((settlement && settlement.billing_mode) === 'including_gst' || state.billingMode === 'including_gst') ? 'including_gst' : 'with_gst');
  const withoutGst = billingMode === 'without_gst';
  const includingGst = billingMode === 'including_gst';
  const draft = state.draft || {};
  const fmt = value => `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const checkedIn = rooms.filter(r => r.status === 'checked_in');
  const reserved = rooms.filter(r => r.status === 'reserved');
  const checkedOut = rooms.filter(r => r.status === 'checked_out');
  const activeRooms = rooms.filter(r => !['cancelled'].includes(r.status));
  const old = document.getElementById('group-checkout-overlay');
  if (old) old.remove();
  const overlay = document.createElement('div');
  overlay.id = 'group-checkout-overlay';
  overlay.className = 'fixed inset-0 z-[130] flex items-center justify-center bg-black/70 p-3 overflow-y-auto';
  const primaryLabel = amounts.due > 0.004 ? 'Collect & Complete Checkout'
    : (amounts.refund > 0.004 ? 'Refund & Complete Checkout' : 'Complete Checkout');
  overlay.innerHTML = `
    <div class="bg-slate-900 border border-slate-700 rounded-2xl max-w-3xl w-full max-h-[92vh] overflow-y-auto p-4 sm:p-5 space-y-3 text-xs">
      <div class="flex flex-wrap justify-between items-start gap-3 pb-3 border-b border-slate-800">
        <div>
          <h3 class="text-lg font-black text-white">Group Checkout · ${escapeHtml(group.group_name || '')}</h3>
          <p class="text-[11px] text-slate-400">${escapeHtml(group.group_booking_number || '')} · ${escapeHtml(group.planned_start_date || '')} to ${escapeHtml(group.planned_end_date || '')} · ${activeRooms.length} room(s)</p>
        </div>
        <div class="text-right">
          <div class="text-[10px] text-slate-500 uppercase font-bold">${amounts.due > 0.004 ? 'Balance due' : (amounts.refund > 0.004 ? 'Refund due' : 'Settled')}</div>
          <div class="text-2xl font-mono font-black ${amounts.due > 0.004 ? 'text-rose-400' : (amounts.refund > 0.004 ? 'text-amber-400' : 'text-emerald-400')}">${fmt(amounts.due > 0.004 ? amounts.due : amounts.refund)}</div>
        </div>
      </div>

      <div class="p-3 bg-slate-800/50 border border-slate-700 rounded-xl space-y-2">
        <div class="text-[10px] font-bold uppercase text-indigo-300">Bill type</div>
        <div class="flex flex-wrap gap-3 text-[11px] text-slate-200">
          <label class="flex items-center gap-2 cursor-pointer"><input type="radio" name="grp-co-billing-mode" value="with_gst" ${billingMode === 'with_gst' ? 'checked' : ''} onchange="changeGroupCheckoutBillingMode('with_gst')" class="accent-indigo-500"> <span><b>With GST</b> (default)</span></label>
          <label class="flex items-center gap-2 cursor-pointer"><input type="radio" name="grp-co-billing-mode" value="including_gst" ${includingGst ? 'checked' : ''} onchange="changeGroupCheckoutBillingMode('including_gst')" class="accent-indigo-500"> <span><b>Including GST</b> (room price already includes GST)</span></label>
          ${withoutGstEnabled ? `<label class="flex items-center gap-2 cursor-pointer"><input type="radio" name="grp-co-billing-mode" value="without_gst" ${withoutGst ? 'checked' : ''} onchange="changeGroupCheckoutBillingMode('without_gst')" class="accent-indigo-500"> <span><b>Without GST</b> (no GST, CGST or SGST)</span></label>` : ''}
        </div>
        <p class="text-[10px] text-slate-500">With GST is selected by default. Including GST shows GST as included in the room price, not added on top. Choose Without GST only when the hotel wants a group bill with no GST.</p>
      </div>
      ${withoutGst ? '<div class="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200"><b>Without GST bill selected.</b> No GST is added to the room bills or the group checkout invoice.</div>' : ''}
      ${includingGst ? '<div class="p-2.5 rounded-lg bg-indigo-500/10 border border-indigo-500/30 text-[11px] text-indigo-200"><b>Including GST bill selected.</b> Room prices already include GST. Each room bill and the group checkout invoice show GST as included and not added on top.</div>' : ''}

      <div class="p-3 bg-indigo-500/10 border border-indigo-500/30 rounded-xl text-[11px] text-indigo-200 space-y-1">
        ${checkedIn.length ? `<div>${checkedIn.length} checked-in room(s) will be checked out together now. Any unpaid room balance moves to the group master folio. Each room gets its own ${withoutGst ? 'bill without GST' : (includingGst ? 'Including GST tax invoice' : 'tax invoice')}.</div>` : ''}
        ${checkedOut.length ? `<div>${checkedOut.length} room(s) are already checked out.</div>` : ''}
        ${reserved.length ? `<div>${reserved.length} reserved room(s) not checked in will be released. Their estimate (${fmt(amounts.reservedEstimate)}) is not charged.</div>` : ''}
        <div>One consolidated group checkout invoice is created at the end.</div>
      </div>

      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div class="p-2.5 bg-slate-800/50 border border-slate-700 rounded-xl"><div class="text-[10px] text-slate-400 uppercase">Total charges</div><div class="font-mono font-bold text-white text-sm">${fmt(amounts.charges)}</div></div>
        <div class="p-2.5 bg-slate-800/50 border border-slate-700 rounded-xl"><div class="text-[10px] text-slate-400 uppercase">Payments received</div><div class="font-mono font-bold text-emerald-300 text-sm">${fmt(t.total_payments)}</div><div class="text-[10px] text-slate-500">Advance ${fmt(t.total_advance)}</div></div>
        <div class="p-2.5 bg-slate-800/50 border border-slate-700 rounded-xl"><div class="text-[10px] text-slate-400 uppercase">Tax</div><div class="font-mono font-bold text-white text-sm">${fmt((settlement.rooms || []).reduce((sum, r) => sum + Number(r.tax || 0), 0))}</div></div>
        <div class="p-2.5 bg-slate-800/50 border border-slate-700 rounded-xl"><div class="text-[10px] text-slate-400 uppercase">${amounts.due > 0.004 ? 'Pay now' : (amounts.refund > 0.004 ? 'Refund now' : 'Balance')}</div><div class="font-mono font-bold ${amounts.due > 0.004 ? 'text-rose-300' : (amounts.refund > 0.004 ? 'text-amber-300' : 'text-emerald-300')} text-sm">${fmt(amounts.due > 0.004 ? amounts.due : amounts.refund)}</div></div>
      </div>

      <div class="overflow-x-auto rounded-xl border border-slate-800">
        <table class="w-full text-left text-[11px] text-slate-300">
          <thead class="bg-slate-800/80 text-slate-400 uppercase text-[10px]">
            <tr><th class="px-2 py-2">Room</th><th class="px-2 py-2">Guest</th><th class="px-2 py-2">Status</th><th class="px-2 py-2 text-right">Charges</th><th class="px-2 py-2 text-right">Paid</th><th class="px-2 py-2 text-right">Balance</th></tr>
          </thead>
          <tbody class="divide-y divide-slate-800">
            ${rooms.length ? rooms.map(room => {
              const sr = settlementRooms.get(room.id) || {};
              return `<tr>
                <td class="px-2 py-2 font-bold text-white">#${escapeHtml(room.room_number || 'Unassigned')}</td>
                <td class="px-2 py-2">${escapeHtml(room.guest_name || 'Group guest')}</td>
                <td class="px-2 py-2"><span class="px-2 py-0.5 rounded text-[10px] font-bold uppercase ${getStayStatusBadge(room.status)}">${String(room.status || '').replace(/_/g, ' ')}</span></td>
                <td class="px-2 py-2 text-right font-mono">${room.status === 'reserved' ? '—' : fmt(sr.total_charges)}</td>
                <td class="px-2 py-2 text-right font-mono text-emerald-300">${room.status === 'reserved' ? '—' : fmt(sr.payments)}</td>
                <td class="px-2 py-2 text-right font-mono">${room.status === 'reserved' ? '—' : fmt(sr.outstanding)}</td>
              </tr>`;
            }).join('') : '<tr><td colspan="6" class="px-3 py-4 text-center text-slate-500">No rooms found.</td></tr>'}
          </tbody>
        </table>
      </div>

      <div class="p-3 bg-slate-800/50 border border-slate-700 rounded-xl space-y-2">
        <div class="text-[10px] font-bold uppercase text-indigo-300">Group discount on room rent (optional)</div>
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div><label class="input-label">Amount (₹)</label><input type="number" id="grp-co-discount-amount" min="0" step="0.01" placeholder="0" value="${escapeHtml(draft.discountAmount || '')}" class="input-field text-xs py-1.5"></div>
          <div><label class="input-label">or Percent (%)</label><input type="number" id="grp-co-discount-percent" min="0" max="100" step="0.01" placeholder="0" value="${escapeHtml(draft.discountPercent || '')}" class="input-field text-xs py-1.5"></div>
          <div class="sm:col-span-2"><label class="input-label">Discount reason</label><input type="text" id="grp-co-discount-reason" maxlength="200" placeholder="e.g. Corporate group discount" value="${escapeHtml(draft.discountReason || '')}" class="input-field text-xs py-1.5"></div>
        </div>
        <p class="text-[10px] text-slate-500">Applies to room rent of checked-in rooms only and is split across those rooms in proportion to their open room rent. If amount and percent are both entered, amount is used. The server recalculates the final due when you complete checkout.</p>
      </div>

      <div class="p-3 bg-slate-800/50 border border-slate-700 rounded-xl space-y-2">
        <div class="text-[10px] font-bold uppercase text-indigo-300">Group GSTIN (optional)</div>
        <div class="max-w-xs"><label class="input-label">Group GSTIN</label><input id="grp-co-gstin" maxlength="20" value="${escapeHtml(draft.gstin !== undefined && draft.gstin !== null ? draft.gstin : (group.billing_gstin || ''))}" class="input-field text-xs py-1.5 font-mono" placeholder="Optional GSTIN, e.g. 27AAPFU0939F1ZV"></div>
        <p class="text-[10px] text-slate-500">Leave blank to checkout without GSTIN. Guest GSTIN for one room is set from that room's More menu.</p>
      </div>

      <div class="p-3 bg-slate-800/50 border border-slate-700 rounded-xl space-y-2">
        <div class="text-[10px] font-bold uppercase text-emerald-300">${amounts.due > 0.004 ? 'Collect payment at checkout' : (amounts.refund > 0.004 ? 'Refund at checkout' : 'Payment settled')}</div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2 items-end">
          <div><label class="input-label">Payment / refund method</label>
            <select id="grp-co-method" class="input-field text-xs py-1.5">
              <option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option><option value="bank_transfer">Bank transfer</option>
            </select>
          </div>
          <div class="sm:col-span-2 flex flex-wrap items-end justify-end gap-2">
            <button type="button" id="grp-co-primary" onclick="runGroupCheckoutFlow()" class="btn-primary text-xs">${primaryLabel}</button>
          </div>
        </div>
        ${amounts.due > 0.004 || amounts.refund > 0.004 ? `<div class="flex flex-wrap gap-2">
          <button type="button" onclick="runGroupCheckoutFlow('cash')" class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold">Cash &amp; Checkout</button>
          <button type="button" onclick="runGroupCheckoutFlow('upi')" class="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-bold">UPI &amp; Checkout</button>
          <button type="button" onclick="runGroupCheckoutFlow('card')" class="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-bold">Card &amp; Checkout</button>
        </div>` : ''}
        <p class="text-[10px] text-slate-500">The balance after any discount is collected or refunded in this step. For a partial payment before checkout, use Collect Payment on the group card.</p>
      </div>

      <div id="grp-co-status" class="hidden p-2.5 rounded-lg bg-indigo-500/10 border border-indigo-500/30 text-[11px] text-indigo-200"></div>

      <div class="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-800">
        <button type="button" onclick="closeGroupCheckoutModal()" class="btn-secondary text-xs">Close</button>
        <button type="button" onclick="downloadAuthorizedFile('/groups/${state.groupId}/checkout-pdf?gst_mode=${billingMode}', 'group-checkout-${escapeHtml(group.group_booking_number || state.groupId)}.pdf')" class="btn-secondary text-xs">Preview PDF</button>
        <button type="button" onclick="whatsappGroupCheckoutBill('${state.groupId}', '${escapeHtml(group.group_booking_number || state.groupId)}', '${billingMode}')" class="btn-secondary text-xs">WhatsApp Bill</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
}

function setGroupCheckoutBusy(busy, message) {
  const status = document.getElementById('grp-co-status');
  if (status) {
    status.textContent = message || '';
    status.classList.toggle('hidden', !message);
  }
  document.querySelectorAll('#group-checkout-overlay button, #group-checkout-overlay input, #group-checkout-overlay select')
    .forEach(el => { el.disabled = Boolean(busy); });
}

async function runGroupCheckoutFlow(quickMethod) {
  if (!groupCheckoutState) return;
  const state = groupCheckoutState;
  const groupId = state.groupId;
  const methodSel = document.getElementById('grp-co-method');
  const method = quickMethod || (methodSel ? methodSel.value : 'cash') || 'cash';
  const discountAmount = Math.max(0, Number((document.getElementById('grp-co-discount-amount') || {}).value) || 0);
  const discountPercentRaw = Math.max(0, Math.min(100, Number((document.getElementById('grp-co-discount-percent') || {}).value) || 0));
  const discountPercent = discountAmount > 0 ? 0 : discountPercentRaw;
  const discountReason = ((document.getElementById('grp-co-discount-reason') || {}).value || '').trim();
  const billingMode = state.billingMode === 'without_gst' ? 'without_gst' : (state.billingMode === 'including_gst' ? 'including_gst' : 'with_gst');
  let preview;
  try {
    preview = await loadGroupCheckoutPreview(groupId, billingMode);
  } catch (err) {
    return alert(err.message);
  }
  state.billingMode = (preview.settlement && preview.settlement.billing_mode) || billingMode;
  state.group = preview.group;
  state.rooms = preview.rooms;
  state.settlement = preview.settlement;
  state.amounts = preview.amounts;
  const checkedIn = preview.rooms.filter(r => r.status === 'checked_in');
  const checkedOut = preview.rooms.filter(r => r.status === 'checked_out');
  const reserved = preview.rooms.filter(r => r.status === 'reserved');
  if (!checkedIn.length && !checkedOut.length) {
    return alert('No checked-in or checked-out room found for this group.');
  }
  const due = preview.amounts.due;
  const refund = preview.amounts.refund;
  const methodLabel = String(method).replace(/_/g, ' ').toUpperCase();
  const lines = [`Complete group checkout for ${state.group.group_name || 'this group'}?`];
  if (checkedIn.length) lines.push(`${checkedIn.length} checked-in room(s) will be checked out.`);
  if (checkedOut.length) lines.push(`${checkedOut.length} room(s) are already checked out.`);
  if (reserved.length) lines.push(`${reserved.length} reserved room(s) not checked in will be released.`);
  if (discountAmount > 0) lines.push(`Apply group discount of ₹${discountAmount.toFixed(2)} on room rent.`);
  else if (discountPercent > 0) lines.push(`Apply group discount of ${discountPercent}% on room rent.`);
  if (discountAmount > 0 || discountPercent > 0) {
    lines.push('The final amount after discount is calculated by the server. If the discount leaves a balance due it is collected now; if it leaves a credit the refund is recorded now.');
  } else {
    if (due > 0.004) lines.push(`Collect ₹${due.toFixed(2)} by ${methodLabel}.`);
    if (refund > 0.004) lines.push(`Record refund of ₹${refund.toFixed(2)} by ${methodLabel}.`);
  }
  lines.push(`Payment / refund method: ${methodLabel}.`);
  lines.push(`Bill type: ${billingMode === 'without_gst' ? 'WITHOUT GST (no GST, CGST or SGST)' : (billingMode === 'including_gst' ? 'INCLUDING GST (room price includes GST)' : 'With GST (default)')}.`);
  lines.push(billingMode === 'without_gst'
    ? 'Individual room bills without GST and one consolidated group checkout bill without GST will be created.'
    : (billingMode === 'including_gst'
      ? 'Individual room invoices and one consolidated group checkout invoice with GST included in the room price will be created.'
      : 'Individual room tax invoices and one consolidated group checkout invoice will be created.'));
  if (!confirm(lines.join('\n'))) return;

  const keyBase = state.idempotencyKey;
  setGroupCheckoutBusy(true, 'Starting group checkout...');
  try {
    const gstEl = document.getElementById('grp-co-gstin');
    const gstVal = gstEl ? gstEl.value.trim() : '';
    if ((gstVal || '') !== String(state.group.billing_gstin || '').trim()) {
      setGroupCheckoutBusy(true, 'Saving group GSTIN...');
      await api(`/groups/${groupId}/billing`, {
        method: 'PATCH',
        body: JSON.stringify({ gstin: gstVal, reason: 'Updated at group checkout' })
      });
    }
    setGroupCheckoutBusy(true, 'Checking out rooms, applying discount and settling group balance...');
    const done = await api(`/groups/${groupId}/checkout`, {
      method: 'POST',
      headers: { 'Idempotency-Key': keyBase },
      body: JSON.stringify({
        payment_method: method,
        discount_amount: discountAmount,
        discount_percent: discountPercent,
        discount_reason: discountReason,
        billing_mode: billingMode,
        idempotency_key: keyBase
      })
    });
    closeGroupCheckoutModal();
    const doneLines = [done.message || 'Group checkout completed.'];
    if (Number(done.discount_amount) > 0.004) doneLines.push(`Group discount applied: ₹${Number(done.discount_amount).toFixed(2)}.`);
    if (Number(done.payment_received) > 0.004) doneLines.push(`Payment collected: ₹${Number(done.payment_received).toFixed(2)} by ${methodLabel}.`);
    if (done.refund && Number(done.refund.amount) > 0.004) doneLines.push(`Refund recorded: ₹${Number(done.refund.amount).toFixed(2)} by ${methodLabel}.`);
    if ((done.rooms_checked_out || []).length) doneLines.push(`Rooms checked out: ${done.rooms_checked_out.length}.`);
    await loadGroupsData();
    loadDashboardData();
    if (typeof loadFrontDeskData === 'function') loadFrontDeskData();
    offerGroupCheckoutDone(groupId, done, doneLines);
  } catch (err) {
    setGroupCheckoutBusy(false, '');
    alert(err.message);
    await loadGroupsData();
  }
}

// After a completed group checkout, offer the same two actions as an individual
// check-out: download the bill PDF, or share that PDF on WhatsApp.
function offerGroupCheckoutDone(groupId, done, lines) {
  const old = document.getElementById('group-checkout-done-overlay');
  if (old) old.remove();
  const overlay = document.createElement('div');
  overlay.id = 'group-checkout-done-overlay';
  overlay.className = 'fixed inset-0 z-[140] flex items-center justify-center bg-black/70 p-3';
  overlay.innerHTML = `
    <div class="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-5 space-y-4">
      <h3 class="text-lg font-black text-white">Group checkout completed</h3>
      <p class="text-xs text-slate-300 whitespace-pre-line" data-lines></p>
      <p class="text-sm text-slate-300">Download the consolidated bill PDF or send it on WhatsApp.</p>
      <div class="flex flex-col gap-2">
        <button type="button" class="btn-primary w-full" data-action="pdf">Download Checkout PDF</button>
        <button type="button" class="btn-secondary w-full" data-action="whatsapp">Share Bill on WhatsApp</button>
        <button type="button" class="text-xs text-slate-400 hover:text-white" data-action="close">Done</button>
      </div>
    </div>`;
  overlay.querySelector('[data-lines]').textContent = (lines || []).join('\n');
  overlay.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-action]');
    const action = button && button.dataset.action;
    if (!action) return;
    if (action === 'close') return overlay.remove();
    if (action === 'pdf') {
      try {
        await downloadAuthorizedFile(`/groups/${groupId}/checkout-pdf`, `group-checkout-${done.document_number || groupId}.pdf`);
      } catch (err) { alert(err.message); }
      return;
    }
    if (action === 'whatsapp') {
      await whatsappGroupCheckoutBill(groupId, done.document_number || '');
    }
  });
  document.body.appendChild(overlay);
}

async function whatsappGroupCheckoutBill(groupId, fallbackName, billingMode = null) {
  try {
    const modeQuery = billingMode === 'without_gst'
      ? '?gst_mode=without_gst'
      : (billingMode === 'including_gst' ? '?gst_mode=including_gst' : '');
    const share = await api(`/groups/${groupId}/checkout-whatsapp${modeQuery}`);
    const kind = share.preview ? 'preview bill' : 'checkout bill';
    if (!confirm(`Send this group ${kind} to ${share.phone} on WhatsApp?\n\n${share.preview ? 'The preview PDF' : 'The PDF'} downloads first — attach it in the WhatsApp chat that opens.`)) return;
    const fileBase = share.document_number || fallbackName || groupId;
    const fileName = share.preview ? `group-checkout-preview-${fileBase}.pdf` : `group-checkout-${fileBase}.pdf`;
    await downloadAuthorizedFile(`/groups/${groupId}/checkout-pdf${modeQuery}`, fileName);
    window.open(share.url, '_blank', 'noopener');
  } catch (err) {
    alert(err.message);
  }
}

async function removeGroupRoomDirect(groupId, roomReservationId) {
  if (!confirm('Remove this reserved room from the group? The slot is cancelled, availability is released, eligible advance is redistributed equally, and financial history is kept.')) return;
  const reason = prompt('Reason for removing this room (optional):', 'Removed from group');
  if (reason === null) return;
  try {
    const res = await api(`/groups/${groupId}/rooms/${roomReservationId}/remove`, { method: 'POST', body: JSON.stringify({ reason }) });
    alert(res.message || 'Room removed from group.');
    loadGroupsData();
    loadDashboardData();
  } catch (err) {
    alert(err.message);
  }
}

// ---------- Group advance bill + WhatsApp share ----------
async function downloadGroupBill(groupId) {
  await downloadAuthorizedFile(`/groups/${groupId}/bill/pdf`, 'group-advance-bill.pdf');
}

async function whatsappGroupBill(groupId) {
  try {
    const share = await api(`/groups/${groupId}/whatsapp`);
    if (!confirm(`Send this group bill to ${share.phone} on WhatsApp?\n\nThe PDF downloads first — attach it in the WhatsApp chat that opens.`)) return;
    await downloadGroupBill(groupId);
    window.open(share.url, '_blank', 'noopener');
  } catch (err) {
    alert(err.message);
  }
}

// The advance bill is offered as soon as the group is created, so the desk can
// print or send it without searching for the group again.
function offerGroupAdvanceInvoice(groupId, details) {
  if (!groupId) return;
  const overlay = document.createElement('div');
  overlay.className = 'fixed inset-0 z-[120] flex items-center justify-center bg-black/60 p-4';
  overlay.innerHTML = `
    <div class="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-6 space-y-4">
      <h3 class="text-lg font-bold text-white">Group booking created</h3>
      <p class="text-xs text-slate-400 whitespace-pre-line" data-details></p>
      <p class="text-sm text-slate-300">Print or send the advance bill to the guest now?</p>
      <div class="flex flex-col gap-2">
        <button type="button" class="btn-primary w-full" data-action="pdf">Download advance bill PDF</button>
        <button type="button" class="btn-secondary w-full" data-action="whatsapp">Share on WhatsApp</button>
        <button type="button" class="text-xs text-slate-400 hover:text-white" data-action="close">Done</button>
      </div>
    </div>`;
  overlay.querySelector('[data-details]').textContent = details || '';
  const close = () => overlay.remove();
  overlay.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-action]');
    const action = button && button.dataset.action;
    if (!action || action === 'close') return close();
    if (action === 'pdf') {
      try { await downloadGroupBill(groupId); } catch (err) { alert(err.message); }
      return;
    }
    close();
    await whatsappGroupBill(groupId);
  });
  document.body.appendChild(overlay);
}

// Cancel a whole group block and record the advance refund in one flow.
async function cancelGroupBooking(groupId) {
  try {
    const data = await api(`/groups/${groupId}`);
    openGroupCancelDialog(groupId, Number(data.group.deposit_amount) || 0, data.group.group_booking_number || '');
  } catch (err) {
    alert(err.message);
  }
}

function openGroupCancelDialog(groupId, deposit, bookingNumber) {
  const old = document.getElementById('group-cancel-overlay');
  if (old) old.remove();
  const amount = Number(deposit) || 0;
  const overlay = document.createElement('div');
  overlay.id = 'group-cancel-overlay';
  overlay.className = 'fixed inset-0 z-[130] flex items-center justify-center bg-black/70 p-3 overflow-y-auto';
  overlay.innerHTML = `
    <div class="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-5 space-y-3 text-xs">
      <h3 class="text-base font-black text-white">Cancel Group ${escapeHtml(bookingNumber || '')}</h3>
      <p class="text-[11px] text-slate-400">Every reserved room of this group will be cancelled. A group with a checked-in room cannot be cancelled as a whole.</p>
      <div><label class="input-label">Cancellation reason (optional)</label><input type="text" id="grp-cancel-reason" maxlength="500" class="input-field text-xs" placeholder="e.g. Event postponed"></div>
      <div class="p-3 bg-slate-800/50 border border-slate-700 rounded-xl space-y-2">
        <label class="flex items-center gap-2 text-[11px] text-slate-300">
          <input type="checkbox" id="grp-cancel-refund" ${amount > 0 ? 'checked' : ''} class="rounded bg-slate-700 border-slate-600">
          <span>Record refund of the group advance</span>
        </label>
        <div class="grid grid-cols-2 gap-2">
          <div><label class="input-label">Refund amount (₹)</label><input type="number" id="grp-cancel-amount" min="0" step="0.01" value="${amount}" class="input-field text-xs py-1.5"></div>
          <div>
            <label class="input-label">Refund method</label>
            <select id="grp-cancel-method" class="input-field text-xs py-1.5">
              <option value="cash">Cash</option>
              <option value="upi">UPI</option>
              <option value="card">Card</option>
              <option value="bank_transfer">Bank transfer</option>
              <option value="cheque">Cheque</option>
            </select>
          </div>
        </div>
        <div><label class="input-label">Refund reference (optional)</label><input type="text" id="grp-cancel-ref" maxlength="120" class="input-field text-xs py-1.5" placeholder="UPI / cheque / bank reference"></div>
        <p class="text-[10px] text-slate-500">Advance received: ₹${amount.toFixed(2)}. The refund gets a credit-note receipt in the payment ledger.</p>
      </div>
      <div class="flex justify-end gap-2 pt-2 border-t border-slate-800">
        <button type="button" onclick="document.getElementById('group-cancel-overlay').remove()" class="btn-secondary text-xs">Keep Group</button>
        <button type="button" onclick="submitGroupCancel('${groupId}')" class="px-3 py-2 bg-rose-600 hover:bg-rose-500 text-white rounded-lg text-xs font-bold">Cancel Group</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
}

async function submitGroupCancel(groupId) {
  const reason = ((document.getElementById('grp-cancel-reason') || {}).value || '').trim();
  const recordRefund = Boolean((document.getElementById('grp-cancel-refund') || {}).checked);
  const refundAmount = Number((document.getElementById('grp-cancel-amount') || {}).value) || 0;
  const refundMethod = (document.getElementById('grp-cancel-method') || {}).value || 'cash';
  const transactionRef = ((document.getElementById('grp-cancel-ref') || {}).value || '').trim();
  if (!confirm(recordRefund && refundAmount > 0
    ? `Cancel this group and record a refund of ₹${refundAmount.toFixed(2)} by ${refundMethod.toUpperCase()}?`
    : 'Cancel this group booking without recording a refund now?')) return;
  try {
    const res = await api(`/groups/${groupId}/cancel`, {
      method: 'POST',
      body: JSON.stringify({
        reason,
        record_refund: recordRefund,
        refund_amount: refundAmount,
        refund_method: refundMethod,
        transaction_ref: transactionRef || null
      })
    });
    alert(res.message);
    const overlay = document.getElementById('group-cancel-overlay');
    if (overlay) overlay.remove();
    loadGroupsData();
    loadDashboardData();
  } catch (err) {
    alert(err.message);
  }
}

// =========================================================
// 4. RESERVATIONS
// =========================================================
let reservationSourceTab = 'all';
let reservationStatusTab = 'all';

function setReservationSourceTab(tab) {
  reservationSourceTab = ['all', 'website', 'otc'].includes(tab) ? tab : 'all';
  for (const name of ['all', 'website', 'otc']) {
    const btn = document.getElementById(`res-tab-${name}`);
    if (!btn) continue;
    btn.className = name === reservationSourceTab ? 'btn-primary text-xs' : 'btn-secondary text-xs';
  }
  loadReservationsData();
}

function setReservationStatusTab(tab) {
  reservationStatusTab = ['all', 'checked_in', 'checked_out'].includes(tab) ? tab : 'all';
  for (const name of ['all', 'checked_in', 'checked_out']) {
    const btn = document.getElementById(`res-status-${name}`);
    if (!btn) continue;
    btn.className = name === reservationStatusTab ? 'btn-primary text-xs' : 'btn-secondary text-xs';
  }
  loadReservationsData();
}

async function loadReservationsData() {
  try {
    const data = await api('/reservations');
    const allReservations = data.reservations || [];
    const otaSources = ['makemytrip', 'goibibo', 'booking_com', 'agoda', 'expedia', 'other_ota'];
    const isWebsiteBooking = r => r.booking_source === 'website' || Boolean(r.website_reference);
    // OTC is its own explicit booking source. Direct bookings must not appear
    // in the OTC tab or get an OTC badge by default.
    const isOtcBooking = r => !isWebsiteBooking(r) && String(r.booking_source || '').toLowerCase() === 'otc';
    const isCheckedIn = r => r.status === 'checked_in' || r.stay_status === 'checked_in';
    const isCheckedOut = r => r.status === 'checked_out' || r.stay_status === 'checked_out';
    const reservations = allReservations.filter(r => {
      if (reservationSourceTab === 'website' && !isWebsiteBooking(r)) return false;
      if (reservationSourceTab === 'otc' && !isOtcBooking(r)) return false;
      if (reservationStatusTab === 'checked_in') return isCheckedIn(r);
      if (reservationStatusTab === 'checked_out') return isCheckedOut(r);
      return true;
    });
    const allBtn = document.getElementById('res-tab-all');
    const websiteBtn = document.getElementById('res-tab-website');
    const otcBtn = document.getElementById('res-tab-otc');
    if (allBtn) allBtn.textContent = `All Bookings (${allReservations.length})`;
    if (websiteBtn) websiteBtn.textContent = `Website Bookings (${allReservations.filter(isWebsiteBooking).length})`;
    if (otcBtn) otcBtn.textContent = `OTC Bookings (${allReservations.filter(isOtcBooking).length})`;
    const statusAllBtn = document.getElementById('res-status-all');
    const statusInBtn = document.getElementById('res-status-checked_in');
    const statusOutBtn = document.getElementById('res-status-checked_out');
    if (statusAllBtn) statusAllBtn.textContent = `All (${allReservations.length})`;
    if (statusInBtn) statusInBtn.textContent = `Checked In (${allReservations.filter(isCheckedIn).length})`;
    if (statusOutBtn) statusOutBtn.textContent = `Checked Out (${allReservations.filter(isCheckedOut).length})`;
    const tbody = document.getElementById('tbody-reservations');
    tbody.innerHTML = '';

    if (!reservations.length) {
      tbody.innerHTML = `<tr><td colspan="8" class="text-center py-6 text-slate-500">No reservations in this tab.</td></tr>`;
      return;
    }

    reservations.forEach(r => {
      const isWebsiteRow = isWebsiteBooking(r);
      const isOtcRow = isOtcBooking(r);
      const tr = document.createElement('tr');
      tr.className = 'hover:bg-slate-800/40';
      // A checked-out booking is settled through its folio, not its advance. Once
      // a final invoice exists, the invoice's paid/balance figures are the truth;
      // otherwise the booking's own advance is all we know about.
      const hasFinalInvoice = Boolean(r.final_invoice_number);
      const invoiceBalance = Number(r.final_invoice_balance || 0);
      const balance = hasFinalInvoice
        ? invoiceBalance
        : Number(r.total_amount || 0) - Number(r.deposit_paid || 0);
      const paidShown = hasFinalInvoice
        ? Number(r.final_invoice_paid || 0)
        : Number(r.deposit_paid || 0);
      const paymentLabel = hasFinalInvoice
        ? (invoiceBalance <= 0.004 ? 'paid in full' : 'partially paid')
        : String(r.payment_status || 'unpaid').replace(/_/g, ' ');
      const nights = Math.max(1, Math.round(
        (new Date(`${String(r.check_out_date).slice(0, 10)}T00:00:00Z`) -
         new Date(`${String(r.check_in_date).slice(0, 10)}T00:00:00Z`)) / 86400000
      ) || 1);
      let listSnap = {};
      try { listSnap = JSON.parse(r.tax_snapshot || '{}') || {}; } catch (err) { listSnap = {}; }
      const listLoyalty = Number(listSnap.loyalty_discount || 0);
      tr.innerHTML = `
        <td class="px-4 py-3 font-mono text-indigo-400 font-bold">${escapeHtml(r.booking_reference)}${isWebsiteRow ? `<div class="mt-1"><span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-sky-500/15 text-sky-300 border border-sky-500/30" title="Created by the hotel booking website">${escapeHtml(r.website_integration_name ? `Website · ${r.website_integration_name}` : 'ONLINE WEBSITE BOOKING')}</span></div>` : (isOtcRow ? `<div class="mt-1"><span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-indigo-500/15 text-indigo-300 border border-indigo-500/30" title="Over-the-counter booking">OTC</span></div>` : '')}</td>
        <td class="px-4 py-3 font-medium text-white">${escapeHtml(r.guest_name)}<div class="text-[10px] text-slate-400">${escapeHtml(r.guest_phone)}</div></td>
        <td class="px-4 py-3 text-slate-300">${escapeHtml(r.room_type_name)} ${Number(r.room_count || 1) > 1 ? `<span class="text-sky-300">× ${Number(r.room_count)} rooms</span>${(r.room_numbers || r.room_number) ? `<span class="text-[10px] text-slate-400"> (#${escapeHtml(r.room_numbers || r.room_number)})</span>` : ''}` : ((r.room_numbers || r.room_number) ? `(#${escapeHtml(r.room_numbers || r.room_number)})` : '')}<div class="text-[10px] text-slate-500">${r.website_reference ? `Website ref: ${escapeHtml(r.website_reference)}` : ''}</div></td>
        <td class="px-4 py-3 text-slate-400">${r.check_in_date} to ${r.check_out_date}
          <div class="text-[10px] text-slate-500">${nights} night(s)</div>
        </td>
        <td class="px-4 py-3 font-mono">₹${Number(r.rate_per_night).toLocaleString()}
          <div class="text-[10px] text-slate-500">Total ₹${Number(r.total_amount || 0).toLocaleString()}</div>
          ${listLoyalty > 0 ? `<div class="text-[10px] text-emerald-300">Discount −₹${listLoyalty.toLocaleString()}</div>` : ''}
        </td>
        <td class="px-4 py-3 font-mono text-emerald-400">₹${paidShown.toLocaleString()}
          <div class="text-[10px] text-slate-400">${hasFinalInvoice ? 'Paid (invoice)' : 'Advance paid'}</div>
          <div class="text-[10px] font-sans ${balance > 0 ? 'text-amber-400' : 'text-emerald-400'}">Bal ₹${balance.toLocaleString()}</div>
        </td>
        <td class="px-4 py-3">
          <span class="px-2 py-0.5 text-[10px] font-bold rounded uppercase ${getReservationStatusBadge(r.status)}" title="Payment: ${r.payment_status || 'unpaid'}">
            ${String(r.status).replace(/_/g, ' ')}
          </span>
          <div class="text-[10px] text-slate-500 mt-1">${paymentLabel}</div>
          ${r.final_invoice_number ? `<div class="text-[10px] text-emerald-300 mt-1 font-mono">${r.final_invoice_number}</div>` : ''}
          ${r.without_gst_auto_delete && r.auto_delete_at ? `<div class="text-[10px] text-amber-300 mt-1" title="Without GST records stay for 20 minutes after checkout">Without GST · auto-delete at ${escapeHtml(formatNexuzyDateTime(r.auto_delete_at, { year: undefined, month: undefined, day: undefined, second: undefined }))}</div>` : ''}
        </td>
        <td class="px-4 py-3 text-center space-x-1 whitespace-nowrap">
          ${canEditBookings() && !['checked_in', 'checked_out', 'cancelled', 'no_show'].includes(r.status)
            ? `<button onclick="openEditBooking('reservation', '${r.id}')" class="px-2 py-1 bg-indigo-600/20 hover:bg-indigo-600 text-indigo-300 hover:text-white rounded text-[11px] font-semibold border border-indigo-500/30">Edit</button>`
            : ''}
          <button onclick="openReservationManage('${r.id}')" class="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-indigo-300 rounded text-[11px] font-semibold border border-slate-700">Manage</button>
          <button onclick="downloadReservationBill('${r.id}')" title="${r.final_invoice_number ? `Final checkout invoice ${r.final_invoice_number}` : (r.stay_status === 'checked_out' ? 'Complete checkout bill for this stay' : 'Advance booking bill')}" class="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-emerald-300 rounded text-[11px] font-semibold border border-slate-700">${r.final_invoice_number || r.stay_status === 'checked_out' ? 'Final Bill' : 'Bill'}</button>
          <button onclick="whatsappReservationBill('${r.id}')" class="px-2 py-1 bg-emerald-600/20 hover:bg-emerald-600 text-emerald-300 hover:text-white rounded text-[11px] font-semibold border border-emerald-500/30">WhatsApp</button>
          ${r.status === 'confirmed'
            ? `<button onclick="handleCheckInReservation('${r.id}')" class="px-2 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded text-[11px] font-semibold">Check-In</button>`
            : ''}
        </td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error('Error loading reservations:', err);
  }
  loadOtaBookings();
}

function getReservationStatusBadge(status) {
  if (status === 'confirmed') return 'bg-amber-500/20 text-amber-300';
  if (status === 'awaiting_advance') return 'bg-rose-500/20 text-rose-300';
  if (status === 'partially_paid' || status === 'fully_prepaid') return 'bg-indigo-500/20 text-indigo-300';
  if (status === 'checked_in') return 'bg-emerald-500/20 text-emerald-300';
  if (status === 'cancelled' || status === 'no_show') return 'bg-slate-800 text-slate-400';
  return 'bg-slate-800 text-slate-400';
}

async function handleCancelReservation(id) {
  const reason = prompt('Cancellation reason:', 'Guest requested cancellation');
  if (!reason) return;
  const refundStr = prompt('Refund amount from advance (₹, 0 for none):', '0');
  if (refundStr === null) return;
  if (!confirm('Cancel this booking? This is recorded in the audit trail.')) return;
  try {
    await api(`/reservations/${id}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason, refund_amount: Number(refundStr) || 0 })
    });
    alert('Reservation cancelled');
    loadReservationsData();
    const manage = document.getElementById('modal-reservation-manage');
    if (!manage.classList.contains('hidden')) openReservationManage(id);
  } catch (err) {
    alert(err.message);
  }
}

// =========================================================
// 5. ROOMS & HOUSEKEEPING
// =========================================================
// ---------- Booking bill PDF + WhatsApp share ----------
async function downloadReservationBill(reservationId) {
  await downloadAuthorizedFile(`/reservations/${reservationId}/bill/pdf`, 'booking-bill.pdf');
}

async function whatsappReservationBill(reservationId) {
  try {
    const share = await api(`/reservations/${reservationId}/whatsapp`);
    if (!confirm(`Send this booking bill to ${share.phone} on WhatsApp?\n\nThe PDF downloads first — attach it in the WhatsApp chat that opens.`)) return;
    await downloadAuthorizedFile(`/reservations/${reservationId}/bill/pdf`, 'booking-bill.pdf');
    window.open(share.url, '_blank', 'noopener');
  } catch (err) {
    alert(err.message);
  }
}

// The advance invoice is offered as soon as a booking is created, so the desk
// never has to find the booking again to print or share the paper.
function offerAdvanceInvoice(reservationId, details) {
  if (!reservationId) return;
  const overlay = document.createElement('div');
  overlay.className = 'fixed inset-0 z-[120] flex items-center justify-center bg-black/60 p-4';
  overlay.innerHTML = `
    <div class="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-6 space-y-4">
      <h3 class="text-lg font-bold text-white">Advance booking created</h3>
      <p class="text-xs text-slate-400 whitespace-pre-line" data-details></p>
      <p class="text-sm text-slate-300">Generate the advance invoice now?</p>
      <div class="flex flex-col gap-2">
        <button type="button" class="btn-primary w-full" data-action="pdf">Download advance invoice PDF</button>
        <button type="button" class="btn-secondary w-full" data-action="whatsapp">Share on WhatsApp</button>
        <button type="button" class="text-xs text-slate-400 hover:text-white" data-action="close">Done</button>
      </div>
    </div>`;
  overlay.querySelector('[data-details]').textContent = details || '';
  const close = () => overlay.remove();
  overlay.addEventListener('click', async (event) => {
    const action = event.target.closest('[data-action]') && event.target.closest('[data-action]').dataset.action;
    if (!action || action === 'close') return close();
    if (action === 'pdf') {
      try { await downloadReservationBill(reservationId); } catch (err) { alert(err.message); }
      return;
    }
    close();
    await whatsappReservationBill(reservationId);
  });
  document.body.appendChild(overlay);
}

async function whatsappStayBill(stayId) {
  try {
    const share = await api(`/stays/${stayId}/whatsapp`);
    if (!confirm(`Send this checkout bill to ${share.phone} on WhatsApp?\n\nOpen the guest's check-out bill to download the PDF and attach it in the chat.`)) return;
    window.open(share.url, '_blank', 'noopener');
  } catch (err) {
    alert(err.message);
  }
}

async function whatsappStayBillPdf(stayId, folioId, invoiceExists) {
  try {
    const share = await api(`/stays/${stayId}/whatsapp`);
    if (!invoiceExists) {
      if (!confirm('Generate the final GST invoice first, then share its PDF on WhatsApp?')) return;
      await api(`/stays/${stayId}/invoice`, { method: 'POST', body: '{}' });
    }
    const token = localStorage.getItem('nexuzy_token');
    const response = await fetch(`${API_BASE}/folios/${folioId}/invoice/pdf`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {}
    });
    if (!response.ok) {
      let message = 'Unable to download the invoice PDF.';
      try { const data = await response.json(); if (data.error) message = data.error; } catch (err) { /* non-JSON error */ }
      throw new Error(message);
    }
    const blob = await response.blob();
    const filename = `checkout-bill-${new Date().toISOString().slice(0, 10)}.pdf`;
    const file = new File([blob], filename, { type: 'application/pdf' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], text: share.message });
        if (typeof openCheckoutPreview === 'function' && checkoutPreviewState) {
          openCheckoutPreview(checkoutPreviewState.stayId);
        }
        return;
      } catch (err) {
        if (err.name === 'AbortError') return;
      }
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    window.open(share.url, '_blank', 'noopener');
    alert(`PDF downloaded as ${filename}. Attach it in the WhatsApp chat that opened for ${share.phone}.`);
    if (typeof openCheckoutPreview === 'function' && checkoutPreviewState) {
      openCheckoutPreview(checkoutPreviewState.stayId);
    }
  } catch (err) {
    alert(err.message);
  }
}

async function extendReservation(reservationId) {
  const nightsStr = prompt('Extend this booking by how many nights?', '1');
  if (nightsStr === null) return;
  const nights = Number(nightsStr);
  if (!Number.isInteger(nights) || nights < 1) return alert('Enter a whole number of nights.');
  try {
    const res = await api(`/reservations/${reservationId}/extend`, {
      method: 'POST',
      body: JSON.stringify({ nights })
    });
    alert(`${res.message}\nExtra charges: ${money(res.price_difference)}` +
      (res.confirmation_document ? `\nRevised confirmation: ${res.confirmation_document.document_number}` : ''));
    loadReservationsData();
    if (typeof managedReservationId !== 'undefined' && managedReservationId === reservationId) {
      openReservationManage(reservationId);
    }
  } catch (err) {
    alert(err.message);
  }
}

async function extendStay(stayId) {
  const nightsStr = prompt('Extend this stay by how many nights?', '1');
  if (nightsStr === null) return;
  const nights = Number(nightsStr);
  if (!Number.isInteger(nights) || nights < 1) return alert('Enter a whole number of nights.');
  try {
    const res = await api(`/stays/${stayId}/extend`, {
      method: 'POST',
      body: JSON.stringify({ nights })
    });
    alert(`${res.message}\nAdditional room charges: ${money(res.extra_room_charges)}`);
    loadFrontDeskData();
  } catch (err) {
    alert(err.message);
  }
}

// =========================================================
// HOTEL EXPENSES
// =========================================================
async function loadExpensesData() {
  try {
    const dateInput = document.getElementById('expense-date');
    if (dateInput && !dateInput.value) dateInput.value = new Date().toISOString().slice(0, 10);

    const from = document.getElementById('expense-filter-from')?.value || '';
    const to = document.getElementById('expense-filter-to')?.value || '';
    const query = new URLSearchParams();
    if (from) query.set('from', from);
    if (to) query.set('to', to);

    const data = await api(`/expenses${query.toString() ? `?${query}` : ''}`);
    document.getElementById('expense-stat-total').textContent = money(data.totals.amount);
    document.getElementById('expense-stat-cash').textContent = money(data.totals.cash);
    document.getElementById('expense-stat-digital').textContent = money(data.totals.upi + data.totals.card + data.totals.bank);
    document.getElementById('expense-stat-count').textContent = data.count;

    const tbody = document.getElementById('tbody-expenses');
    if (!data.expenses.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="text-center py-6 text-slate-500">No expenses recorded for this period.</td></tr>';
      return;
    }
    tbody.innerHTML = data.expenses.map(e => `
      <tr class="hover:bg-slate-800/40 ${e.status === 'void' ? 'opacity-50' : ''}">
        <td class="px-3 py-2.5 font-mono text-slate-400">${e.expense_date}</td>
        <td class="px-3 py-2.5 uppercase text-[10px] font-bold text-indigo-300">${String(e.category).replace(/_/g, ' ')}</td>
        <td class="px-3 py-2.5 text-white">${e.description}${e.status === 'void' ? ' <span class="text-[9px] text-rose-300">VOID</span>' : ''}</td>
        <td class="px-3 py-2.5 text-slate-400">${e.vendor || '—'}</td>
        <td class="px-3 py-2.5 uppercase text-[10px] text-slate-400">${String(e.payment_mode).replace(/_/g, ' ')}</td>
        <td class="px-3 py-2.5 text-right font-mono font-bold text-rose-300">${money(e.amount)}</td>
        <td class="px-3 py-2.5 text-center">
          ${e.status === 'posted' ? `<button onclick="voidExpense('${e.id}')" class="text-[10px] text-rose-400 hover:underline">Void</button>` : '—'}
        </td>
      </tr>
    `).join('');
  } catch (err) {
    alert(err.message);
  }
}

async function handleExpenseSubmit(e) {
  e.preventDefault();
  const payload = {
    expense_date: document.getElementById('expense-date').value,
    category: document.getElementById('expense-category').value,
    description: document.getElementById('expense-description').value,
    amount: Number(document.getElementById('expense-amount').value),
    tax_amount: Number(document.getElementById('expense-tax').value) || 0,
    payment_mode: document.getElementById('expense-mode').value,
    vendor: document.getElementById('expense-vendor').value,
    paid_by: document.getElementById('expense-paid-by').value,
    reference: document.getElementById('expense-reference').value,
    notes: document.getElementById('expense-notes').value
  };
  try {
    const res = await api('/expenses', { method: 'POST', body: JSON.stringify(payload) });
    alert(res.message);
    e.target.reset();
    document.getElementById('expense-date').value = new Date().toISOString().slice(0, 10);
    loadExpensesData();
  } catch (err) {
    alert(err.message);
  }
}

async function voidExpense(expenseId) {
  const reason = prompt('Reason for voiding this expense:');
  if (!reason) return;
  try {
    const res = await api(`/expenses/${expenseId}/void`, {
      method: 'POST',
      body: JSON.stringify({ reason })
    });
    alert(res.message);
    loadExpensesData();
  } catch (err) {
    alert(err.message);
  }
}

async function loadRoomsHousekeepingData() {
  try {
    // Maintenance sees only its own ticket queue; the cleaning board belongs to
    // housekeeping and reception.
    const canSeeHk = canDo('housekeeping_board');
    const hkData = canSeeHk ? await api('/housekeeping/tasks') : { tasks: [] };
    const hkContainer = document.getElementById('housekeeping-tasks-list');
    if (hkContainer) {
    hkContainer.innerHTML = '';

    // Cleaned-and-inspected work is done: it must leave the pending list.
    const openTasks = (hkData.tasks || []).filter(t => !['inspected', 'ready'].includes(t.status));

    if (!openTasks.length) {
      hkContainer.innerHTML = `<div class="text-slate-500 text-xs py-4">No pending housekeeping tasks.</div>`;
    } else {
      openTasks.forEach(t => {
        const item = document.createElement('div');
        item.className = 'p-3 bg-slate-800/60 border border-slate-800 rounded-xl flex items-center justify-between';
        item.innerHTML = `
          <div>
            <div class="flex items-center space-x-2">
              <span class="text-sm font-black text-white">Room #${t.room_number}</span>
              <span class="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-700 text-slate-300 uppercase">${t.task_type.replace('_', ' ')}</span>
              <span class="text-[10px] font-bold px-1.5 py-0.5 rounded uppercase ${t.priority === 'urgent' ? 'bg-rose-500/20 text-rose-300' : 'bg-slate-700 text-slate-300'}">${t.priority}</span>
            </div>
            <p class="text-xs text-slate-400 mt-1">${t.notes || 'Routine cleaning required'}</p>
          </div>
          <div class="flex items-center space-x-2">
            <select onchange="updateHkTaskStatus('${t.id}', this.value)" class="px-2 py-1 bg-slate-900 border border-slate-700 rounded-lg text-xs text-white">
              <option value="dirty" ${t.status === 'dirty' ? 'selected' : ''}>Dirty</option>
              <option value="cleaning" ${t.status === 'cleaning' ? 'selected' : ''}>Cleaning</option>
              <option value="cleaned" ${t.status === 'cleaned' ? 'selected' : ''}>Cleaned</option>
              <option value="inspected" ${t.status === 'inspected' ? 'selected' : ''}>Inspected Ready</option>
            </select>
          </div>
        `;
        hkContainer.appendChild(item);
      });
    }
    }

    const maintData = await api('/maintenance/tickets');
    const maintContainer = document.getElementById('maintenance-tickets-list');
    maintContainer.innerHTML = '';

    // Completed work leaves the active queue. Keeping it here made a finished
    // ticket look like an open fault and hid the real active list.
    const activeTickets = (maintData.tickets || []).filter(t => t.status !== 'completed');

    if (!activeTickets.length) {
      maintContainer.innerHTML = `<div class="text-slate-500 text-xs py-4">No active maintenance tickets.</div>`;
    } else {
      activeTickets.forEach(m => {
        const item = document.createElement('div');
        item.className = 'p-3 bg-slate-800/60 border border-slate-800 rounded-xl space-y-1';
        const canResolve = canDo('resolve_maintenance');
        const statusOptions = canResolve
          ? `<select onchange="updateMaintenanceStatus('${m.id}', this.value)" class="px-2 py-1 bg-slate-900 border border-slate-700 rounded-lg text-[11px] text-white">
              <option value="open" ${m.status === 'open' ? 'selected' : ''}>Open</option>
              <option value="in_progress" ${m.status === 'in_progress' ? 'selected' : ''}>In Progress</option>
              <option value="waiting_parts" ${m.status === 'waiting_parts' ? 'selected' : ''}>Waiting Parts</option>
              <option value="completed" ${m.status === 'completed' ? 'selected' : ''}>Completed</option>
            </select>`
          : `<span class="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-700 text-slate-300 uppercase">${kitchenText(String(m.status).replace(/_/g, ' '))}</span>`;
        item.innerHTML = `
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-bold text-white">${kitchenText(m.title)}</span>
            ${statusOptions}
          </div>
          <p class="text-[11px] text-slate-400">${kitchenText(m.description || '')}</p>
          <div class="flex flex-wrap gap-2 text-[10px] text-slate-500 pt-1">
            <span>Room ${kitchenText(m.room_number || 'General')}</span>
            <span class="uppercase">${kitchenText(m.category || 'general')}</span>
            <span class="uppercase ${m.priority === 'urgent' ? 'text-rose-300' : ''}">${kitchenText(m.priority || 'medium')}</span>
            ${m.assigned_to_name ? `<span>Assigned: ${kitchenText(m.assigned_to_name)}</span>` : ''}
          </div>
        `;
        maintContainer.appendChild(item);
      });
    }
  } catch (err) {
    console.error('Error loading rooms & hk:', err);
  }
}

async function updateHkTaskStatus(taskId, newStatus) {
  try {
    await api(`/housekeeping/tasks/${taskId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: newStatus })
    });
    loadRoomsHousekeepingData();
    loadDashboardData();
  } catch (err) {
    alert(err.message);
  }
}

async function updateMaintenanceStatus(ticketId, status) {
  let notes;
  if (status === 'completed') {
    notes = prompt('Resolution notes (optional):') || null;
  }
  try {
    await api(`/maintenance/tickets/${ticketId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status, resolution_notes: notes || null })
    });
    loadRoomsHousekeepingData();
  } catch (err) {
    alert(err.message);
    loadRoomsHousekeepingData();
  }
}

async function resolveMaintenanceTicket(ticketId) {
  return updateMaintenanceStatus(ticketId, 'completed');
}

// Raise a maintenance ticket from any role that is allowed to report a fault.
// This lived only as a dead button before, so maintenance staff had no way in.
async function openNewMaintenanceModal() {
  if (!canDo('raise_maintenance')) {
    alert('Your role cannot raise maintenance tickets. Ask reception or a manager.');
    return;
  }
  try {
    const rooms = (await api('/rooms')).rooms || [];
    const select = document.getElementById('maint-room');
    select.innerHTML = '<option value="">General (not room-specific)</option>' +
      rooms.map(r => `<option value="${r.id}">Room ${kitchenText(r.room_number)}${r.floor ? ` · ${kitchenText(r.floor)}` : ''}</option>`).join('');
    document.getElementById('maint-title').value = '';
    document.getElementById('maint-description').value = '';
    document.getElementById('maint-category').value = 'general';
    document.getElementById('maint-priority').value = 'medium';
    document.getElementById('maint-blocks-room').checked = true;
    openModal('modal-maintenance');
  } catch (err) {
    alert(err.message);
  }
}

async function handleMaintenanceSubmit(event) {
  event.preventDefault();
  const roomId = document.getElementById('maint-room').value || null;
  const payload = {
    room_id: roomId,
    title: document.getElementById('maint-title').value.trim(),
    description: document.getElementById('maint-description').value.trim() || null,
    category: document.getElementById('maint-category').value,
    priority: document.getElementById('maint-priority').value,
    // A blocking ticket takes the room out of sale until it is resolved.
    blocks_room: roomId ? document.getElementById('maint-blocks-room').checked : false
  };
  if (!payload.title) {
    alert('Enter a short title for the maintenance issue.');
    return;
  }
  try {
    const res = await api('/maintenance/tickets', { method: 'POST', body: JSON.stringify(payload) });
    closeModal('modal-maintenance');
    alert(res.message || 'Maintenance ticket raised');
    loadRoomsHousekeepingData();
    if (canAccessTab('dashboard')) loadDashboardData();
  } catch (err) {
    alert(err.message);
  }
}

// =========================================================
// 6. RESTAURANT POS & KDS
// =========================================================
async function loadRestaurantPosData() {
  // Kitchen and waiter tablets open straight on the KDS. They do not need the
  // POS menu, table map or in-house room list, so those requests are skipped.
  if (!canDo('pos_order')) {
    setPosSubTab(canDo('kds') ? 'kds' : 'bookings');
    return;
  }
  try {
    // Tables, menu and in-house rooms fill one screen; fetch the three together.
    const [tablesRes, menuRes, staysRes] = await Promise.all([
      api('/restaurant/tables'),
      api('/restaurant/menu'),
      api('/stays/in-house')
    ]);
    renderPosTables(tablesRes.tables);

    posCategories = menuRes.categories;
    posMenuItems = menuRes.items;
    renderPosCategories(posCategories);
    renderPosMenuGrid(posMenuItems);

    const roomSelect = document.getElementById('pos-room-select');
    roomSelect.innerHTML = '<option value="">-- Select Occupied Room --</option>';
    staysRes.stays.forEach(s => {
      const opt = document.createElement('option');
      opt.value = s.room_id;
      opt.textContent = `Room ${s.room_number} - ${s.guest_name}`;
      roomSelect.appendChild(opt);
    });

    renderPosCart();
  } catch (err) {
    console.error('Error loading POS:', err);
  }
}

function renderPosTables(tables) {
  const container = document.getElementById('pos-tables-grid');
  container.innerHTML = '';

  if (!tables.length) {
    container.innerHTML = `
      <div class="col-span-full p-4 text-center text-slate-400 text-xs border border-dashed border-slate-700 rounded-xl">
        No restaurant tables yet.
        <button type="button" onclick="openRestaurantTableManager()" class="ml-1 text-indigo-400 hover:underline font-semibold">Add tables</button>
      </div>`;
    return;
  }

  tables.forEach(t => {
    const isSelected = selectedTableId === t.id && posOrderType === 'dine_in';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `p-2 rounded-xl border text-center transition ${isSelected ? 'bg-indigo-600 border-indigo-500 text-white shadow-md' : t.status === 'occupied' ? 'bg-amber-950/40 border-amber-500/50 text-amber-300' : 'bg-slate-800/80 border-slate-700 text-slate-300 hover:bg-slate-700'}`;
    btn.innerHTML = `
      <div class="font-black text-sm">${t.table_number}</div>
      <div class="text-[10px] uppercase font-semibold mt-0.5">${t.status}</div>
    `;
    btn.onclick = () => {
      selectOrderType('dine_in');
      selectedTableId = t.id;
      renderPosTables(tables);
      document.getElementById('cart-order-type-badge').textContent = `Dine-In: ${t.table_number}`;
    };
    container.appendChild(btn);
  });
}

function selectOrderType(type) {
  posOrderType = type;
  document.getElementById('btn-type-dinein').className = type === 'dine_in' ? 'px-2.5 py-1 text-xs rounded-lg bg-indigo-600 text-white font-medium' : 'px-2.5 py-1 text-xs rounded-lg bg-slate-800 text-slate-300 font-medium';
  document.getElementById('btn-type-takeaway').className = type === 'takeaway' ? 'px-2.5 py-1 text-xs rounded-lg bg-indigo-600 text-white font-medium' : 'px-2.5 py-1 text-xs rounded-lg bg-slate-800 text-slate-300 font-medium';
  document.getElementById('btn-type-roomservice').className = type === 'room_service' ? 'px-2.5 py-1 text-xs rounded-lg bg-indigo-600 text-white font-medium' : 'px-2.5 py-1 text-xs rounded-lg bg-slate-800 text-slate-300 font-medium';

  const roomSelectContainer = document.getElementById('pos-room-selector-container');
  if (type === 'room_service') {
    roomSelectContainer.classList.remove('hidden');
    document.getElementById('cart-order-type-badge').textContent = 'Room Service';
  } else if (type === 'takeaway') {
    roomSelectContainer.classList.add('hidden');
    document.getElementById('cart-order-type-badge').textContent = 'Takeaway Order';
  } else {
    roomSelectContainer.classList.add('hidden');
    document.getElementById('cart-order-type-badge').textContent = 'Dine-In Table';
  }
}

function renderPosCategories(categories) {
  const container = document.getElementById('pos-category-pills');
  container.innerHTML = '<button onclick="filterMenuByCategory(\'all\')" class="px-3 py-1 bg-indigo-600 text-white rounded-lg text-xs font-semibold">All Items</button>';

  categories.forEach(c => {
    const btn = document.createElement('button');
    btn.className = 'px-3 py-1 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg text-xs font-medium border border-slate-700';
    btn.textContent = c.name;
    btn.onclick = () => filterMenuByCategory(c.id);
    container.appendChild(btn);
  });
}

function filterMenuByCategory(catId) {
  if (catId === 'all') {
    renderPosMenuGrid(posMenuItems);
  } else {
    const filtered = posMenuItems.filter(i => i.category_id === catId);
    renderPosMenuGrid(filtered);
  }
}

function renderPosMenuGrid(items) {
  const container = document.getElementById('pos-menu-grid');
  container.innerHTML = '';

  items.forEach(it => {
    const card = document.createElement('div');
    card.className = 'p-3 bg-slate-800/60 border border-slate-700 rounded-xl flex flex-col justify-between hover:border-indigo-500 transition cursor-pointer';
    card.innerHTML = `
      <div>
        <div class="flex items-center justify-between">
          <span class="text-xs font-bold text-white">${it.name}</span>
          <span class="text-[10px] px-1 rounded ${it.is_veg ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/20 text-rose-300'} font-bold">
            ${it.is_veg ? 'VEG' : 'NON-VEG'}
          </span>
        </div>
        <p class="text-[11px] text-slate-400 mt-1 line-clamp-2">${it.description || ''}</p>
      </div>
      <div class="flex items-center justify-between mt-3 pt-2 border-t border-slate-700">
        <span class="text-sm font-mono font-bold text-emerald-400">₹${it.price}</span>
        <button type="button" onclick="addToPosCart('${it.id}')" class="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-500 text-white rounded text-xs font-semibold">
          + Add
        </button>
      </div>
    `;
    container.appendChild(card);
  });
}

function addToPosCart(itemId) {
  const item = posMenuItems.find(i => i.id === itemId);
  if (!item) return;

  const existing = posCart.find(c => c.menuItemId === itemId);
  if (existing) {
    existing.qty++;
  } else {
    posCart.push({
      menuItemId: item.id,
      name: item.name,
      price: item.price,
      qty: 1,
      taxRate: item.tax_rate || 5.0
    });
  }
  renderPosCart();
}

function updateCartQty(index, delta) {
  posCart[index].qty += delta;
  if (posCart[index].qty <= 0) {
    posCart.splice(index, 1);
  }
  renderPosCart();
}

function clearPosCart() {
  posCart = [];
  renderPosCart();
}

function renderPosCart() {
  const container = document.getElementById('pos-cart-items');
  container.innerHTML = '';

  if (!posCart.length) {
    container.innerHTML = `<div class="text-center py-8 text-slate-500 text-xs">No items selected yet. Click menu items to add.</div>`;
    document.getElementById('pos-cart-subtotal').textContent = '₹0.00';
    document.getElementById('pos-cart-tax').textContent = '₹0.00';
    document.getElementById('pos-cart-total').textContent = '₹0.00';
    return;
  }

  let subtotal = 0;
  let tax = 0;

  posCart.forEach((it, idx) => {
    const lineSub = it.price * it.qty;
    const lineTax = Math.round(lineSub * (it.taxRate / 100) * 100) / 100;
    subtotal += lineSub;
    tax += lineTax;

    const div = document.createElement('div');
    div.className = 'py-2 flex items-center justify-between text-xs';
    div.innerHTML = `
      <div class="flex-1 pr-2">
        <div class="font-medium text-white">${it.name}</div>
        <div class="text-[10px] text-slate-400 font-mono">₹${it.price} each</div>
      </div>
      <div class="flex items-center space-x-1.5">
        <button onclick="updateCartQty(${idx}, -1)" class="w-5 h-5 rounded bg-slate-800 text-slate-300 flex items-center justify-center font-bold hover:bg-slate-700">-</button>
        <span class="w-6 text-center font-bold text-white font-mono">${it.qty}</span>
        <button onclick="updateCartQty(${idx}, 1)" class="w-5 h-5 rounded bg-slate-800 text-slate-300 flex items-center justify-center font-bold hover:bg-slate-700">+</button>
      </div>
      <div class="w-16 text-right font-mono font-bold text-white">
        ₹${lineSub}
      </div>
    `;
    container.appendChild(div);
  });

  const total = subtotal + tax;
  document.getElementById('pos-cart-subtotal').textContent = `₹${subtotal.toLocaleString()}`;
  document.getElementById('pos-cart-tax').textContent = `₹${tax.toLocaleString()}`;
  document.getElementById('pos-cart-total').textContent = `₹${total.toLocaleString()}`;
}

async function handleSendToKitchen() {
  if (!posCart.length) {
    alert('Please add items to cart before sending to kitchen.');
    return;
  }

  const roomId = document.getElementById('pos-room-select').value;
  if (posOrderType === 'room_service' && !roomId) {
    alert('Please select an occupied room for Room Service.');
    return;
  }

  try {
    const payload = {
      order_type: posOrderType,
      table_id: posOrderType === 'dine_in' ? selectedTableId : null,
      room_id: posOrderType === 'room_service' ? roomId : null,
      items: posCart.map(c => ({
        menu_item_id: c.menuItemId,
        item_name: c.name,
        quantity: c.qty,
        unit_price: c.price,
        tax_rate: c.taxRate
      }))
    };

    const res = await api('/restaurant/orders', { method: 'POST', body: JSON.stringify(payload) });
    activePosOrderId = res.orderId;

    await api(`/restaurant/orders/${res.orderId}/send-kitchen`, {
      method: 'POST',
      body: JSON.stringify({ station: 'kitchen', notes: 'KOT round' })
    });

    alert(`Order ${res.orderNumber} sent to Kitchen KDS!`);
    clearPosCart();
    loadRestaurantPosData();
    loadDashboardData();
  } catch (err) {
    alert(err.message);
  }
}

async function openSettleDirectModal() {
  const input = prompt('Payment mode for this restaurant bill:\ncash / upi / card / bank / netbanking', 'upi');
  if (!input) return;
  const aliases = { bank: 'bank_transfer', neft: 'bank_transfer', rtgs: 'bank_transfer', 'net banking': 'netbanking' };
  const method = aliases[input.trim().toLowerCase()] || input.trim().toLowerCase();
  if (!['cash', 'upi', 'card', 'bank_transfer', 'netbanking'].includes(method)) {
    return alert('Choose cash, upi, card, bank or netbanking.');
  }

  try {
    let orderIdToSettle = activePosOrderId;
    if (posCart.length) {
      const payload = {
        order_type: posOrderType,
        table_id: posOrderType === 'dine_in' ? selectedTableId : null,
        items: posCart.map(c => ({
          menu_item_id: c.menuItemId,
          item_name: c.name,
          quantity: c.qty,
          unit_price: c.price,
          tax_rate: c.taxRate
        }))
      };
      const res = await api('/restaurant/orders', { method: 'POST', body: JSON.stringify(payload) });
      orderIdToSettle = res.orderId;
    }

    const settleRes = await api(`/restaurant/orders/${orderIdToSettle}/settle`, {
      method: 'POST',
      body: JSON.stringify({ payment_method: method })
    });

    clearPosCart();
    loadRestaurantPosData();
    loadDashboardData();
    if (typeof showRestaurantBill === 'function' && settleRes.orderId) {
      await showRestaurantBill(settleRes.orderId);
    } else {
      alert(`Restaurant bill settled! Bill Number: ${settleRes.billNumber}`);
    }
  } catch (err) {
    alert(err.message);
  }
}

async function handlePostToRoom() {
  let roomId = document.getElementById('pos-room-select').value;
  if (!roomId) {
    const promptRoom = prompt('Enter room number (e.g. 101) to post charge:');
    if (!promptRoom) return;
    const rooms = (await api('/rooms')).rooms;
    const found = rooms.find(r => r.room_number === promptRoom.trim());
    if (!found) {
      alert(`Room ${promptRoom} not found.`);
      return;
    }
    roomId = found.id;
  }

  try {
    let orderIdToPost = activePosOrderId;
    if (posCart.length) {
      const payload = {
        order_type: 'room_service',
        room_id: roomId,
        items: posCart.map(c => ({
          menu_item_id: c.menuItemId,
          item_name: c.name,
          quantity: c.qty,
          unit_price: c.price,
          tax_rate: c.taxRate
        }))
      };
      const res = await api('/restaurant/orders', { method: 'POST', body: JSON.stringify(payload) });
      orderIdToPost = res.orderId;
    }

    const postRes = await api(`/restaurant/orders/${orderIdToPost}/post-to-room`, {
      method: 'POST',
      body: JSON.stringify({ room_id: roomId })
    });

    alert(postRes.message);
    clearPosCart();
    loadRestaurantPosData();
    loadDashboardData();
  } catch (err) {
    alert(err.message);
  }
}

function setPosSubTab(sub) {
  // Each role only reaches the restaurant sub-screens it owns.
  if (sub === 'pos' && !canDo('pos_order')) sub = canDo('kds') ? 'kds' : 'bookings';
  if (sub === 'bookings' && !canDo('table_bookings')) sub = canDo('pos_order') ? 'pos' : 'kds';
  if (sub === 'kds' && !canDo('kds')) sub = canDo('pos_order') ? 'pos' : 'bookings';

  const posBtn = document.getElementById('pos-btn-pos');
  const kdsBtn = document.getElementById('pos-btn-kds');
  const bookingsBtn = document.getElementById('pos-btn-bookings');
  // style.display survives the className rewrites below, class "hidden" does not.
  if (posBtn) posBtn.style.display = canDo('pos_order') ? '' : 'none';
  if (kdsBtn) kdsBtn.style.display = canDo('kds') ? '' : 'none';
  if (bookingsBtn) bookingsBtn.style.display = canDo('table_bookings') ? '' : 'none';

  const bookingsView = document.getElementById('subtab-bookings');
  if (bookingsView) {
    bookingsView.classList.toggle('hidden', sub !== 'bookings');
    const bookingsBtn = document.getElementById('pos-btn-bookings');
    if (bookingsBtn) {
      bookingsBtn.className = sub === 'bookings'
        ? 'px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold'
        : 'px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-xs font-semibold';
    }
  }
  if (sub === 'bookings') {
    document.getElementById('subtab-pos').classList.add('hidden');
    document.getElementById('subtab-kds').classList.add('hidden');
    document.getElementById('pos-btn-pos').className = 'px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-xs font-semibold';
    document.getElementById('pos-btn-kds').className = 'px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-xs font-semibold';
    loadRestaurantBookings();
    return;
  }
  if (sub === 'pos') {
    document.getElementById('subtab-pos').classList.remove('hidden');
    document.getElementById('subtab-kds').classList.add('hidden');
    document.getElementById('pos-btn-pos').className = 'px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold';
    document.getElementById('pos-btn-kds').className = 'px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-xs font-semibold';
  } else {
    document.getElementById('subtab-pos').classList.add('hidden');
    document.getElementById('subtab-kds').classList.remove('hidden');
    document.getElementById('pos-btn-pos').className = 'px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-xs font-semibold';
    document.getElementById('pos-btn-kds').className = 'px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold';
    loadKdsTickets();
  }
}

// Poll the kitchen queue so guest QR orders appear without a manual refresh,
// with a visible alert and a short chime. Audio is unlocked by the login click.
let kitchenAudioContext = null;
let kitchenPollTimer = null;
let kitchenKnownTickets = new Set();
let kitchenReadyKnown = new Set();
let kitchenPollInitialized = false;
let guestRequestKnown = new Set();
let guestRequestPollInitialized = false;

function unlockKitchenAudio() {
  try {
    if (!kitchenAudioContext) {
      const AudioCtor = window.AudioContext || window.webkitAudioContext;
      if (AudioCtor) kitchenAudioContext = new AudioCtor();
    }
    if (kitchenAudioContext && kitchenAudioContext.state === 'suspended') kitchenAudioContext.resume();
  } catch (err) { /* Sound is optional; the visual alert still works. */ }
}

document.addEventListener('pointerdown', unlockKitchenAudio, { once: true });

let kitchenAlarmNodes = [];
let kitchenAlarmTimer = null;

function stopKitchenAlarm() {
  if (kitchenAlarmTimer) clearTimeout(kitchenAlarmTimer);
  kitchenAlarmTimer = null;
  kitchenAlarmNodes.forEach((osc) => { try { osc.stop(); } catch (err) { /* already stopped */ } });
  kitchenAlarmNodes = [];
}

// A kitchen has to hear a new order over extractor fans and a busy dining room,
// so this is a loud seven-second two-tone siren instead of a short ding. It
// repeats once more after a pause and stops only when staff dismiss the alert.
function playKitchenChime() {
  try {
    unlockKitchenAudio();
    const ctx = kitchenAudioContext;
    if (!ctx) return;
    stopKitchenAlarm();

    const start = ctx.currentTime + 0.02;
    const master = ctx.createGain();
    master.gain.setValueAtTime(0.55, start);
    master.connect(ctx.destination);

    const bursts = 8;
    for (let i = 0; i < bursts; i += 1) {
      const at = start + i * 0.92;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = i % 2 === 0 ? 'sawtooth' : 'square';
      osc.frequency.setValueAtTime(680, at);
      osc.frequency.linearRampToValueAtTime(1250, at + 0.22);
      osc.frequency.linearRampToValueAtTime(680, at + 0.44);
      osc.frequency.linearRampToValueAtTime(1250, at + 0.66);
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(1, at + 0.03);
      gain.gain.setValueAtTime(1, at + 0.60);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.72);
      osc.connect(gain).connect(master);
      osc.start(at);
      osc.stop(at + 0.75);
      kitchenAlarmNodes.push(osc);
    }

    // A second pass after a short break makes the alert impossible to miss.
    kitchenAlarmTimer = setTimeout(playKitchenChime, 9500);
  } catch (err) { /* Keep the visual alert if the browser blocks audio. */ }
}

function dismissKitchenAlert() {
  stopKitchenAlarm();
  const banner = document.getElementById('kds-alert-banner');
  if (banner) banner.classList.add('hidden');
}

function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function kitchenText(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function showKitchenAlert(tickets) {
  let banner = document.getElementById('kds-alert-banner');
  if (!banner) return;
  const first = tickets[0];
  const where = first.table_number ? `Table ${first.table_number}` : `Room ${first.room_number || '—'}`;
  const extra = tickets.length > 1 ? ` +${tickets.length - 1} more` : '';
  banner.innerHTML = `
    <div class="flex items-start gap-3">
      <span class="text-xl"></span>
      <div class="flex-1">
        <div class="text-xs font-black text-white">New kitchen order</div>
        <div class="text-[11px] text-amber-200 mt-0.5">${kitchenText(first.kot_number || 'New KOT')} · ${kitchenText(where)}${kitchenText(extra)}</div>
        <button type="button" onclick="switchTab('restaurant'); if (typeof setPosSubTab === 'function') setPosSubTab('kds');" class="mt-2 px-2 py-1 rounded bg-amber-500 text-slate-950 text-[10px] font-black">Open Kitchen Display</button>
      </div>
      <button type="button" onclick="dismissKitchenAlert()" class="text-slate-400 hover:text-white text-lg leading-none">&times;</button>
    </div>`;
  banner.classList.remove('hidden');
  clearTimeout(showKitchenAlert.timer);
  showKitchenAlert.timer = setTimeout(() => dismissKitchenAlert(), 45000);
}

// When the kitchen marks a ticket ready, the waiter gets an audible alert and a
// serve shortcut. Kitchen staff do not receive this alert: serving is not their
// step in the workflow.
function showReadyAlert(tickets) {
  const banner = document.getElementById('kds-alert-banner');
  if (!banner) return;
  const first = tickets[0];
  const where = first.table_number ? `Table ${first.table_number}` : `Room ${first.room_number || '—'}`;
  const extra = tickets.length > 1 ? ` +${tickets.length - 1} more` : '';
  banner.innerHTML = `
    <div class="flex items-start gap-3">
      <span class="text-xl"></span>
      <div class="flex-1">
        <div class="text-xs font-black text-white">Order ready to serve</div>
        <div class="text-[11px] text-emerald-200 mt-0.5">${kitchenText(first.kot_number || 'KOT')} · ${kitchenText(where)}${kitchenText(extra)}</div>
        <div class="text-[10px] text-slate-400 mt-0.5">The kitchen has finished this ticket. Pick it up and mark it served.</div>
        <button type="button" onclick="switchTab('restaurant'); if (typeof setPosSubTab === 'function') setPosSubTab('kds');" class="mt-2 px-2 py-1 rounded bg-emerald-500 text-slate-950 text-[10px] font-black">Open Ready Orders</button>
      </div>
      <button type="button" onclick="dismissKitchenAlert()" class="text-slate-400 hover:text-white text-lg leading-none">&times;</button>
    </div>`;
  banner.classList.remove('hidden');
  clearTimeout(showKitchenAlert.timer);
  showKitchenAlert.timer = setTimeout(() => dismissKitchenAlert(), 45000);
}

// Guest QR service requests (towels, water, repairs) need the same loud alert as
// a kitchen order: they used to arrive only inside the reception inbox.
function showGuestRequestAlert(requests) {
  const banner = document.getElementById('kds-alert-banner');
  if (!banner) return;
  const first = requests[0];
  const extra = requests.length > 1 ? ` +${requests.length - 1} more` : '';
  banner.innerHTML = `
    <div class="flex items-start gap-3">
      <span class="text-xl"></span>
      <div class="flex-1">
        <div class="text-xs font-black text-white">New guest request</div>
        <div class="text-[11px] text-amber-200 mt-0.5">Room ${kitchenText(first.room_number || '—')} · ${kitchenText(String(first.category || 'service').replace(/_/g, ' '))}${kitchenText(extra)}</div>
        <div class="text-[10px] text-slate-400 mt-0.5">${kitchenText(first.description || '')}</div>
        <button type="button" onclick="switchTab('frontdesk')" class="mt-2 px-2 py-1 rounded bg-amber-500 text-slate-950 text-[10px] font-black">Open Guest Requests</button>
      </div>
      <button type="button" onclick="dismissKitchenAlert()" class="text-slate-400 hover:text-white text-lg leading-none">&times;</button>
    </div>`;
  banner.classList.remove('hidden');
  clearTimeout(showKitchenAlert.timer);
  showKitchenAlert.timer = setTimeout(() => dismissKitchenAlert(), 45000);
}

async function pollKitchenOrders() {
  if (!localStorage.getItem('nexuzy_token')) return;
  if (!canDo('kds')) return;
  try {
    const data = await api('/restaurant/kds');
    const tickets = data.tickets || [];
    const currentIds = new Set(tickets.map((ticket) => ticket.id));
    const fresh = tickets.filter((ticket) => ticket.status === 'new' && !kitchenKnownTickets.has(ticket.id));
    const ready = tickets.filter((ticket) => ticket.status === 'ready');
    const freshReady = ready.filter((ticket) => !kitchenReadyKnown.has(ticket.id));
    kitchenKnownTickets = currentIds;
    kitchenReadyKnown = new Set(ready.map((ticket) => ticket.id));
    if (!kitchenPollInitialized) {
      kitchenPollInitialized = true;
      return;
    }
    const kdsVisible = document.getElementById('subtab-kds')
      && !document.getElementById('subtab-kds').classList.contains('hidden');
    // New-ticket alarm belongs to the kitchen (and managers). Waiters are
    // alerted when the food is ready instead.
    const getsNewOrderAlert = ['kitchen', 'admin', 'general_manager'].includes(currentUser && currentUser.role);
    if (fresh.length && getsNewOrderAlert) {
      playKitchenChime();
      showKitchenAlert(fresh);
      if (kdsVisible) loadKdsTickets();
      return;
    }
    if (freshReady.length && canDo('serve_order')) {
      playKitchenChime();
      showReadyAlert(freshReady);
      if (kdsVisible) loadKdsTickets();
    }
  } catch (err) { /* Polling must never disturb billing or reception work. */ }
}

async function pollGuestRequests() {
  if (!localStorage.getItem('nexuzy_token')) return;
  if (!currentUser || !GUEST_REQUEST_ALERT_ROLES.includes(currentUser.role)) return;
  try {
    const data = await api('/guest-requests?status=pending');
    const requests = data.requests || [];
    const currentIds = new Set(requests.map((request) => request.id));
    const fresh = requests.filter((request) => !guestRequestKnown.has(request.id));
    guestRequestKnown = currentIds;
    if (!guestRequestPollInitialized) {
      guestRequestPollInitialized = true;
      return;
    }
    if (!fresh.length) return;
    playKitchenChime();
    showGuestRequestAlert(fresh);
    if (activeTab === 'frontdesk' && typeof loadFrontDeskData === 'function') loadFrontDeskData();
  } catch (err) { /* A role without inbox access simply gets no request alert. */ }
}

function startKitchenOrderPolling() {
  if (kitchenPollTimer) return;
  kitchenKnownTickets = new Set();
  kitchenReadyKnown = new Set();
  kitchenPollInitialized = false;
  guestRequestKnown = new Set();
  guestRequestPollInitialized = false;
  pollKitchenOrders();
  pollGuestRequests();
  kitchenPollTimer = setInterval(() => {
    pollKitchenOrders();
    pollGuestRequests();
  }, 12000);
}

function stopKitchenOrderPolling() {
  if (kitchenPollTimer) clearInterval(kitchenPollTimer);
  kitchenPollTimer = null;
  kitchenKnownTickets = new Set();
  kitchenReadyKnown = new Set();
  kitchenPollInitialized = false;
  guestRequestKnown = new Set();
  guestRequestPollInitialized = false;
  stopKitchenAlarm();
  const banner = document.getElementById('kds-alert-banner');
  if (banner) banner.classList.add('hidden');
}

async function loadKdsTickets() {
  try {
    const data = await api('/restaurant/kds');
    const container = document.getElementById('kds-tickets-container');
    container.innerHTML = '';

    if (!data.tickets.length) {
      container.innerHTML = `<div class="col-span-3 text-center py-12 text-slate-500">No active kitchen tickets. All orders served!</div>`;
      return;
    }

    data.tickets.forEach(kt => {
      const card = document.createElement('div');
      card.className = 'bg-slate-800/80 border border-slate-700 rounded-xl p-4 shadow-md space-y-3';
      card.innerHTML = `
        <div class="flex items-center justify-between pb-2 border-b border-slate-700">
          <div>
            <span class="text-sm font-black text-amber-400 font-mono">${kitchenText(kt.kot_number)}</span>
            <span class="text-xs text-white font-bold ml-2">${kt.table_number ? `Table ${kitchenText(kt.table_number)}` : `Room #${kitchenText(kt.room_number || 'Takeaway')}`}</span>
          </div>
          <span class="text-[10px] px-1.5 py-0.5 rounded uppercase font-bold ${kt.status === 'ready' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/20 text-amber-300'}">${kitchenText(kt.status)}</span>
        </div>
        <div class="text-[10px] uppercase tracking-wide text-slate-400 font-bold">
          ${kitchenText(String(kt.order_type || 'dine_in').replace(/_/g, ' '))} · Round ${Number(kt.round_number) || 1}
        </div>
        <div class="space-y-1 text-xs">
          ${(kt.items || []).map(i => `
            <div class="text-slate-200">
              <div class="flex justify-between">
                <span>${Number(i.quantity) || 0}x ${kitchenText(i.item_name)}</span>
                <span class="text-[10px] text-slate-400 uppercase">${kitchenText(i.status)}</span>
              </div>
              ${i.notes ? `<div class="mt-0.5 ml-3 text-[11px] text-amber-200">Item note: ${kitchenText(i.notes)}</div>` : ''}
            </div>
          `).join('')}
        </div>
        ${(kt.guest_instructions && String(kt.guest_instructions).trim()) ? `
          <div class="rounded-lg border-2 border-amber-500/70 bg-amber-500/10 p-2">
            <div class="text-[10px] font-black uppercase tracking-wider text-amber-300">Guest instructions</div>
            <div class="text-xs text-amber-100 whitespace-pre-wrap break-words mt-1">${kitchenText(kt.guest_instructions)}</div>
          </div>` : ''}
        <div class="pt-2 border-t border-slate-700 flex justify-end space-x-2">
                      ${kt.status === 'new'
            ? `<button onclick="updateKdsTicketStatus('${kt.id}', 'preparing')" class="px-3 py-1 bg-amber-500 text-slate-950 rounded text-xs font-black">Accept Order</button>`
            : kt.status === 'preparing'
              ? `<button onclick="updateKdsTicketStatus('${kt.id}', 'ready')" class="px-3 py-1 bg-emerald-600 text-white rounded text-xs font-bold">Mark Ready</button>`
              : (canDo('serve_order')
                ? `<button onclick="updateKdsTicketStatus('${kt.id}', 'served')" class="px-3 py-1 bg-indigo-600 text-white rounded text-xs font-bold">Mark Served</button>`
                : `<span class="px-3 py-1 rounded text-xs font-bold bg-emerald-500/20 text-emerald-300">Ready - awaiting waiter</span>`)}
        </div>
      `;
      container.appendChild(card);
    });
  } catch (err) {
    console.error('Error loading KDS:', err);
  }
}

async function updateKdsTicketStatus(kotId, status) {
  try {
    await api(`/restaurant/kds/${kotId}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status })
    });
    loadKdsTickets();
    loadDashboardData();
  } catch (err) {
    alert(err.message);
  }
}

// =========================================================
// 7. BILLING & GST FOLIOS
// =========================================================
let currentSelectedFolioId = '';
let folioListCache = [];

function folioEscape(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function loadFoliosData() {
  try {
    // The folio list includes settled and checked-out folios, so a bill can
    // still be searched, reopened, reprinted and invoiced after departure.
    const data = await api('/folios');
    folioListCache = data.folios || [];
    if (!folioListCache.some(f => f.id === currentSelectedFolioId)) {
      currentSelectedFolioId = folioListCache.length ? folioListCache[0].id : '';
    }
    renderFolioSelector();
    if (currentSelectedFolioId) {
      loadSelectedFolio();
    } else {
      renderFolioEmptyState('No folios exist for this property yet.');
    }
  } catch (err) {
    console.error('Error loading folios:', err);
    renderFolioEmptyState(`Unable to load folios: ${err.message}`);
  }
}

function folioOptionLabel(folio) {
  const where = folio.room_number
    ? `Room ${folio.room_number}`
    : (folio.group_name ? `Group ${folio.group_name}` : 'Direct Folio');
  const guest = folio.guest_name || folio.group_name || 'Guest';
  const reference = folio.booking_reference || folio.stay_number || '';
  const suffix = folio.status === 'closed' ? ' · closed' : (folio.status === 'settled' ? ' · settled' : '');
  const retention = folio.without_gst_auto_delete && folio.auto_delete_at
    ? ` · Without GST, auto-delete ${formatNexuzyDateTime(folio.auto_delete_at, { year: undefined, month: undefined, day: undefined, second: undefined })}`
    : '';
  return `${where}: ${guest} (${folio.folio_number})${reference ? ` · ${reference}` : ''}${suffix}${retention}`;
}

function folioSearchTerms(folio) {
  return [
    folio.folio_number, folio.stay_number, folio.booking_reference, folio.room_number,
    folio.guest_name, folio.guest_phone, folio.group_name, folio.group_booking_number,
    folio.invoice_number, folio.status, folio.stay_status
  ].filter(Boolean).join(' ').toLowerCase();
}

function renderFolioSelector() {
  const selector = document.getElementById('folio-selector');
  if (!selector) return 0;
  const input = document.getElementById('folio-search');
  const term = (input ? input.value : '').trim().toLowerCase();
  const matches = folioListCache.filter(folio => !term || folioSearchTerms(folio).includes(term));

  selector.innerHTML = '';
  matches.forEach(folio => {
    const opt = document.createElement('option');
    opt.value = folio.id;
    opt.textContent = folioOptionLabel(folio);
    selector.appendChild(opt);
  });

  // A folio opened from another screen (folio, stay or group) stays visible
  // even when it falls outside the cached list, so its detail never vanishes.
  if (currentSelectedFolioId && !matches.some(folio => folio.id === currentSelectedFolioId)) {
    const known = folioListCache.find(folio => folio.id === currentSelectedFolioId);
    if (known && !term) {
      const opt = document.createElement('option');
      opt.value = known.id;
      opt.textContent = folioOptionLabel(known);
      selector.appendChild(opt);
    } else if (matches.length) {
      // Searching moves the selection to the first result instead of keeping
      // a folio that does not match the typed term.
      currentSelectedFolioId = matches[0].id;
    }
  }

  if (currentSelectedFolioId && [...selector.options].some(o => o.value === currentSelectedFolioId)) {
    selector.value = currentSelectedFolioId;
  } else if (selector.options.length) {
    selector.value = selector.options[0].value;
    currentSelectedFolioId = selector.value;
  }
  return matches.length;
}

// Search folios by folio/stay number, booking reference, room, guest, phone or
// invoice number. The option list is rebuilt so the filter works in every
// browser instead of relying on hidden <option> elements.
function filterFolioSelector() {
  const matches = renderFolioSelector();
  const term = (document.getElementById('folio-search')?.value || '').trim();
  if (!matches && term) {
    renderFolioEmptyState(`No folio matches "${term}". Search by folio or stay number, booking reference, room, guest name, phone or invoice number.`);
    return;
  }
  loadSelectedFolio();
}

async function loadSelectedFolio() {
  const selector = document.getElementById('folio-selector');
  const folioId = (selector && selector.value) || currentSelectedFolioId;
  if (!folioId) return;
  currentSelectedFolioId = folioId;

  try {
    const data = await api(`/folios/${folioId}`);
    renderFolioDetails(data.folio, data.entries || [], data.payments || [], data.refunds || [], data.invoice || null);
  } catch (err) {
    console.error('Error loading folio detail:', err);
    renderFolioEmptyState(`Unable to open this folio: ${err.message}`);
  }
}

function renderFolioEmptyState(message) {
  const container = document.getElementById('folio-detail-container');
  if (!container) return;
  container.innerHTML = `<div class="text-center py-10 text-slate-400 text-sm">${folioEscape(message)}</div>`;
}

async function saveFolioGst(folioId) {
  const val = id => { const el = document.getElementById(id); return el ? el.value.trim() : ''; };
  const btn = document.getElementById('folio-save-gst');
  if (btn) { btn.disabled = true; btn.textContent = 'Saving...'; }
  try {
    const res = await api(`/folios/${folioId}/billing`, {
      method: 'PATCH',
      body: JSON.stringify({
        gstin: val('folio-gstin'),
        reason: 'Updated from folio'
      })
    });
    alert(res.message || 'GST information saved.');
    await loadFoliosData();
    await loadSelectedFolio();
  } catch (err) {
    alert(err.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Save / Update GST Information'; }
  }
}

function viewFolio(folioId) {
  currentSelectedFolioId = folioId;
  // switchTab always reloads the folio list, which keeps the opened folio selected.
  switchTab('folios');
}

function renderFolioDetails(folio, entries, payments, refunds = [], invoice = null) {
  const container = document.getElementById('folio-detail-container');
  const isClosed = folio.status === 'closed';
  const statusClass = isClosed || folio.status === 'settled'
    ? 'bg-emerald-500/20 text-emerald-300'
    : 'bg-amber-500/20 text-amber-300';
  container.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-800">
      <div>
        <div class="flex items-center space-x-3">
          <h3 class="text-lg font-black text-white">
            ${folio.folio_type === 'group_master' ? `Group Master Folio: ${escapeHtml(folio.group_name)}` : `Room Folio: Room ${escapeHtml(folio.room_number || 'Direct')}`}
          </h3>
          <span class="px-2 py-0.5 text-xs font-mono rounded bg-slate-800 text-indigo-400 border border-slate-700">${escapeHtml(folio.folio_number)}</span>
          <span class="px-2 py-0.5 text-xs font-bold rounded uppercase ${statusClass}">${folio.status}</span>
        </div>
        <p class="text-xs text-slate-400 mt-1">
          Guest: <span class="text-white">${escapeHtml(folio.guest_name || folio.group_name || 'Valued Guest')}</span> | 
          ${folio.guest_phone ? `Phone: <span class="text-white">${escapeHtml(folio.guest_phone)}</span> | ` : ''}
          ${folio.guest_gstin ? `GSTIN: <span class="text-white font-mono">${escapeHtml(folio.guest_gstin)}</span> | ` : ''}
          Stay: <span class="text-white font-mono">${escapeHtml(folio.stay_number || 'Master')}</span>
          ${folio.booking_reference ? ` | Booking: <span class="text-white font-mono">${escapeHtml(folio.booking_reference)}</span>` : ''}
        </p>
        <p class="text-xs text-slate-500 mt-1">
          ${folio.check_in_time ? `Check-in: <span class="text-slate-300">${String(folio.check_in_time).slice(0, 16)}</span> | ` : ''}
          ${folio.actual_check_out_time
            ? `Checked out: <span class="text-slate-300">${String(folio.actual_check_out_time).slice(0, 16)}</span>`
            : (folio.expected_check_out ? `Expected check-out: <span class="text-slate-300">${folio.expected_check_out}</span>` : '')}
        </p>
        ${folio.without_gst_auto_delete && folio.auto_delete_at ? `<p class="mt-2 text-[11px] font-semibold text-amber-300">Without GST record is kept for 20 minutes after checkout and auto-deletes at ${escapeHtml(formatNexuzyDateTime(folio.auto_delete_at, { year: undefined, month: undefined, day: undefined, second: undefined }))}.</p>` : ''}
      </div>

      <div class="flex flex-wrap items-center gap-2">
        ${!isClosed && canGenerateBill() ? `<button onclick="generateBillWithoutCheckout('folio','${folio.id}')" class="px-3 py-1.5 bg-emerald-600/20 hover:bg-emerald-600 text-emerald-300 hover:text-white rounded-lg text-xs font-bold border border-emerald-500/30 transition">
          Generate Bill
        </button>` : ''}
        ${isClosed
          ? `<span class="text-[11px] text-slate-400 border border-slate-700 rounded-lg px-3 py-1.5">Folio closed — reprint from the invoice PDF</span>`
          : `<button onclick="openAddChargeModal('${folio.id}')" class="btn-secondary text-xs">
               Post Charge
             </button>`}
        ${!isClosed && folio.folio_type !== 'group_master' ? `<button onclick="openAddPaymentModal('${folio.id}')" class="btn-primary text-xs">
               Record Payment
             </button>` : ''}
        <button onclick="generateTaxInvoice('${folio.id}')" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold transition shadow-sm">
          ${invoice ? 'View GST Invoice' : 'GST Tax Invoice'}
        </button>
        ${invoice ? `<button onclick="downloadAuthorizedFile('/folios/${folio.id}/invoice/pdf', '${invoice.invoice_number}.pdf')" class="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-emerald-300 rounded-lg text-xs font-bold border border-slate-700 transition">
          Invoice PDF
        </button>` : ''}
      </div>
    </div>

    <!-- Optional Guest GSTIN: only GSTIN is needed; bill keeps existing guest/hotel details -->
    <div class="mt-4 p-3 bg-slate-800/40 border border-slate-700 rounded-xl">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="text-[10px] font-bold uppercase tracking-wider text-indigo-300">Guest GSTIN (optional)</div>
        <div class="flex flex-wrap gap-2">
          ${invoice ? `<button onclick="downloadAuthorizedFile('/folios/${folio.id}/invoice/pdf', '${invoice.invoice_number}.pdf')" class="btn-secondary text-[11px] py-1">Reprint Final Bill / PDF</button>` : ''}
        </div>
      </div>
      <div class="flex flex-wrap items-end gap-2 mt-2">
        <div class="min-w-[220px] max-w-xs flex-1"><label class="input-label">Guest GSTIN</label><input id="folio-gstin" maxlength="20" value="${escapeHtml(folio.guest_gstin || '')}" class="input-field text-xs py-1.5 font-mono" placeholder="Optional GSTIN, e.g. 27AAPFU0939F1ZV"></div>
        <button id="folio-save-gst" onclick="saveFolioGst('${folio.id}')" class="btn-primary text-xs">Save / Update GSTIN</button>
      </div>
      <div class="text-[10px] text-slate-500 mt-1">Only GSTIN is needed. Name, address and place of supply come from existing guest and hotel details. GSTIN is format and check-digit validated only. After invoice issue, changes create an amendment and keep invoice number and amount unchanged.</div>
      ${invoice && invoice.customer_gstin ? `<div class="text-[10px] text-slate-400 mt-1">Invoice GSTIN: <span class="font-mono text-slate-200">${escapeHtml(invoice.customer_gstin)}</span></div>` : ''}
    </div>

    <!-- Charges Ledger Table -->
    <div class="mt-4">
      <h4 class="text-xs font-bold text-slate-400 uppercase tracking-wider mb-2">Itemized Ledger Charges</h4>
      <div class="overflow-x-auto rounded-xl border border-slate-800">
        <table class="w-full text-left text-xs text-slate-300">
          <thead class="bg-slate-800/80 text-slate-400 uppercase tracking-wider text-[11px]">
            <tr>
              <th class="px-3 py-2.5">Date</th>
              <th class="px-3 py-2.5">Department</th>
              <th class="px-3 py-2.5">Description</th>
              <th class="px-3 py-2.5 text-right">Qty</th>
              <th class="px-3 py-2.5 text-right">Unit Price</th>
              <th class="px-3 py-2.5 text-right">GST %</th>
              <th class="px-3 py-2.5 text-right">Tax (₹)</th>
              <th class="px-3 py-2.5 text-right">Total (₹)</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-800">
            ${entries.length ? entries.map(e => `
              <tr class="hover:bg-slate-800/40">
                <td class="px-3 py-2 text-slate-400 font-mono">${e.date}</td>
                <td class="px-3 py-2 uppercase text-[10px] text-indigo-400 font-bold">${e.department.replace('_', ' ')}</td>
                <td class="px-3 py-2 text-white font-medium">${e.description}</td>
                <td class="px-3 py-2 text-right font-mono">${e.quantity}</td>
                <td class="px-3 py-2 text-right font-mono">₹${e.unit_price}</td>
                <td class="px-3 py-2 text-right font-mono">${e.tax_rate}%</td>
                <td class="px-3 py-2 text-right font-mono text-slate-400">₹${e.tax_amount || 0}</td>
                <td class="px-3 py-2 text-right font-mono font-bold text-white">₹${e.total_amount}</td>
              </tr>
            `).join('') : `<tr><td colspan="8" class="text-center py-4 text-slate-500">No charges recorded yet.</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>

    <!-- Payments Ledger Table -->
    <div class="mt-4">
      <h4 class="text-xs font-bold text-slate-400 uppercase tracking-wider mb-2">Recorded Payments & Deposits</h4>
      <div class="overflow-x-auto rounded-xl border border-slate-800">
        <table class="w-full text-left text-xs text-slate-300">
          <thead class="bg-slate-800/80 text-slate-400 uppercase tracking-wider text-[11px]">
            <tr>
              <th class="px-3 py-2.5">Receipt #</th>
              <th class="px-3 py-2.5">Date</th>
              <th class="px-3 py-2.5">Method</th>
              <th class="px-3 py-2.5">Cashier</th>
              <th class="px-3 py-2.5">Reference / Notes</th>
              <th class="px-3 py-2.5 text-right">Amount (₹)</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-800">
            ${payments.length ? payments.map(p => `
              <tr class="hover:bg-slate-800/40">
                <td class="px-3 py-2 text-indigo-400 font-mono font-bold">${p.receipt_number}</td>
                <td class="px-3 py-2 text-slate-400 font-mono">${p.created_at.slice(0, 16)}</td>
                <td class="px-3 py-2 uppercase text-[10px] font-bold text-white">${p.payment_method}</td>
                <td class="px-3 py-2 text-slate-400">${p.cashier_name || 'Cashier'}</td>
                <td class="px-3 py-2 text-slate-400">${p.transaction_ref || p.notes || '—'}</td>
                <td class="px-3 py-2 text-right font-mono font-bold text-emerald-400">₹${p.amount}</td>
              </tr>
            `).join('') : `<tr><td colspan="6" class="text-center py-4 text-slate-500">No payments recorded yet.</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>

    <!-- Refunds & invoice -->
    <div class="mt-4 grid gap-3 md:grid-cols-2">
      <div class="rounded-xl border border-slate-800 bg-slate-800/30 p-3">
        <h4 class="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Final GST Invoice</h4>
        ${invoice
          ? `<p class="text-xs text-white font-mono font-bold">${invoice.invoice_number}</p>
             <p class="text-[11px] text-slate-400 mt-0.5">Issued ${invoice.invoice_date || ''} · Total ₹${Number(invoice.grand_total || 0).toLocaleString()}</p>`
          : `<p class="text-[11px] text-slate-400">No GST invoice issued yet for this folio.</p>`}
      </div>
      <div class="rounded-xl border border-slate-800 bg-slate-800/30 p-3">
        <h4 class="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Refunds</h4>
        ${refunds.length
          ? refunds.map(r => `<p class="text-[11px] text-slate-300"><span class="font-mono text-rose-300">₹${Number(r.amount || 0).toLocaleString()}</span> · ${r.receipt_number || ''} · ${r.reason || r.refund_method || ''}</p>`).join('')
          : `<p class="text-[11px] text-slate-400">No refunds recorded.</p>`}
      </div>
    </div>

    <!-- Summary Box -->
    <div class="mt-6 p-4 bg-slate-800/50 rounded-xl border border-slate-700/80 flex flex-wrap justify-between items-center gap-4">
      <div class="flex space-x-6 text-xs">
        <div>
          <span class="text-slate-400">Total Charges:</span>
          <span class="font-bold text-white font-mono ml-1 text-sm">₹${(folio.total_charges || 0).toLocaleString()}</span>
        </div>
        <div>
          <span class="text-slate-400">Total Payments:</span>
          <span class="font-bold text-emerald-400 font-mono ml-1 text-sm">₹${(folio.total_payments || 0).toLocaleString()}</span>
        </div>
      </div>
      <div class="text-right">
        <span class="text-xs text-slate-400 mr-2 uppercase font-semibold">Net Folio Balance:</span>
        <span class="text-xl font-mono font-black ${folio.balance > 0 ? 'text-amber-400' : 'text-emerald-400'}">
          ₹${(folio.balance || 0).toLocaleString()}
        </span>
      </div>
    </div>
  `;
}

// Generate Printable Tax Invoice With Logo, Bank Details & UPI String
async function generateTaxInvoice(folioId) {
  try {
    const res = await api(`/folios/${folioId}/invoice`, { method: 'POST' });
    if (res.duplicate) {
      alert(`Invoice ${res.invoice.invoice_number} already exists for this folio. Showing the issued invoice.`);
    }
    showInvoiceDocument(res.invoice);
    // Reflect the issued invoice number and PDF actions in the folio view.
    loadFoliosData();
  } catch (err) {
    alert(err.message);
  }
}

function showInvoiceDocument(inv) {
    window.currentInvoicePdfPath = inv && inv.folio_id ? `/folios/${inv.folio_id}/invoice/pdf` : null;
    window.currentGeneratedBill = null;
    const paymentPanel = document.getElementById('invoice-payment-panel');
    if (paymentPanel) { paymentPanel.classList.add('hidden'); paymentPanel.innerHTML = ''; }
    const pdfButton = document.getElementById('invoice-download-pdf');
    if (pdfButton) pdfButton.classList.toggle('hidden', !window.currentInvoicePdfPath);
    // A long bill must not push the Print and Close buttons off the screen.
    const modal = document.getElementById('modal-invoice');
    if (modal) modal.scrollTop = 0;
    document.getElementById('invoice-modal-title').textContent = 'Tax Invoice Preview (India GST Compliant)';
    const printable = document.getElementById('invoice-printable-content');
    printable.innerHTML = `
      <div class="flex justify-between items-start pb-4 border-b border-slate-200">
        <div class="flex items-start space-x-3">
          <img src="${inv.property.logo_url || '/logo.png'}" alt="Hotel Logo" class="h-16 w-auto object-contain">
          <div>
            <h2 class="text-xl font-black text-slate-900">${inv.property.name}</h2>
            <p class="text-xs text-slate-600 mt-0.5">${inv.property.address || ''}, ${inv.property.city || ''}, ${inv.property.state || ''}</p>
            <p class="text-xs text-slate-600">Phone: ${inv.property.phone} | Email: ${inv.property.email || ''}</p>
            <div class="mt-1 text-xs font-mono font-bold text-slate-800">GSTIN: ${inv.property.gstin || 'Unregistered / Exempt'}</div>
          </div>
        </div>
        <div class="text-right">
          <div class="inline-block px-3 py-1 bg-indigo-50 border border-indigo-200 text-indigo-700 text-xs font-black uppercase tracking-wider rounded">
            TAX INVOICE
          </div>
          <div class="mt-2 text-xs font-mono text-slate-600">Invoice #: <strong class="text-slate-900">${inv.invoice_number}</strong></div>
          <div class="text-xs font-mono text-slate-600">Date: ${inv.date}</div>
        </div>
      </div>

      <div class="py-3 border-b border-slate-200 text-xs flex justify-between">
        <div>
          <span class="font-bold text-slate-500 uppercase tracking-wider text-[10px]">Billed To:</span>
          <div class="font-bold text-slate-900 text-sm mt-0.5">${inv.customer.name}</div>
          ${inv.customer.company ? `<div class="text-slate-600">${inv.customer.company}</div>` : ''}
          ${[inv.customer.address, inv.customer.city, inv.customer.state].filter(Boolean).length ? `<div class="text-slate-600">${[inv.customer.address, inv.customer.city, inv.customer.state].filter(Boolean).join(', ')}</div>` : ''}
          ${inv.customer.phone ? `<div class="text-slate-600">Phone: ${inv.customer.phone}</div>` : ''}
          ${inv.room_number ? `<div class="text-slate-700"><strong>Room:</strong> ${inv.room_number}</div>` : ''}
          ${inv.customer.gstin ? `<div class="text-slate-700 font-mono font-semibold">Customer GSTIN: ${inv.customer.gstin}</div>` : ''}
        </div>
        <div class="text-right text-slate-500 text-[11px]">
          <div>Supply Place: <span class="text-slate-800 font-semibold">${inv.property.state || 'Karnataka'} (Intra-State)</span></div>
          <div>Applicable Tax: <span class="text-slate-800 font-semibold">CGST (50%) + SGST (50%)</span></div>
        </div>
      </div>

      <table class="w-full text-left text-xs my-4 divide-y divide-slate-200">
        <thead>
          <tr class="text-[10px] text-slate-500 uppercase tracking-wider bg-slate-50">
            <th class="py-2 px-2">Description</th>
            <th class="py-2 px-2">SAC/HSN</th>
            <th class="py-2 px-2 text-right">Qty</th>
            <th class="py-2 px-2 text-right">Rate (₹)</th>
            <th class="py-2 px-2 text-right">GST %</th>
            <th class="py-2 px-2 text-right">Tax (₹)</th>
            <th class="py-2 px-2 text-right">Amount (₹)</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-slate-100">
          ${inv.items.map(it => `
            <tr>
              <td class="py-2 px-2 font-medium text-slate-900">${it.description}</td>
              <td class="py-2 px-2 font-mono text-slate-500 text-[11px]">${it.department === 'restaurant' ? '996331' : '996311'}</td>
              <td class="py-2 px-2 text-right font-mono">${it.quantity}</td>
              <td class="py-2 px-2 text-right font-mono">₹${it.unit_price}</td>
              <td class="py-2 px-2 text-right font-mono">${it.tax_rate}%</td>
              <td class="py-2 px-2 text-right font-mono text-slate-600">₹${it.tax_amount || 0}</td>
              <td class="py-2 px-2 text-right font-mono font-bold text-slate-900">₹${it.total_amount}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>

      <!-- Tax Breakup, Totals, Bank & UPI Info -->
      <div class="pt-3 border-t border-slate-200 grid grid-cols-2 gap-4">
        <div class="text-xs p-3 bg-slate-50 rounded-lg border border-slate-200 space-y-1">
          <div class="font-bold text-slate-700 uppercase text-[10px] tracking-wider mb-1">Bank Settlement Details</div>
          <div>Bank: <strong class="text-slate-900">${inv.property.bank_name || 'HDFC Bank'}</strong></div>
          <div>A/C #: <strong class="font-mono text-slate-900">${inv.property.bank_account_number || '50200012345678'}</strong></div>
          <div>IFSC: <strong class="font-mono text-slate-900">${inv.property.bank_ifsc || 'HDFC0001234'}</strong></div>
          <div>UPI VPA: <strong class="font-mono text-indigo-700">${inv.property.upi_id || 'hotel@upi'}</strong></div>
        </div>

        <div class="space-y-1.5 text-xs text-right">
          <div class="flex justify-between text-slate-600">
            <span>Taxable Value:</span>
            <span class="font-mono text-slate-900 font-bold">₹${inv.subtotal.toLocaleString()}</span>
          </div>
          <div class="flex justify-between text-slate-600">
            <span>CGST (Central Tax):</span>
            <span class="font-mono text-slate-900">₹${inv.cgst.toLocaleString()}</span>
          </div>
          <div class="flex justify-between text-slate-600">
            <span>SGST (State Tax):</span>
            <span class="font-mono text-slate-900">₹${inv.sgst.toLocaleString()}</span>
          </div>
          <div class="flex justify-between text-slate-900 font-bold border-t border-slate-200 pt-2 text-sm">
            <span>Grand Total:</span>
            <span class="font-mono text-indigo-700 text-base">₹${inv.grand_total.toLocaleString()}</span>
          </div>
          <div class="flex justify-between text-slate-600 pt-1">
            <span>Amount Paid:</span>
            <span class="font-mono text-emerald-700 font-semibold">₹${inv.paid_amount.toLocaleString()}</span>
          </div>
          <div class="flex justify-between text-slate-900 font-bold border-t border-slate-200 pt-1">
            <span>Balance Due:</span>
            <span class="font-mono ${inv.balance_due > 0 ? 'text-amber-600' : 'text-slate-900'}">₹${inv.balance_due.toLocaleString()}</span>
          </div>
        </div>
      </div>

      ${(() => {
        // The optional bill note from Settings prints on every bill. The PDF and
        // this preview show the same text, so a printed copy never differs.
        const raw = (inv && inv.property && inv.property.bill_note) || (currentProperty && currentProperty.bill_note) || '';
        if (!String(raw).trim()) return '';
        const safe = String(raw).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        return `<div class="mt-4 p-3 bg-slate-50 border border-slate-200 rounded text-[11px] text-slate-700"><div class="font-bold uppercase tracking-wider text-[10px] text-slate-500">Note</div><div class="mt-1 whitespace-pre-line">${safe}</div></div>`;
      })()}

      ${(() => {
        // The hotel's terms and conditions print on every bill, in the preview
        // as well as in the PDF, so both copies say the same thing.
        const raw = (inv && inv.property && inv.property.invoice_terms) || (currentProperty && currentProperty.invoice_terms) || '';
        if (!String(raw).trim()) return '';
        const safe = String(raw).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        return `<div class="mt-2 p-3 bg-slate-50 border border-slate-200 rounded text-[11px] text-slate-700"><div class="font-bold uppercase tracking-wider text-[10px] text-slate-500">Terms &amp; Conditions</div><div class="mt-1 whitespace-pre-line">${safe}</div></div>`;
      })()}

      <div class="pt-6 mt-4 border-t border-slate-200 flex justify-between items-end text-[11px] text-slate-500">
        <div>
          <p>Thank you for choosing ${inv.property.name}.</p>
          <p class="text-[10px] mt-0.5">Computer generated GST invoice. Valid without physical signature.</p>
        </div>
        <div class="text-right">
          <div class="border-b border-slate-400 w-40 mb-1"></div>
          <div>Authorized Signatory</div>
        </div>
      </div>
    `;

    document.getElementById('modal-invoice').classList.remove('hidden');
}

// =========================================================
// 8. CASHIER SHIFTS
// =========================================================
async function loadCashierShiftData() {
  try {
    const shiftRes = await api('/cashier/current-shift');
    const actionsContainer = document.getElementById('cashier-shift-actions');
    const cardContainer = document.getElementById('cashier-shift-status-card');

    if (shiftRes.has_open_shift) {
      const s = shiftRes.shift;
      actionsContainer.innerHTML = `
        <button onclick="handleCloseShift()" class="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white rounded-xl text-xs font-bold transition">
          Close Active Shift
        </button>
      `;

      cardContainer.innerHTML = `
        <div class="flex justify-between items-start pb-4 border-b border-slate-800">
          <div>
            <div class="flex items-center space-x-2">
              <span class="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse"></span>
              <h3 class="font-bold text-white text-base">Active Cashier Shift (${s.cashier_name})</h3>
            </div>
            <p class="text-xs text-slate-400 mt-1">Shift opened at ${s.opening_time}</p>
          </div>
          <div class="text-right">
            <span class="text-xs text-slate-400">Opening Float:</span>
            <span class="font-mono font-bold text-white text-sm ml-1">₹${s.opening_float}</span>
          </div>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-4 gap-4 mt-4">
          <div class="stat-card">
            <div class="text-xs text-slate-400">Cash Collections</div>
            <div class="text-xl font-bold font-mono text-emerald-400 mt-1">₹${s.total_cash}</div>
          </div>
          <div class="stat-card">
            <div class="text-xs text-slate-400">UPI Collections</div>
            <div class="text-xl font-bold font-mono text-indigo-400 mt-1">₹${s.total_upi}</div>
          </div>
          <div class="stat-card">
            <div class="text-xs text-slate-400">Card Collections</div>
            <div class="text-xl font-bold font-mono text-sky-400 mt-1">₹${s.total_card}</div>
          </div>
          <div class="stat-card">
            <div class="text-xs text-slate-400">Room Folio Postings</div>
            <div class="text-xl font-bold font-mono text-amber-400 mt-1">₹${s.total_room_postings}</div>
          </div>
        </div>
      `;
    } else {
      actionsContainer.innerHTML = `
        <button onclick="handleOpenShift()" class="btn-primary">
          Open New Cashier Shift
        </button>
      `;
      cardContainer.innerHTML = `
        <div class="text-center py-6 text-slate-400 text-xs">
          You do not have an active cashier shift open. Click "Open New Cashier Shift" to start accepting payments.
        </div>
      `;
    }

    const historyRes = await api('/cashier/history');
    const tbody = document.getElementById('tbody-shift-history');
    tbody.innerHTML = '';
    historyRes.shifts.forEach(h => {
      const tr = document.createElement('tr');
      tr.className = 'hover:bg-slate-800/40';
      tr.innerHTML = `
        <td class="px-4 py-3 font-medium text-white">${h.cashier_name}</td>
        <td class="px-4 py-3 font-mono text-slate-400">${h.opening_time.slice(0, 16)}</td>
        <td class="px-4 py-3 font-mono text-slate-400">${h.closing_time ? h.closing_time.slice(0, 16) : 'Still Open'}</td>
        <td class="px-4 py-3 font-mono">₹${h.opening_float}</td>
        <td class="px-4 py-3 font-mono text-emerald-400">₹${h.total_cash}</td>
        <td class="px-4 py-3 font-mono text-indigo-400">₹${h.total_upi + h.total_card}</td>
        <td class="px-4 py-3 font-mono text-amber-400">₹${h.total_room_postings}</td>
        <td class="px-4 py-3 font-mono font-bold text-white">₹${h.closing_cash || '—'}</td>
        <td class="px-4 py-3 text-right font-mono font-bold ${h.variance === 0 ? 'text-emerald-400' : 'text-rose-400'}">
          ₹${h.variance || 0}
        </td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error('Error loading cashier shifts:', err);
  }
}

async function handleOpenShift() {
  const floatStr = prompt('Enter opening cash float (₹):', '5000');
  if (floatStr === null) return;
  const float = Number(floatStr) || 0;

  try {
    await api('/cashier/open-shift', {
      method: 'POST',
      body: JSON.stringify({ opening_float: float, notes: 'Operational Shift' })
    });
    alert('Cashier shift opened successfully!');
    loadCashierShiftData();
  } catch (err) {
    alert(err.message);
  }
}

async function handleCloseShift() {
  const cashStr = prompt('Count and enter actual drawer cash (₹):');
  if (cashStr === null) return;
  const closingCash = Number(cashStr) || 0;

  try {
    const res = await api('/cashier/close-shift', {
      method: 'POST',
      body: JSON.stringify({ closing_cash: closingCash, notes: 'Shift closed' })
    });
    const s = res.summary;
    alert(`Shift closed!\nExpected Cash: ₹${s.expected_cash}\nCounted Cash: ₹${s.counted_cash}\nVariance: ₹${s.variance}`);
    loadCashierShiftData();
  } catch (err) {
    alert(err.message);
  }
}

// =========================================================
// 9. INVENTORY
// =========================================================
let inventoryCache = [];

async function loadInventoryData() {
  try {
    const data = await api('/inventory/items');
    inventoryCache = data.items || [];
    renderInventoryRows(inventoryCache);
  } catch (err) {
    console.error('Error loading inventory:', err);
  }
}

function invCell(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function renderInventoryRows(items) {
  const tbody = document.getElementById('tbody-inventory');
  if (!tbody) return;
  if (!items.length) {
    tbody.innerHTML = '<tr><td colspan="10" class="px-4 py-6 text-center text-slate-500">No stock item matches this filter. Add an item or clear the filter.</td></tr>';
    return;
  }
  tbody.innerHTML = items.map(it => `
    <tr class="hover:bg-slate-800/40" data-category="${invCell(it.category)}" data-low="${it.is_low_stock ? 1 : 0}" data-restaurant="${Number(it.restaurant_items) > 0 ? 1 : 0}">
      <td class="px-4 py-3 font-mono text-[11px] text-indigo-300">${invCell(it.code || '—')}</td>
      <td class="px-4 py-3 font-medium text-white">${invCell(it.name)}</td>
      <td class="px-4 py-3 text-slate-400 uppercase text-[10px] font-bold">${invCell(String(it.category || '').replace(/_/g, ' '))}</td>
      <td class="px-4 py-3 font-mono font-bold ${it.is_low_stock ? 'text-rose-400' : 'text-white'}">${invCell(it.current_stock)}</td>
      <td class="px-4 py-3 text-slate-400">${invCell(it.unit)}</td>
      <td class="px-4 py-3 font-mono text-slate-500">${invCell(it.min_stock)}</td>
      <td class="px-4 py-3 font-mono">₹${invCell(it.cost_price)}</td>
      <td class="px-4 py-3 text-[10px] ${Number(it.restaurant_items) > 0 ? 'text-emerald-300' : 'text-slate-500'}">${Number(it.restaurant_items) > 0 ? `${invCell(it.restaurant_items)} dish(es)` : 'Not used'}</td>
      <td class="px-4 py-3 text-center">
        ${it.is_low_stock
          ? '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/30">LOW STOCK</span>'
          : '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/20 text-emerald-300">Adequate</span>'}
      </td>
      <td class="px-4 py-3 text-right whitespace-nowrap">
        <button onclick="openStockAdjustModal('${invCell(it.id)}')" class="text-[10px] font-bold text-amber-300 hover:text-amber-200 mr-2">Adjust</button>
        <button onclick="openStockMovementModal('${invCell(it.id)}')" class="text-[10px] font-bold text-indigo-300 hover:text-indigo-200 mr-2">Movement</button>
        <button onclick="showStockLedger('${invCell(it.id)}')" class="text-[10px] font-bold text-slate-400 hover:text-white">Ledger</button>
      </td>
    </tr>`).join('');
  filterInventoryRows();
}

// Search, category and "low stock only" filter run in the browser, so a store
// keeper with 500 items never waits for a server round trip to find one.
function filterInventoryRows() {
  const search = String((document.getElementById('inventory-search') || {}).value || '').toLowerCase().trim();
  const category = String((document.getElementById('inventory-category-filter') || {}).value || '');
  const mode = String((document.getElementById('inventory-stock-filter') || {}).value || '');
  const rows = document.querySelectorAll('#tbody-inventory tr[data-category]');
  let shown = 0;
  rows.forEach(row => {
    const text = row.textContent.toLowerCase();
    const matchSearch = !search || text.includes(search);
    const matchCategory = !category || row.dataset.category === category;
    const matchMode = !mode || (mode === 'low' ? row.dataset.low === '1' : row.dataset.restaurant === '1');
    const visible = matchSearch && matchCategory && matchMode;
    row.classList.toggle('hidden', !visible);
    if (visible) shown += 1;
  });
  const note = document.getElementById('inventory-filter-note');
  if (note) {
    note.textContent = `${shown} of ${rows.length} item(s) shown`;
  }
}

// Quick stock count: the store keeper types the counted quantity and the
// difference is posted as one audited adjustment.
function openStockAdjustModal(itemId) {
  const item = inventoryCache.find(row => row.id === itemId);
  if (!item) return;
  const raw = prompt(
    `${item.name} (${item.code || 'no code'})\nCurrent stock: ${item.current_stock} ${item.unit}\n\nType the counted quantity in ${item.unit}:`,
    String(item.current_stock)
  );
  if (raw === null) return;
  const counted = Number(raw);
  if (!Number.isFinite(counted) || counted < 0) return alert('Enter the counted quantity as zero or more.');
  const difference = Math.round((counted - Number(item.current_stock || 0)) * 1000) / 1000;
  if (difference === 0) return alert('The counted quantity matches the stock. Nothing to adjust.');
  const reason = prompt('Reason for this adjustment (stock count, breakage, short supply):', 'Stock count');
  if (reason === null) return;
  api('/inventory/movements', {
    method: 'POST',
    body: JSON.stringify({
      stock_item_id: item.id,
      movement_type: 'adjustment',
      quantity: Math.abs(difference),
      direction: difference > 0 ? 'increase' : 'decrease',
      reason: reason.trim() || 'Stock count'
    })
  }).then(res => {
    alert(res.message);
    loadInventoryData();
  }).catch(err => alert(err.message));
}

// =========================================================
// 10. NIGHT AUDIT
// =========================================================
async function loadNightAuditData() {
  try {
    const data = await api('/night-audit/status');
    const card = document.getElementById('night-audit-status-card');

    card.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-800">
        <div>
          <span class="text-xs uppercase font-bold text-slate-400">Current Property Business Date</span>
          <div class="text-2xl font-black font-mono text-indigo-400 mt-0.5">${data.current_business_date}</div>
        </div>
        <div>
          ${data.already_run_today 
            ? `<span class="px-3 py-1.5 rounded-lg bg-emerald-500/20 text-emerald-300 text-xs font-bold border border-emerald-500/30">Today's Audit Already Completed</span>`
            : `<span class="px-3 py-1.5 rounded-lg bg-amber-500/20 text-amber-300 text-xs font-bold border border-amber-500/30">Pending Night Audit Run</span>`}
        </div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-3 gap-4 mt-4 text-xs">
        <div class="p-3 bg-slate-800/60 rounded-xl border border-slate-700">
          <div class="text-slate-400">Occupied Stays for Rent Posting</div>
          <div class="text-lg font-bold text-white mt-1">${data.occupied_rooms_count} stays</div>
        </div>
        <div class="p-3 bg-slate-800/60 rounded-xl border border-slate-700">
          <div class="text-slate-400">Open Cashier Shifts</div>
          <div class="text-lg font-bold ${data.open_shifts_count > 0 ? 'text-amber-400' : 'text-emerald-400'} mt-1">${data.open_shifts_count} open</div>
        </div>
        <div class="p-3 bg-slate-800/60 rounded-xl border border-slate-700">
          <div class="text-slate-400">Pending Expected Arrivals</div>
          <div class="text-lg font-bold text-white mt-1">${data.pending_arrivals_count} pending</div>
        </div>
      </div>

      <div class="mt-4">
        <div class="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">Tonight's rent posting plan</div>
        <div class="overflow-x-auto rounded-lg border border-slate-800">
          <table class="w-full text-[11px] text-slate-300">
            <thead class="bg-slate-800/70 text-slate-400 uppercase text-[10px]">
              <tr>
                <th class="px-2 py-2 text-left">Room</th>
                <th class="px-2 py-2 text-left">Guest</th>
                <th class="px-2 py-2 text-right">Nights billed</th>
                <th class="px-2 py-2 text-right">Booked</th>
                <th class="px-2 py-2 text-left">This run</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-800">
              ${(data.eligible_stays || []).length ? data.eligible_stays.map(st => `
                <tr>
                  <td class="px-2 py-1.5 font-mono text-white">${escapeHtml(st.room_number)}</td>
                  <td class="px-2 py-1.5">${escapeHtml(st.guest_name || '—')}</td>
                  <td class="px-2 py-1.5 text-right font-mono">${st.posted_nights}</td>
                  <td class="px-2 py-1.5 text-right font-mono">${st.booked_nights}</td>
                  <td class="px-2 py-1.5 ${st.will_charge ? 'text-emerald-300' : 'text-slate-500'}">${st.will_charge ? 'Charge 1 night' : st.reason}</td>
                </tr>`).join('') : '<tr><td colspan="5" class="text-center py-3 text-slate-500">No occupied stays to charge.</td></tr>'}
            </tbody>
          </table>
        </div>
        <p class="text-[10px] text-slate-500 mt-2">Each night is posted once. The audit never bills more nights than the booking holds.</p>
      </div>
    `;

    const tbody = document.getElementById('tbody-night-audit-history');
    tbody.innerHTML = '';
    data.audit_history.forEach(h => {
      const tr = document.createElement('tr');
      tr.className = 'hover:bg-slate-800/40';
      tr.innerHTML = `
        <td class="px-4 py-3 font-mono text-white">${h.business_date}</td>
        <td class="px-4 py-3 font-mono text-indigo-400 font-bold">${h.new_business_date}</td>
        <td class="px-4 py-3 font-mono">${h.rooms_charged}</td>
        <td class="px-4 py-3 font-mono text-emerald-400">₹${h.total_room_revenue}</td>
        <td class="px-4 py-3 font-mono text-slate-400">₹${h.total_tax}</td>
        <td class="px-4 py-3 text-slate-300">${h.run_by}</td>
        <td class="px-4 py-3 text-center">
          <span class="px-2 py-0.5 text-[10px] font-bold rounded bg-emerald-500/20 text-emerald-300 uppercase">${h.status}</span>
        </td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error('Error loading night audit:', err);
  }
}

async function executeNightAudit() {
  const confirmMsg = 'Confirm execution of Night Audit?\n\n1. Post nightly room rent and 12% GST to all occupied folios\n2. Reconcile daily transactions\n3. Advance the property business date by 1 day';
  if (!confirm(confirmMsg)) return;

  try {
    const res = await api('/night-audit/run', { method: 'POST' });
    const s = res.summary;
    alert(`Night Audit completed successfully!\n\nRooms Charged: ${s.rooms_charged}\nRevenue Posted: ₹${s.room_revenue_posted}\nTaxes: ₹${s.taxes_posted}\nNew Business Date: ${s.new_business_date}`);

    const propRes = await api('/properties/current');
    currentProperty = propRes.property;
    updatePropertyUI();

    loadNightAuditData();
    loadDashboardData();
  } catch (err) {
    alert(err.message);
  }
}

// =========================================================
// 11. REPORTS & AUDIT
// =========================================================
function renderProfitLossReport(pl) {
  const summary = document.getElementById('profit-summary');
  if (!summary) return;
  const s = pl.summary;
  const card = (label, value, tone = 'text-white') => `
    <div class="p-3 bg-slate-800/60 rounded-xl border border-slate-700">
      <div class="text-[10px] uppercase font-bold text-slate-500">${label}</div>
      <div class="text-lg font-mono font-black mt-1 ${tone}">${money(value)}</div>
    </div>`;
  summary.innerHTML = [
    card('Revenue (excl. GST)', s.net_revenue),
    card('GST Collected', s.tax_collected, 'text-slate-300'),
    card('Expenses', s.total_expenses, 'text-rose-300'),
    card('Net Profit', s.net_profit, s.net_profit < 0 ? 'text-rose-400' : 'text-emerald-400'),
    card('Margin', s.margin_percent, s.margin_percent < 0 ? 'text-rose-400' : 'text-emerald-400')
  ].join('');
  summary.lastElementChild.querySelector('div:last-child').textContent =
    `${s.margin_percent < 0 ? '' : '+'}${s.margin_percent}%`;

  const tbody = document.getElementById('tbody-profit-monthly');
  if (!(pl.monthly || []).length) {
    tbody.innerHTML = '<tr><td colspan="4" class="text-center py-4 text-slate-500">No revenue or expenses in this period.</td></tr>';
  } else {
    tbody.innerHTML = pl.monthly.map(row => `
      <tr class="hover:bg-slate-800/40">
        <td class="px-3 py-2 font-mono text-slate-300">${row.month}</td>
        <td class="px-3 py-2 text-right font-mono text-emerald-300">${money(row.revenue)}</td>
        <td class="px-3 py-2 text-right font-mono text-rose-300">${money(row.expenses)}</td>
        <td class="px-3 py-2 text-right font-mono font-bold ${row.profit < 0 ? 'text-rose-400' : 'text-emerald-400'}">${money(row.profit)}</td>
      </tr>
    `).join('');
  }

  const expenseContainer = document.getElementById('expense-category-breakdown');
  if (expenseContainer) {
    expenseContainer.innerHTML = (pl.expenses_by_category || []).length
      ? pl.expenses_by_category.map(row => `
          <div class="flex justify-between items-center text-xs p-2.5 bg-slate-800/60 rounded-xl border border-slate-700/60">
            <div>
              <span class="font-bold text-white uppercase text-[11px]">${String(row.category).replace(/_/g, ' ')}</span>
              <span class="text-[10px] text-slate-400 ml-2">(${row.entries} entries)</span>
            </div>
            <span class="font-mono font-bold text-rose-300">${money(row.total)}</span>
          </div>`).join('')
      : '<div class="text-slate-500 text-xs">No expenses recorded in this period.</div>';
  }
}

async function loadPerformanceReport(from, to) {
  const summary = document.getElementById('performance-summary');
  if (!summary) return;
  try {
    const p = await api(`/reports/performance?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    const card = (label, value, note) => `<div class="p-3 bg-slate-800/60 border border-slate-700/60 rounded-xl"><div class="text-[10px] uppercase font-bold text-slate-500">${label}</div><div class="font-mono font-black text-white text-base">${value}</div><div class="text-[9px] text-slate-500">${note || ''}</div></div>`;
    summary.innerHTML = [
      card('Occupancy', `${p.occupancy.occupancy_percentage}%`, `${p.occupancy.occupied_room_nights} of ${p.occupancy.available_room_nights} room-nights`),
      card('ADR', `₹${Number(p.rates.adr).toLocaleString('en-IN')}`, 'Average daily rate'),
      card('RevPAR', `₹${Number(p.rates.revpar).toLocaleString('en-IN')}`, 'Revenue per available room'),
      card('Reservation conversion', `${p.reservations.conversion_rate}%`, `${p.reservations.created} created · ${p.reservations.cancelled} cancelled`),
      card('Guest requests', p.guest_requests.total, `${p.guest_requests.completed} completed`)
    ].join('');
    document.getElementById('performance-room-types').innerHTML = (p.room_types || []).length
      ? p.room_types.map(t => `<div class="flex justify-between p-2.5 bg-slate-800/40 rounded-lg border border-slate-700/50"><span class="text-slate-300">${t.room_type}</span><span class="font-mono text-white">${t.stays} stays · ₹${Number(t.net_revenue).toLocaleString('en-IN')}</span></div>`).join('')
      : '';
  } catch (err) {
    summary.innerHTML = `<div class="text-rose-400">${err.message}</div>`;
  }
}

async function downloadPerformanceCsv() {
  const from = document.getElementById('pl-from')?.value;
  const to = document.getElementById('pl-to')?.value;
  try {
    const res = await fetch(`/api/v1/reports/performance?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&format=csv`, {
      headers: { Authorization: `Bearer ${localStorage.getItem('nexuzy_token')}` }
    });
    if (!res.ok) throw new Error('Could not export performance report');
    const blob = await res.blob();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `hotel-performance-${from}-to-${to}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  } catch (err) {
    alert(err.message);
  }
}

async function loadReportsData() {
  try {
    const fromInput = document.getElementById('pl-from');
    const toInput = document.getElementById('pl-to');
    if (fromInput && !fromInput.value) {
      const now = new Date();
      fromInput.value = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10);
    }
    if (toInput && !toInput.value) toInput.value = new Date().toISOString().slice(0, 10);

    const pl = await api(`/reports/profit-loss?from=${encodeURIComponent(fromInput.value)}&to=${encodeURIComponent(toInput.value)}`);
    renderProfitLossReport(pl);
    loadPerformanceReport(fromInput.value, toInput.value);

    const revData = await api('/reports/revenue');
    const revContainer = document.getElementById('revenue-department-breakdown');
    revContainer.innerHTML = '';

    (revData.department_revenue || []).forEach(d => {
      const item = document.createElement('div');
      item.className = 'flex justify-between items-center text-xs p-2.5 bg-slate-800/60 rounded-xl border border-slate-700/60';
      item.innerHTML = `
        <div>
          <span class="font-bold text-white uppercase text-[11px]">${d.department.replace('_', ' ')}</span>
          <span class="text-[10px] text-slate-400 ml-2">(${d.transaction_count} txns)</span>
        </div>
        <div class="text-right">
          <span class="font-mono font-bold text-emerald-400">₹${(d.gross_amount || 0).toLocaleString()}</span>
        </div>
      `;
      revContainer.appendChild(item);
    });

    const taxData = await api('/reports/tax');
    const taxContainer = document.getElementById('gst-summary-breakdown');
    taxContainer.innerHTML = '';

    (taxData.gst_breakdown || []).forEach(t => {
      const item = document.createElement('div');
      item.className = 'flex justify-between items-center text-xs p-2.5 bg-slate-800/60 rounded-xl border border-slate-700/60';
      item.innerHTML = `
        <div>
          <span class="font-bold text-indigo-400 font-mono">${t.tax_rate}% GST Rate</span>
          <span class="text-[10px] text-slate-400 ml-2">Taxable: ₹${(t.taxable_value || 0).toLocaleString()}</span>
        </div>
        <div class="text-right font-mono">
          <div class="text-white font-bold">Total GST: ₹${(t.total_gst || 0).toLocaleString()}</div>
          <div class="text-[10px] text-slate-400">CGST: ₹${t.cgst} | SGST: ₹${t.sgst}</div>
        </div>
      `;
      taxContainer.appendChild(item);
    });

    const auditData = await api('/reports/audit');
    const tbody = document.getElementById('tbody-audit-logs');
    tbody.innerHTML = '';

    auditData.logs.forEach(l => {
      const tr = document.createElement('tr');
      tr.className = 'hover:bg-slate-800/40';
      tr.innerHTML = `
        <td class="px-4 py-2.5 font-mono text-slate-400 text-[11px]">${formatNexuzyDateTime(l.created_at)}</td>
        <td class="px-4 py-2.5 text-slate-300">${l.user_full_name || 'System'}</td>
        <td class="px-4 py-2.5 font-bold font-mono text-indigo-400 text-[11px]">${l.action}</td>
        <td class="px-4 py-2.5 uppercase text-[10px] text-slate-400">${l.entity_type}</td>
        <td class="px-4 py-2.5 text-slate-300 truncate max-w-xs text-[11px]">${l.details || '—'}</td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error('Error loading reports:', err);
  }
}

// =========================================================
// RESTAURANT ADVANCE TABLE BOOKINGS
// =========================================================
async function loadRestaurantBookings() {
  try {
    const [data, tablesData] = await Promise.all([
      api('/restaurant/bookings'),
      api('/restaurant/tables')
    ]);

    const tableSelect = document.getElementById('rb-table');
    if (tableSelect) {
      const current = tableSelect.value;
      tableSelect.innerHTML = '<option value="">No specific table</option>' + tablesData.tables.map(t =>
        `<option value="${t.id}">${t.table_number} · ${t.section || 'Main'} (${t.capacity} seats)</option>`
      ).join('');
      tableSelect.value = current;
    }

    document.getElementById('restaurant-booking-summary').textContent =
      `${data.summary.pending} pending · ${data.summary.confirmed} confirmed · ${data.summary.seated} seated`;

    const container = document.getElementById('restaurant-bookings-list');
    if (!data.bookings.length) {
      container.innerHTML = '<div class="text-slate-500 py-6 text-center">No advance table bookings yet.</div>';
      return;
    }

    container.innerHTML = data.bookings.map(b => {
      const statusColor = b.status === 'confirmed' ? 'text-emerald-300 bg-emerald-500/15'
        : b.status === 'seated' ? 'text-sky-300 bg-sky-500/15'
        : b.status === 'pending' ? 'text-amber-300 bg-amber-500/15'
        : 'text-slate-400 bg-slate-700/40';
      const canAct = ['pending', 'confirmed', 'seated'].includes(b.status);
      return `
        <div class="p-3 bg-slate-800/50 border border-slate-700 rounded-xl">
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div class="flex items-center gap-2">
                <span class="text-white font-bold">${escapeHtml(b.guest_name)}</span>
                <span class="font-mono text-[10px] text-indigo-300">${escapeHtml(b.booking_number)}</span>
                <span class="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${statusColor}">${String(b.status).replace(/_/g, ' ')}</span>
              </div>
              <div class="text-[11px] text-slate-400 mt-1">
                ${escapeHtml(b.guest_phone)} · ${escapeHtml(b.booking_date)} at ${escapeHtml(String(b.booking_time).slice(0, 5))} · ${escapeHtml(b.guest_count)} guest(s)
                ${b.table_number ? ` · Table ${escapeHtml(b.table_number)}` : ''}
              </div>
            </div>
            <div class="text-right">
              <div class="font-mono text-emerald-300">${money(b.advance_paid)}</div>
              <div class="text-[9px] uppercase text-slate-500">${String(b.payment_mode || 'no advance').replace(/_/g, ' ')}</div>
            </div>
          </div>
          <div class="flex flex-wrap gap-1.5 mt-2 pt-2 border-t border-slate-700">
            ${b.status === 'pending' ? `<button onclick="recordRestaurantBookingAdvance('${b.id}')" class="px-2 py-1 bg-emerald-600/20 text-emerald-300 rounded text-[10px] font-bold border border-emerald-500/30">Take Advance</button>` : ''}
            ${['pending', 'confirmed'].includes(b.status) ? `<button onclick="restaurantBookingAction('${b.id}', 'seat')" class="px-2 py-1 bg-sky-600/20 text-sky-300 rounded text-[10px] font-bold border border-sky-500/30">Seat Guest</button>` : ''}
            ${b.status === 'seated' ? `<button onclick="restaurantBookingAction('${b.id}', 'complete')" class="px-2 py-1 bg-indigo-600/20 text-indigo-300 rounded text-[10px] font-bold border border-indigo-500/30">Complete</button>` : ''}
            <button onclick="whatsappRestaurantBooking('${b.id}')" class="px-2 py-1 bg-slate-900 text-emerald-300 rounded text-[10px] font-bold border border-slate-700">WhatsApp</button>
            <button onclick="downloadRestaurantBookingReceipt('${b.id}')" class="px-2 py-1 bg-slate-900 text-slate-300 rounded text-[10px] font-bold border border-slate-700">Receipt PDF</button>
            ${canAct ? `<button onclick="cancelRestaurantBooking('${b.id}')" class="px-2 py-1 bg-rose-600/15 text-rose-300 rounded text-[10px] font-bold border border-rose-500/30">Cancel</button>` : ''}
          </div>
        </div>
      `;
    }).join('');
  } catch (err) {
    alert(err.message);
  }
}

async function handleRestaurantBookingSubmit(e) {
  e.preventDefault();
  const advance = Number(document.getElementById('rb-advance').value) || 0;
  if (advance <= 0 && !confirm('No advance entered. Save this booking as pending instead of confirmed?')) return;

  const payload = {
    guest_name: document.getElementById('rb-guest-name').value.trim(),
    guest_phone: document.getElementById('rb-phone').value.trim(),
    booking_date: document.getElementById('rb-date').value,
    booking_time: document.getElementById('rb-time').value,
    guest_count: Number(document.getElementById('rb-count').value),
    table_id: document.getElementById('rb-table').value || null,
    advance_amount: advance,
    payment_mode: document.getElementById('rb-mode').value,
    transaction_ref: document.getElementById('rb-ref').value.trim() || null,
    notes: document.getElementById('rb-notes').value.trim() || null
  };

  const key = crypto.randomUUID ? crypto.randomUUID() : String(Date.now());
  try {
    const res = await api('/restaurant/bookings', {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: JSON.stringify({ ...payload, idempotency_key: key })
    });
    alert(res.message + (res.receipt ? `\nReceipt: ${res.receipt.receipt_number}` : ''));
    e.target.reset();
    document.getElementById('rb-date').value = new Date().toISOString().slice(0, 10);
    document.getElementById('rb-time').value = '19:30';
    document.getElementById('rb-count').value = '2';
    document.getElementById('rb-advance').value = '0';
    loadRestaurantBookings();
    loadRestaurantPosData();
  } catch (err) {
    alert(err.message);
  }
}

async function recordRestaurantBookingAdvance(bookingId) {
  const amountStr = prompt('Advance amount to collect (₹):', '500');
  if (amountStr === null) return;
  const amount = Number(amountStr);
  if (!(amount > 0)) return alert('Enter a valid advance amount.');
  const mode = prompt('Payment mode: cash / upi / bank / netbanking / card', 'upi');
  if (!mode) return;
  const ref = prompt('Payment reference (optional):', '') || null;
  try {
    const res = await api(`/restaurant/bookings/${bookingId}/advance`, {
      method: 'POST',
      body: JSON.stringify({ amount, payment_mode: mode, transaction_ref: ref })
    });
    alert(`${res.message}\nReceipt: ${res.receipt.receipt_number}`);
    loadRestaurantBookings();
  } catch (err) {
    alert(err.message);
  }
}

async function restaurantBookingAction(bookingId, action) {
  try {
    const res = await api(`/restaurant/bookings/${bookingId}/${action}`, { method: 'POST', body: '{}' });
    alert(res.message);
    loadRestaurantBookings();
    loadRestaurantPosData();
  } catch (err) {
    alert(err.message);
  }
}

async function cancelRestaurantBooking(bookingId) {
  const reason = prompt('Cancellation reason:', 'Guest cancelled the booking');
  if (!reason) return;
  const refundStr = prompt('Refund amount from advance (₹, 0 for none):', '0');
  if (refundStr === null) return;
  try {
    const res = await api(`/restaurant/bookings/${bookingId}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason, refund_amount: Number(refundStr) || 0 })
    });
    alert(res.message + (res.refund ? `\nRefund ${res.refund.receipt_number}: ${money(res.refund.amount)}` : ''));
    loadRestaurantBookings();
  } catch (err) {
    alert(err.message);
  }
}

async function whatsappRestaurantBooking(bookingId) {
  try {
    const share = await api(`/restaurant/bookings/${bookingId}/whatsapp`);
    window.open(share.url, '_blank', 'noopener');
  } catch (err) {
    alert(err.message);
  }
}

async function downloadRestaurantBookingReceipt(bookingId) {
  await downloadAuthorizedFile(`/restaurant/bookings/${bookingId}/receipt/pdf`, 'restaurant-booking-receipt.pdf');
}

async function whatsappRestaurantBill() {
  if (!currentRestaurantBill) return alert('No restaurant bill loaded.');
  const phone = prompt('Guest WhatsApp number (with country code, e.g. 919876543210):');
  if (!phone) return;
  try {
    const share = await api(`/restaurant/orders/${currentRestaurantBill.id}/whatsapp?phone=${encodeURIComponent(phone)}`);
    await downloadAuthorizedFile(
      `/restaurant/orders/${currentRestaurantBill.id}/bill/pdf`,
      `${currentRestaurantBill.bill_number}.pdf`
    );
    window.open(share.url, '_blank', 'noopener');
  } catch (err) {
    alert(err.message);
  }
}

// =========================================================
// 12. SETTINGS, BACKUP, MAIL & GOOGLE DRIVE
// =========================================================
// Booking-type feature toggles (Hourly Stay / Same-Day Stay) come from the
// property settings on the server. The UI only shows what the server allows.
let bookingOptions = null;
const BOOKING_TYPE_LABELS = { overnight: 'Overnight', hourly: 'Hourly Stay', same_day: 'Same-Day Stay' };

function fillBookingTypeSelect(id, selected) {
  const select = document.getElementById(id);
  if (!select) return;
  const opts = bookingOptions || {};
  const allowed = ['overnight'];
  if (opts.hourly_stay_enabled) allowed.push('hourly');
  if (opts.same_day_enabled) allowed.push('same_day');
  const current = allowed.includes(selected) ? selected : 'overnight';
  select.innerHTML = allowed.map(type => `<option value="${type}">${BOOKING_TYPE_LABELS[type]}</option>`).join('');
  select.value = current;
}

function applyBookingOptionsUi() {
  const opts = bookingOptions || {};
  const hourlyBtn = document.getElementById('btn-quick-hourly');
  if (hourlyBtn) hourlyBtn.classList.toggle('hidden', !opts.hourly_stay_enabled);
  const sameDayBtn = document.getElementById('btn-quick-sameday');
  if (sameDayBtn) sameDayBtn.classList.toggle('hidden', !opts.same_day_enabled);
  const anyEnabled = Boolean(opts.hourly_stay_enabled || opts.same_day_enabled);
  const walkinWrap = document.getElementById('walkin-booking-type-wrap');
  if (walkinWrap) walkinWrap.classList.toggle('hidden', !anyEnabled);
  const resvWrap = document.getElementById('res-booking-type-wrap');
  if (resvWrap) resvWrap.classList.toggle('hidden', !anyEnabled);
  const walkinType = document.getElementById('walkin-booking-type');
  if (walkinType) {
    fillBookingTypeSelect('walkin-booking-type', walkinType.value || 'overnight');
    if (typeof onWalkInBookingTypeChange === 'function') onWalkInBookingTypeChange();
  }
  const resvType = document.getElementById('res-booking-type');
  if (resvType) {
    fillBookingTypeSelect('res-booking-type', resvType.value || 'overnight');
    if (typeof onResvBookingTypeChange === 'function') onResvBookingTypeChange();
  }
}

async function loadBookingOptions() {
  try {
    bookingOptions = await api('/stays/booking-options');
  } catch (err) {
    bookingOptions = { hourly_stay_enabled: false, same_day_enabled: false };
  }
  applyBookingOptionsUi();
  return bookingOptions;
}

async function loadSettingsData() {
  if (typeof loadWebsiteIntegration === 'function') loadWebsiteIntegration();
  try {
    const data = await api('/settings');
    const p = data.property || {};
    const smtp = data.smtp || {};
    const gdrive = data.gdrive || {};

    // Populate Hotel profile form
    document.getElementById('edit-hotel-name').value = p.name || '';
    document.getElementById('edit-hotel-address').value = p.address || '';
    document.getElementById('edit-hotel-city').value = p.city || '';
    document.getElementById('edit-hotel-state').value = p.state || '';
    document.getElementById('edit-hotel-country').value = p.country || 'India';
    document.getElementById('edit-hotel-phone').value = p.phone || '';
    document.getElementById('edit-hotel-email').value = p.email || '';
    document.getElementById('edit-hotel-gstin').value = p.gstin || '';
    document.getElementById('edit-bank-name').value = p.bank_name || '';
    document.getElementById('edit-bank-acc').value = p.bank_account_number || '';
    document.getElementById('edit-bank-ifsc').value = p.bank_ifsc || '';
    document.getElementById('edit-upi-id').value = p.upi_id || '';
    document.getElementById('edit-country-code').value = p.phone_country_code || '91';

    // Populate SMTP form
    document.getElementById('smtp-host').value = smtp.host || '';
    document.getElementById('smtp-port').value = smtp.port || 587;
    document.getElementById('smtp-user').value = smtp.user || '';
    document.getElementById('smtp-pass').value = smtp.pass || '';
    document.getElementById('smtp-from').value = smtp.from_email || '';
    document.getElementById('smtp-secure').checked = Boolean(smtp.secure);

    // Populate Google Drive form
    const driveMode = document.getElementById('gdrive-mode');
    if (driveMode) driveMode.value = gdrive.mode === 'api' ? 'api' : 'desktop';
    const desktopFolder = document.getElementById('gdrive-desktop-folder');
    if (desktopFolder) desktopFolder.value = gdrive.desktop_folder || '';
    document.getElementById('gdrive-folder-id').value = gdrive.folder_id || '';
    const desktopFolderId = document.getElementById('gdrive-folder-id-desktop');
    if (desktopFolderId) desktopFolderId.value = gdrive.folder_id || '';
    document.getElementById('gdrive-enabled').checked = Boolean(gdrive.enabled);
    const autoEntry = document.getElementById('gdrive-auto-entry');
    if (autoEntry) autoEntry.checked = gdrive.auto_every_entry !== false;
    const keyField = document.getElementById('gdrive-service-account');
    if (keyField) keyField.value = '';
    if (typeof updateGDriveModeFields === 'function') updateGDriveModeFields();
    const badge = document.getElementById('gdrive-status-badge');
    const lastSize = gdrive.last_file_size ? ` · ${(Number(gdrive.last_file_size) / 1024).toFixed(1)} KB` : '';
    badge.textContent = `Status: ${gdrive.status || 'Not configured'}${gdrive.last_sync ? ` (Last sync: ${gdrive.last_sync.slice(0, 16)}${lastSize})` : ''}${gdrive.mode === 'api' && gdrive.has_key ? ' · key saved' : ''}${gdrive.last_error ? ` · ${gdrive.last_error}` : ''}`;
    loadGDriveFiles();

    const logoPreview = document.getElementById('settings-logo-preview');
    if (logoPreview) logoPreview.src = p.logo_url || '/logo.png';

    const signaturePreview = document.getElementById('settings-signature-preview');
    if (signaturePreview) {
      signaturePreview.src = p.signature_url || '';
      signaturePreview.classList.toggle('hidden', !p.signature_url);
    }
    const signatoryName = document.getElementById('settings-signatory-name');
    if (signatoryName) signatoryName.value = p.signatory_name || '';
    const signatoryTitle = document.getElementById('settings-signatory-title');
    if (signatoryTitle) signatoryTitle.value = p.signatory_title || '';
    const billNote = document.getElementById('edit-bill-note');
    if (billNote) billNote.value = p.bill_note || '';
    const websiteName = document.getElementById('edit-hotel-website-name');
    if (websiteName) websiteName.value = p.website_name || '';
    const websiteUrl = document.getElementById('edit-hotel-website-url');
    if (websiteUrl) websiteUrl.value = p.website_url || '';

    // Hotel timings, invoice terms and the invoice reference settings.
    const setValue = (id, value) => { const el = document.getElementById(id); if (el) el.value = value; };
    setValue('edit-checkin-time', p.checkin_time || '10:00');
    setValue('edit-checkout-time', p.checkout_time || '09:30');
    setValue('edit-invoice-terms', p.invoice_terms || '');
    setValue('edit-invoice-prefix', p.invoice_prefix || 'INV');
    setValue('edit-invoice-date-format', p.invoice_date_format || 'DDMMYYYY');
    setValue('edit-invoice-start', p.invoice_start_number || 1);
    setValue('edit-invoice-padding', p.invoice_sequence_padding || 3);
    setValue('edit-invoice-reset', p.invoice_reset || 'daily');
    const advanceRoom = document.getElementById('edit-advance-bill-show-room');
    if (advanceRoom) advanceRoom.checked = Number(p.advance_bill_show_room ?? 1) !== 0;
    const groupRoom = document.getElementById('edit-group-bill-show-room');
    if (groupRoom) groupRoom.checked = Number(p.group_advance_bill_show_room ?? 1) !== 0;
    const bookingEdit = document.getElementById('edit-booking-edit-enabled');
    if (bookingEdit) bookingEdit.checked = Number(p.booking_edit_enabled ?? 0) !== 0;
    const generateBillToggle = document.getElementById('edit-generate-bill-enabled');
    if (generateBillToggle) generateBillToggle.checked = Number(p.generate_bill_enabled ?? 1) !== 0;
    const setChecked = (id, value) => { const el = document.getElementById(id); if (el) el.checked = Boolean(value); };
    setChecked('edit-hourly-enabled', Number(p.hourly_stay_enabled) === 1);
    setChecked('edit-sameday-enabled', Number(p.same_day_enabled) === 1);
    setChecked('edit-hourly-custom-duration', Number(p.hourly_custom_duration_enabled) === 1);
    setValue('edit-hourly-base-price', p.hourly_base_price ?? 0);
    setValue('edit-hourly-min-hours', p.hourly_min_hours ?? 1);
    setValue('edit-hourly-max-hours', p.hourly_max_hours ?? 12);
    setValue('edit-hourly-extra-price', p.hourly_extra_hour_price ?? 0);
    setValue('edit-hourly-grace', p.hourly_grace_minutes ?? 15);
    setValue('edit-hourly-late-charge', p.hourly_late_checkout_charge ?? 0);
    setValue('edit-sameday-rate', p.same_day_rate ?? 0);
    setValue('edit-sameday-checkin', p.same_day_checkin_time || p.checkin_time || '09:00');
    setValue('edit-sameday-checkout', p.same_day_checkout_time || p.checkout_time || '18:00');
    setValue('edit-sameday-late-charge', p.same_day_late_checkout_charge ?? 0);
    setValue('edit-sameday-grace', p.same_day_grace_minutes ?? 15);
    if (typeof loadBookingOptions === 'function') loadBookingOptions();

    if (typeof populateTaxSettings === 'function') populateTaxSettings(p);

    // Load every settings card on its own. One slow or failed card must never
    // block the health, staff, About, website or loyalty panels.
    const jobs = [
      ['network', typeof loadNetworkSettings === 'function' ? loadNetworkSettings : null],
      ['health', typeof loadSystemHealth === 'function' ? loadSystemHealth : null],
      ['staff', typeof loadStaffUsers === 'function' ? loadStaffUsers : null],
      ['about', typeof loadAboutApp === 'function' ? loadAboutApp : null],
      ['website', typeof loadWebsiteIntegration === 'function' ? loadWebsiteIntegration : null],
      ['loyalty', typeof loadLoyaltySettings === 'function' ? loadLoyaltySettings : null],
      ['cloud', typeof loadCloudSettings === 'function' ? loadCloudSettings : null]
    ];
    await Promise.all(jobs.map(async ([name, fn]) => {
      if (!fn) return;
      try { await fn(); } catch (err) { console.warn(`Settings ${name} panel:`, err); }
    }));
  } catch (err) {
    console.error('Error loading settings:', err);
    ['system-health-container', 'about-app-container'].forEach(id => {
      const el = document.getElementById(id);
      if (el && /Loading/.test(el.textContent || '')) el.innerHTML = '<div class="text-rose-400 text-xs">Could not load settings. ' + escapeHtml(err.message || 'Check the server.') + '</div>';
    });
  }
}

async function handleSaveHotelProfile(e) {
  e.preventDefault();
  const payload = {
    name: document.getElementById('edit-hotel-name').value,
    address: document.getElementById('edit-hotel-address').value.trim(),
    city: document.getElementById('edit-hotel-city').value.trim(),
    state: document.getElementById('edit-hotel-state').value.trim(),
    country: document.getElementById('edit-hotel-country').value.trim(),
    phone: document.getElementById('edit-hotel-phone').value,
    email: document.getElementById('edit-hotel-email').value.trim(),
    website_name: document.getElementById('edit-hotel-website-name') ? document.getElementById('edit-hotel-website-name').value.trim() : undefined,
    website_url: document.getElementById('edit-hotel-website-url') ? document.getElementById('edit-hotel-website-url').value.trim() : undefined,
    gstin: document.getElementById('edit-hotel-gstin').value,
    bank_name: document.getElementById('edit-bank-name').value,
    bank_account_number: document.getElementById('edit-bank-acc').value,
    bank_ifsc: document.getElementById('edit-bank-ifsc').value,
    upi_id: document.getElementById('edit-upi-id').value,
    phone_country_code: document.getElementById('edit-country-code').value,
    bill_note: document.getElementById('edit-bill-note') ? document.getElementById('edit-bill-note').value.trim() : undefined,
    checkin_time: document.getElementById('edit-checkin-time') ? document.getElementById('edit-checkin-time').value || undefined : undefined,
    checkout_time: document.getElementById('edit-checkout-time') ? document.getElementById('edit-checkout-time').value || undefined : undefined,
    invoice_terms: document.getElementById('edit-invoice-terms') ? document.getElementById('edit-invoice-terms').value.trim() : undefined,
    invoice_prefix: document.getElementById('edit-invoice-prefix') ? (document.getElementById('edit-invoice-prefix').value.trim().toUpperCase() || undefined) : undefined,
    invoice_date_format: document.getElementById('edit-invoice-date-format') ? document.getElementById('edit-invoice-date-format').value : undefined,
    invoice_start_number: document.getElementById('edit-invoice-start') ? Number(document.getElementById('edit-invoice-start').value) || 1 : undefined,
    invoice_sequence_padding: document.getElementById('edit-invoice-padding') ? Number(document.getElementById('edit-invoice-padding').value) || 3 : undefined,
    invoice_reset: document.getElementById('edit-invoice-reset') ? document.getElementById('edit-invoice-reset').value : undefined,
    advance_bill_show_room: document.getElementById('edit-advance-bill-show-room')
      ? document.getElementById('edit-advance-bill-show-room').checked : undefined,
    group_advance_bill_show_room: document.getElementById('edit-group-bill-show-room')
      ? document.getElementById('edit-group-bill-show-room').checked : undefined,
    booking_edit_enabled: document.getElementById('edit-booking-edit-enabled')
      ? document.getElementById('edit-booking-edit-enabled').checked : undefined,
    generate_bill_enabled: document.getElementById('edit-generate-bill-enabled')
      ? document.getElementById('edit-generate-bill-enabled').checked : undefined,
    hourly_stay_enabled: document.getElementById('edit-hourly-enabled') ? document.getElementById('edit-hourly-enabled').checked : undefined,
    hourly_base_price: document.getElementById('edit-hourly-base-price') ? Number(document.getElementById('edit-hourly-base-price').value || 0) : undefined,
    hourly_min_hours: document.getElementById('edit-hourly-min-hours') ? Number(document.getElementById('edit-hourly-min-hours').value || 1) : undefined,
    hourly_max_hours: document.getElementById('edit-hourly-max-hours') ? Number(document.getElementById('edit-hourly-max-hours').value || 12) : undefined,
    hourly_extra_hour_price: document.getElementById('edit-hourly-extra-price') ? Number(document.getElementById('edit-hourly-extra-price').value || 0) : undefined,
    hourly_grace_minutes: document.getElementById('edit-hourly-grace') ? Number(document.getElementById('edit-hourly-grace').value || 0) : undefined,
    hourly_late_checkout_charge: document.getElementById('edit-hourly-late-charge') ? Number(document.getElementById('edit-hourly-late-charge').value || 0) : undefined,
    hourly_custom_duration_enabled: document.getElementById('edit-hourly-custom-duration') ? document.getElementById('edit-hourly-custom-duration').checked : undefined,
    same_day_enabled: document.getElementById('edit-sameday-enabled') ? document.getElementById('edit-sameday-enabled').checked : undefined,
    same_day_rate: document.getElementById('edit-sameday-rate') ? Number(document.getElementById('edit-sameday-rate').value || 0) : undefined,
    same_day_checkin_time: document.getElementById('edit-sameday-checkin') ? document.getElementById('edit-sameday-checkin').value || undefined : undefined,
    same_day_checkout_time: document.getElementById('edit-sameday-checkout') ? document.getElementById('edit-sameday-checkout').value || undefined : undefined,
    same_day_late_checkout_charge: document.getElementById('edit-sameday-late-charge') ? Number(document.getElementById('edit-sameday-late-charge').value || 0) : undefined,
    same_day_grace_minutes: document.getElementById('edit-sameday-grace') ? Number(document.getElementById('edit-sameday-grace').value || 0) : undefined
  };

  try {
    const res = await api('/settings/property', {
      method: 'PATCH',
      body: JSON.stringify(payload)
    });
    alert(res.message);
    currentProperty = res.property;
    if (currentUser && res.property) {
      currentUser.booking_edit_enabled = Number(res.property.booking_edit_enabled || 0);
      currentUser.generate_bill_enabled = res.property.generate_bill_enabled === undefined ? 1 : Number(res.property.generate_bill_enabled);
    }
    updatePropertyUI();
    if (typeof loadBookingOptions === 'function') await loadBookingOptions();
  } catch (err) {
    alert(err.message);
  }
}

// Port 465 is implicit TLS and port 587 upgrades with STARTTLS, so the checkbox
// follows the port instead of leaving a TLS port configured as plaintext.
function syncSmtpSecureFromPort() {
  const portInput = document.getElementById('smtp-port');
  const secure = document.getElementById('smtp-secure');
  if (!portInput || !secure) return;
  const port = Number(portInput.value);
  if (port === 465) secure.checked = true;
  else if (port === 587) secure.checked = false;
}

async function handleSaveSmtpSettings(e) {
  e.preventDefault();
  const payload = {
    host: document.getElementById('smtp-host').value.trim(),
    port: document.getElementById('smtp-port').value,
    user: document.getElementById('smtp-user').value.trim(),
    pass: document.getElementById('smtp-pass').value,
    from_email: document.getElementById('smtp-from').value.trim(),
    secure: document.getElementById('smtp-secure').checked
  };

  try {
    const res = await api('/settings/smtp', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    await loadSettingsData();
    alert(res.message);
  } catch (err) {
    alert(err.message);
  }
}

async function handleSendTestEmail() {
  const from = (document.getElementById('smtp-from')?.value || '').trim();
  const target = prompt('Enter recipient email address to send test email:', from);
  if (!target) return;

  try {
    const res = await api('/settings/test-email', {
      method: 'POST',
      body: JSON.stringify({ target_email: target.trim() })
    });
    alert(res.message);
  } catch (err) {
    // The mail server's own reply explains a rejection (full mailbox, sending
    // limit, sender not allowed); show it instead of only a summary.
    const detail = err.data && err.data.detail ? `\n\nMail server said: ${err.data.detail}` : '';
    alert(err.message + detail);
  }
}

function updateGDriveModeFields() {
  const mode = document.getElementById('gdrive-mode');
  const desktop = document.getElementById('gdrive-desktop-fields');
  const api = document.getElementById('gdrive-api-fields');
  const isDesktop = !mode || mode.value === 'desktop';
  if (desktop) desktop.classList.toggle('hidden', !isDesktop);
  if (api) api.classList.toggle('hidden', isDesktop);
}

// Keep the one folder ID field in step when the same value is shown in both
// methods. The API method needs it; the folder method may keep it as a note.
function syncGDriveFolderId(source) {
  const target = document.getElementById(source === 'gdrive-folder-id' ? 'gdrive-folder-id-desktop' : 'gdrive-folder-id');
  if (target && target.value !== source.value) target.value = source.value;
}

async function handleSaveGDriveSettings(e) {
  e.preventDefault();
  const mode = document.getElementById('gdrive-mode').value;
  const folderField = mode === 'api' ? 'gdrive-folder-id' : 'gdrive-folder-id-desktop';
  const payload = {
    mode,
    desktop_folder: mode === 'desktop' ? document.getElementById('gdrive-desktop-folder').value.trim() : '',
    folder_id: (document.getElementById(folderField) || {}).value ? document.getElementById(folderField).value.trim() : '',
    enabled: document.getElementById('gdrive-enabled').checked,
    auto_every_entry: document.getElementById('gdrive-auto-entry') ? document.getElementById('gdrive-auto-entry').checked : true,
    service_account_json: mode === 'api' ? ((document.getElementById('gdrive-service-account') || {}).value || '') : ''
  };

  try {
    const res = await api('/settings/gdrive', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    alert(res.message);
    loadSettingsData();
  } catch (err) {
    alert(err.message);
  }
}

async function handleSyncGDriveNow() {
  try {
    const res = await api('/backup/gdrive-sync', { method: 'POST', body: '{}' });
    alert(res.message);
    loadSettingsData();
  } catch (err) {
    alert(err.message);
  }
}

// Reads the real .nxp files in the shared Drive folder. Nothing is listed when
// the service account key or folder is missing.
async function loadGDriveFiles() {
  const select = document.getElementById('gdrive-file-select');
  if (!select) return;
  try {
    const res = await api('/backup/gdrive-files');
    const files = res.files || [];
    select.innerHTML = files.length
      ? files.map(file => `<option value="${file.id}">${file.name} — ${file.createdTime ? new Date(file.createdTime).toLocaleString() : 'date unknown'}${file.size ? ` (${(Number(file.size) / 1024).toFixed(1)} KB)` : ''}</option>`).join('')
      : '<option value="">No .nxp backup found in that Google Drive folder</option>';
  } catch (err) {
    select.innerHTML = `<option value="">${err.message}</option>`;
  }
}

async function restoreGDriveBackup() {
  const select = document.getElementById('gdrive-file-select');
  const fileId = select ? select.value : '';
  if (!fileId) return alert('Choose a Google Drive backup first.');
  if (!confirm('Restore this Google Drive backup? It replaces all current PMS data. Export a local backup first if you are not sure.')) return;
  try {
    const res = await api('/backup/gdrive-restore', { method: 'POST', body: JSON.stringify({ file_id: fileId }) });
    alert(res.message);
    if (typeof loadDashboardData === 'function') loadDashboardData();
  } catch (err) {
    alert(err.message);
  }
}

// ---------- Hotel logo (admin) ----------
async function uploadHotelLogo() {
  const input = document.getElementById('hotel-logo-input');
  if (!input || !input.files.length) return alert('Choose a PNG, JPG or WebP image first.');
  const file = input.files[0];

  try {
    const dataUrl = await readImageFileAsDataUrl(file);
    const res = await api('/settings/logo', {
      method: 'POST',
      body: JSON.stringify({ data_url: dataUrl })
    });
    alert(res.message);
    const preview = document.getElementById('settings-logo-preview');
    if (preview) preview.src = res.logo_url;
    const header = document.getElementById('header-logo');
    if (header) header.src = res.logo_url;
    // Only the hotel logo changes. The browser tab icon and the application
    // icon stay the Nexuzy PMS mark, so a logo upload never rebrands the app.
    if (currentProperty) currentProperty.logo_url = res.logo_url;
  } catch (err) {
    alert(err.message);
  }
}

async function resetHotelLogo() {
  if (!confirm('Reset the hotel logo to the Nexuzy default mark?')) return;
  try {
    const res = await api('/settings/logo', { method: 'DELETE' });
    alert(res.message);
    const preview = document.getElementById('settings-logo-preview');
    if (preview) preview.src = res.logo_url;
    const header = document.getElementById('header-logo');
    if (header) header.src = res.logo_url;
    if (currentProperty) currentProperty.logo_url = res.logo_url;
  } catch (err) {
    alert(err.message);
  }
}

// ---------- Owner/manager signature (admin) ----------
async function saveHotelSignature() {
  const name = document.getElementById('settings-signatory-name');
  const title = document.getElementById('settings-signatory-title');
  const input = document.getElementById('hotel-signature-input');
  const hasName = Boolean(name && name.value.trim());
  const hasImage = Boolean(input && input.files.length);
  if (!hasName && !hasImage) {
    return alert('Type the signatory name or choose a signature image first.');
  }

  const payload = {
    signatory_name: name ? name.value.trim() : '',
    signatory_title: title ? title.value.trim() : ''
  };

  try {
    if (hasImage) payload.data_url = await readImageFileAsDataUrl(input.files[0]);
    const res = await api('/settings/signature', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    alert(res.message);
    const preview = document.getElementById('settings-signature-preview');
    if (preview) {
      preview.src = res.signature_url || '';
      preview.classList.toggle('hidden', !res.signature_url);
    }
    if (input) input.value = '';
    if (currentProperty) {
      currentProperty.signature_url = res.signature_url;
      currentProperty.signatory_name = res.signatory_name;
      currentProperty.signatory_title = res.signatory_title;
    }
  } catch (err) {
    alert(err.message);
  }
}

async function resetHotelSignature() {
  if (!confirm('Remove the signature and signatory details from PDF bills?')) return;
  try {
    const res = await api('/settings/signature', { method: 'DELETE' });
    alert(res.message);
    const preview = document.getElementById('settings-signature-preview');
    if (preview) {
      preview.src = '';
      preview.classList.add('hidden');
    }
    const name = document.getElementById('settings-signatory-name');
    if (name) name.value = '';
    const title = document.getElementById('settings-signatory-title');
    if (title) title.value = '';
    const input = document.getElementById('hotel-signature-input');
    if (input) input.value = '';
    if (currentProperty) {
      currentProperty.signature_url = null;
      currentProperty.signatory_name = null;
      currentProperty.signatory_title = null;
    }
  } catch (err) {
    alert(err.message);
  }
}

async function createDesktopShortcut() {
  try {
    const res = await api('/setup/shortcut', { method: 'POST', body: '{}' });
    alert(`${res.message}\n${res.path}`);
  } catch (err) {
    alert(err.message);
  }
}

// Restore from uploaded .nxp file
async function handleRestoreNxpFile() {
  const fileInput = document.getElementById('nxp-file-input');
  if (!fileInput.files.length) {
    alert('Please select a .nxp package file to restore.');
    return;
  }

  const confirmRestore = confirm('WARNING: Restoring will overwrite all current data with the contents of this .nxp backup package.\n\nDo you want to proceed?');
  if (!confirmRestore) return;

  const file = fileInput.files[0];
  const reader = new FileReader();

  reader.onload = async (e) => {
    try {
      const parsedData = JSON.parse(e.target.result);
      const res = await api('/backup/restore-nxp', {
        method: 'POST',
        body: JSON.stringify(parsedData)
      });
      alert(res.message);
      location.reload();
    } catch (err) {
      alert(`Restore failed: ${err.message}`);
    }
  };

  reader.readAsText(file);
}

// =========================================================
// APPEARANCE THEMES
// Each theme re-maps the design tokens in themes.css. Only the choice
// (and the Glass fine-tuning) is stored, per browser, in localStorage.
// =========================================================
const UI_THEMES = {
  classic: {
    label: 'Classic',
    hint: 'Blue on soft grey, 10px corners',
    page: '#F6F8FB', card: '#FFFFFF', ink: '#1D2433', primary: '#1E6FD9', accent: '#E8F0FC'
  },
  flat: {
    label: '2D Flat',
    hint: 'Coral and yellow, hard ink borders',
    page: '#FFF3D6', card: '#FFFFFF', ink: '#111111', primary: '#FF5A5F', accent: '#FFD84D'
  },
  professional: {
    label: 'Professional',
    hint: 'Deep teal, serif headings, sharp corners',
    page: '#FBFAF7', card: '#FFFFFF', ink: '#1A1A1A', primary: '#0F3D3E', accent: '#EEF1EE'
  },
  '3d': {
    label: '3D',
    hint: 'Violet gradients with raised buttons',
    page: 'linear-gradient(160deg,#ECE7FF,#D3E6FF)', card: '#FFFFFF', ink: '#231B4D', primary: '#6C4CF1', accent: '#ECE7FF'
  },
  glass: {
    label: 'Glass',
    hint: 'Frosted blue panels over a deep glow',
    page: 'linear-gradient(135deg,#1B2A41,#0B1320)', card: 'rgba(255,255,255,.22)', ink: '#FFFFFF', primary: '#4A78B5', accent: '#6F9BD1'
  }
};

const GLASS_DEFAULTS = {
  glow1: '#4A78B5', glow2: '#6F9BD1', glow3: '#2F5486',
  bg1: '#1B2A41', bg2: '#0B1320', text: '#FFFFFF', blur: 22, opacity: 14
};

const GLASS_PRESETS = {
  Frost: { ...GLASS_DEFAULTS },
  Smoke: { glow1: '#7B8494', glow2: '#98A2B3', glow3: '#566074', bg1: '#2A2F3A', bg2: '#0F1218', text: '#FFFFFF', blur: 22, opacity: 14 },
  Sand: { glow1: '#C9A77C', glow2: '#E0C9A6', glow3: '#A98763', bg1: '#4A3A2C', bg2: '#1C1510', text: '#FFFFFF', blur: 22, opacity: 14 },
  Ocean: { glow1: '#2AA5B5', glow2: '#4CC3CF', glow3: '#1F7F94', bg1: '#0D3B4A', bg2: '#051A22', text: '#FFFFFF', blur: 22, opacity: 14 },
  Forest: { glow1: '#5F9A78', glow2: '#82B898', glow3: '#417A5A', bg1: '#183A2C', bg2: '#08170F', text: '#FFFFFF', blur: 22, opacity: 14 }
};

function getGlassSettings() {
  try {
    const stored = JSON.parse(localStorage.getItem('nexuzy_glass') || '{}');
    return Object.assign({}, GLASS_DEFAULTS, stored || {});
  } catch (err) {
    return { ...GLASS_DEFAULTS };
  }
}

function saveGlassSettings(settings) {
  localStorage.setItem('nexuzy_glass', JSON.stringify(settings));
}

function applyGlassSettings(settings) {
  const style = document.documentElement.style;
  style.setProperty('--glass-glow-1', settings.glow1);
  style.setProperty('--glass-glow-2', settings.glow2);
  style.setProperty('--glass-glow-3', settings.glow3);
  style.setProperty('--glass-bg-1', settings.bg1);
  style.setProperty('--glass-bg-2', settings.bg2);
  style.setProperty('--glass-blur', `${Number(settings.blur) || 0}px`);
  style.setProperty('--glass-opacity', String((Number(settings.opacity) || 14) / 100));
  if (settings.text) style.setProperty('--text', settings.text);
  else style.removeProperty('--text');
}

function fillGlassControls(settings) {
  const panel = document.getElementById('glass-controls');
  if (!panel) return;
  panel.querySelectorAll('[data-glass-key]').forEach(input => {
    const key = input.dataset.glassKey;
    if (settings[key] === undefined) return;
    input.value = settings[key];
  });
  const blurValue = document.getElementById('glass-blur-value');
  if (blurValue) blurValue.textContent = `${settings.blur} px`;
  const opacityValue = document.getElementById('glass-opacity-value');
  if (opacityValue) opacityValue.textContent = `${settings.opacity}%`;
}

function readGlassControls() {
  const settings = getGlassSettings();
  const panel = document.getElementById('glass-controls');
  if (!panel) return settings;
  panel.querySelectorAll('[data-glass-key]').forEach(input => {
    const key = input.dataset.glassKey;
    settings[key] = key === 'blur' || key === 'opacity' ? Number(input.value) : input.value;
  });
  return settings;
}

function resetGlassSettings() {
  saveGlassSettings({ ...GLASS_DEFAULTS });
  fillGlassControls(GLASS_DEFAULTS);
  applyGlassSettings(GLASS_DEFAULTS);
}

function applyUiTheme(name, keepMode) {
  const theme = UI_THEMES[name] ? name : 'classic';
  // The hotel owns its look. A change by an administrator is saved for every
  // staff screen instead of only this browser.
  if (!keepMode && currentUser && currentUser.role === 'admin' && currentProperty) {
    currentProperty.ui_theme = theme;
    api('/properties/current', { method: 'PATCH', body: JSON.stringify({ ui_theme: theme }) }).catch(err => {
      console.warn('Theme was applied here but not saved for the hotel:', err.message);
    });
  }
  document.documentElement.setAttribute('data-ui-theme', theme);
  localStorage.setItem('nexuzy_ui_theme', theme);
  // Every theme is designed on its own palette, so picking one shows it as
  // intended instead of inheriting the separate dark-mode toggle. Glass is a
  // dark design: light mode painted its white ink on a light page, so it was
  // unreadable. Glass always uses dark mode.
  if (typeof applyTheme === 'function') {
    if (theme === 'glass') applyTheme('dark');
    else if (!keepMode) applyTheme('light');
  }

  const glassSettings = getGlassSettings();
  if (theme === 'glass') {
    applyGlassSettings(glassSettings);
  } else {
    // The Glass text colour is written inline on <html>; leaving it behind
    // would paint every other theme's text white on white.
    document.documentElement.style.removeProperty('--text');
  }

  document.querySelectorAll('[data-ui-theme-option]').forEach(option => {
    const selected = option.dataset.uiThemeOption === theme;
    option.setAttribute('aria-pressed', selected ? 'true' : 'false');
  });

  const badge = document.getElementById('appearance-theme-name');
  if (badge) badge.textContent = UI_THEMES[theme].label;

  const controls = document.getElementById('glass-controls');
  if (controls) {
    controls.classList.toggle('hidden', theme !== 'glass');
    fillGlassControls(glassSettings);
  }
}

function renderThemePicker() {
  const host = document.getElementById('theme-picker');
  if (!host) return;
  // Staff and guests cannot restyle the hotel screens. Only an administrator
  // sees the choices.
  if (currentUser && currentUser.role !== 'admin') {
    host.innerHTML = '<p class="text-xs text-slate-400">The theme is set by the administrator for the whole hotel.</p>';
    return;
  }
  host.innerHTML = Object.entries(UI_THEMES).map(([key, theme]) => `
    <button type="button" class="nxc-theme-option" data-ui-theme-option="${key}" aria-pressed="false" onclick="applyUiTheme('${key}')">
      <span class="nxc-theme-swatch" style="background:${theme.page}">
        <span class="sw-card" style="background:${theme.card}"></span>
        <span class="sw-bar" style="background:${theme.primary}"></span>
        <span class="sw-bar" style="background:${theme.accent}"></span>
      </span>
      <strong>${theme.label}</strong>
      <small>${theme.hint}</small>
    </button>`).join('');
}

function renderGlassPresets() {
  const host = document.getElementById('glass-presets');
  if (!host) return;
  host.innerHTML = Object.keys(GLASS_PRESETS).map(name =>
    `<button type="button" onclick="useGlassPreset('${name}')">${name}</button>`
  ).join('');
}

function useGlassPreset(name) {
  const preset = GLASS_PRESETS[name];
  if (!preset) return;
  saveGlassSettings({ ...preset });
  fillGlassControls(preset);
  applyGlassSettings(preset);
}

function initAppearanceControls() {
  renderThemePicker();
  renderGlassPresets();
  const panel = document.getElementById('glass-controls');
  if (panel) {
    panel.querySelectorAll('[data-glass-key]').forEach(input => {
      input.addEventListener('input', () => {
        const settings = readGlassControls();
        saveGlassSettings(settings);
        applyGlassSettings(settings);
        const blurValue = document.getElementById('glass-blur-value');
        if (blurValue) blurValue.textContent = `${settings.blur} px`;
        const opacityValue = document.getElementById('glass-opacity-value');
        if (opacityValue) opacityValue.textContent = `${settings.opacity}%`;
      });
    });
  }
  applyUiTheme((currentProperty && currentProperty.ui_theme) || localStorage.getItem('nexuzy_ui_theme') || 'classic', true);
}

// Settings is long; the section bar above the cards keeps only one group in view.
function showSettingsGroup(group) {
  const selected = group || 'all';
  localStorage.setItem('nexuzy_settings_group', selected);
  document.querySelectorAll('#tab-settings [data-settings-group]').forEach(card => {
    const match = selected === 'all' || card.dataset.settingsGroup === selected;
    card.classList.toggle('hidden', !match);
  });
  document.querySelectorAll('.nxc-settings-nav [data-settings-filter]').forEach(button => {
    button.classList.toggle('is-active', button.dataset.settingsFilter === selected);
  });
  const grid = document.querySelector('.nxc-settings-grid');
  if (grid) grid.classList.toggle('is-filtered', selected !== 'all');
}

// =========================================================
// MODALS
// =========================================================
function applyTheme(theme) {
  // Glass has white ink and translucent dark panels, so it needs the dark page.
  if (theme !== 'dark' && document.documentElement.getAttribute('data-ui-theme') === 'glass') {
    theme = 'dark';
  }
  const light = theme !== 'dark';
  document.body.classList.toggle('theme-light', light);
  localStorage.setItem('nexuzy_theme', light ? 'light' : 'dark');
  const button = document.getElementById('theme-toggle');
  if (button) {
    // The label names the theme the button switches to.
    button.textContent = light ? 'Dark mode' : 'Light mode';
    button.setAttribute('aria-pressed', light ? 'false' : 'true');
    button.setAttribute('title', light ? 'Switch to the dark theme' : 'Switch to the light theme');
  }
}

// =========================================================
// SIDEBAR (narrow screens)
// =========================================================
function toggleSidebar(event) {
  if (event) event.stopPropagation();
  const sidebar = document.getElementById('ncui-sidebar');
  const backdrop = document.getElementById('ncui-sidebar-backdrop');
  const button = document.querySelector('.ncui-menu-btn');
  if (!sidebar) return;
  const willOpen = !sidebar.classList.contains('is-open');
  sidebar.classList.toggle('is-open', willOpen);
  if (backdrop) backdrop.classList.toggle('hidden', !willOpen);
  if (button) button.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
}

function closeSidebar() {
  const sidebar = document.getElementById('ncui-sidebar');
  const backdrop = document.getElementById('ncui-sidebar-backdrop');
  const button = document.querySelector('.ncui-menu-btn');
  if (sidebar) sidebar.classList.remove('is-open');
  if (backdrop) backdrop.classList.add('hidden');
  if (button) button.setAttribute('aria-expanded', 'false');
}

function toggleTheme() {
  applyTheme(document.body.classList.contains('theme-light') ? 'dark' : 'light');
}

function openModal(id) {
  document.getElementById(id).classList.remove('hidden');
}

function closeModal(id) {
  document.getElementById(id).classList.add('hidden');
}

// Printing from the preview hides every other screen element through the print
// stylesheet, so only the invoice reaches the paper.
function printInvoiceDocument() {
  window.print();
}

// Free rooms kept for the walk-in form, so the category and AC filters can
// redraw the list without another server call.
let walkInRooms = [];
// Published AC and Non-AC rate of each category, so the walk-in rate field can
// follow the AC choice and never show a stale price.
let walkInTypeRates = {};
// True while the rate field holds the server quote. Typing a rate switches
// this off so a manual rate is never replaced by demand pricing.
let walkinRateAuto = true;
let resRateAuto = true;

function demandRateNoteHtml(quote) {
  if (!quote) return '';
  const level = String(quote.demand_level || 'normal');
  const tone = level === 'high' ? 'text-rose-300' : (level === 'low' ? 'text-amber-300' : 'text-slate-500');
  const adj = Number(quote.demand_adjustment || 0);
  const parts = [`Base ₹${Number(quote.base_nightly_rate || quote.rate_per_night || 0).toLocaleString()}`];
  if (Math.abs(adj) > 0.004) parts.push(`${level} demand ${adj > 0 ? '+' : ''}₹${Math.abs(adj).toLocaleString()}`);
  else parts.push(`${level} demand · no change`);
  if (quote.ac_type) parts.push(String(quote.ac_type).replace('_', '-').toUpperCase());
  return `<span class="${tone}">${escapeHtml(parts.join(' · '))}</span>`;
}

async function refreshReservationRate() {
  const rateInput = document.getElementById('res-rate');
  const note = document.getElementById('res-rate-note');
  const typeSelect = document.getElementById('res-room-type');
  if (!rateInput || !typeSelect || !typeSelect.value) return;
  const checkIn = (document.getElementById('res-check-in') || {}).value;
  const checkOut = (document.getElementById('res-check-out') || {}).value;
  if (!checkIn || !checkOut) return;
  const acWanted = (document.getElementById('res-ac') || {}).value || 'any';
  resRateAuto = true;
  try {
    const data = await api('/reservations/quote', {
      method: 'POST',
      body: JSON.stringify({
        room_type_id: typeSelect.value,
        check_in_date: checkIn,
        check_out_date: checkOut,
        ac_preference: acWanted === 'any' ? null : acWanted,
        rooms: Number((document.getElementById('res-room-count') || {}).value || 1),
        adults: Number((document.getElementById('res-adults') || {}).value || 1),
        children: Number((document.getElementById('res-children') || {}).value || 0)
      })
    });
    if (!resRateAuto) return;
    const quote = data.quote || {};
    if (Number(quote.rate_per_night) > 0) rateInput.value = quote.rate_per_night;
    if (note) note.innerHTML = demandRateNoteHtml(quote);
    if (guestRecognition.res.guestId) refreshLoyaltyPreview('res');
  } catch (err) {
    if (note) note.textContent = 'Rate preview unavailable. The base rate is shown.';
  }
}

async function refreshWalkInRate() {
  const select = document.getElementById('walkin-room-select');
  const rateInput = document.getElementById('walkin-rate');
  const note = document.getElementById('walkin-rate-note');
  if (!select || !rateInput) return;
  const opt = select.selectedOptions[0];
  const roomTypeId = (opt && opt.dataset.type) || (document.getElementById('walkin-room-type') || {}).value;
  if (!roomTypeId) return;
  const nights = Math.max(1, Number((document.getElementById('walkin-nights') || {}).value || 1));
  const acWanted = (document.getElementById('walkin-ac') || {}).value || 'any';
  const today = new Date();
  const iso = d => d.toISOString().slice(0, 10);
  const checkOutDate = new Date(today.getTime() + nights * 86400000);
  walkinRateAuto = true;
  try {
    const data = await api('/reservations/quote', {
      method: 'POST',
      body: JSON.stringify({
        room_type_id: roomTypeId,
        check_in_date: iso(today),
        check_out_date: iso(checkOutDate),
        ac_preference: acWanted === 'any' ? null : acWanted,
        rooms: 1,
        adults: Number((document.getElementById('walkin-adults') || {}).value || 1),
        children: Number((document.getElementById('walkin-children') || {}).value || 0)
      })
    });
    if (!walkinRateAuto) return;
    const quote = data.quote || {};
    if (Number(quote.rate_per_night) > 0) rateInput.value = quote.rate_per_night;
    if (note) note.innerHTML = demandRateNoteHtml(quote);
    if (guestRecognition.walkin.guestId) refreshLoyaltyPreview('walkin');
  } catch (err) {
    if (note) note.textContent = 'Rate preview unavailable. The base rate is shown.';
  }
}

function walkInAcLabel(room) {
  if (String(room.cooling_capability || '') === 'both') return 'AC / Non-AC';
  return String(room.ac_type || 'ac') === 'non_ac' ? 'Non-AC' : 'AC';
}

// A 'both' room matches either cooling choice; a fixed room matches its own.
function roomSupportsAc(room, acType) {
  if (!acType || acType === 'any') return true;
  const capability = String(room.cooling_capability || room.ac_type || 'ac');
  return capability === 'both' || capability === acType;
}

// Lists only free rooms of the chosen category and AC type, with the room
// number and rate, so the desk sees what is really available.
function renderWalkInRoomOptions() {
  const select = document.getElementById('walkin-room-select');
  if (!select) return;
  const typeSelect = document.getElementById('walkin-room-type');
  const acSelect = document.getElementById('walkin-ac');
  const typeId = typeSelect ? typeSelect.value : '';
  const acType = acSelect ? acSelect.value : 'any';
  const note = document.getElementById('walkin-room-note');

  const list = walkInRooms.filter(room =>
    (!typeId || room.room_type_id === typeId)
    && roomSupportsAc(room, acType)
  );

  if (!list.length) {
    select.innerHTML = '<option value="">No free room for this choice</option>';
    if (note) note.textContent = 'No free room matches this category and AC type. Choose another option or let the system assign.';
    document.getElementById('walkin-rate').value = '';
    return;
  }

  select.innerHTML = list.map(room => {
    const rates = walkInTypeRates[room.room_type_id] || {};
    const acRate = rates.ac_rate || room.rate || room.base_rate;
    const nonAcRate = rates.non_ac_rate || room.rate || room.base_rate;
    return `<option value="${room.id}" data-type="${room.room_type_id || ''}" data-rate="${room.rate || room.base_rate}" data-ac-rate="${acRate}" data-non-ac-rate="${nonAcRate}">Room ${escapeHtml(room.room_number)} · ${escapeHtml(room.room_type_name)} · ${walkInAcLabel(room)} (₹${Number(room.rate || room.base_rate)}/night)</option>`;
  }).join('');
  if (note) note.textContent = `${list.length} free room(s) match this choice.`;
  onWalkInRoomChange();
}

async function openWalkInModal(opts = {}) {
  await loadBookingOptions();
  walkInRooms = (await api('/rooms')).rooms.filter(r => r.operational_status === 'available');
  walkInTypeRates = {};
  try {
    const typeList = (await api('/rooms/types')).roomTypes || [];
    typeList.forEach(rt => {
      walkInTypeRates[rt.id] = {
        ac_rate: Number(rt.effective_ac_rate ?? rt.ac_base_rate ?? rt.base_rate) || 0,
        non_ac_rate: Number(rt.effective_non_ac_rate ?? rt.non_ac_base_rate ?? rt.base_rate) || 0
      };
    });
  } catch (err) {
    walkInTypeRates = {};
  }
  const typeSelect = document.getElementById('walkin-room-type');
  if (typeSelect) {
    const types = [];
    walkInRooms.forEach(room => {
      if (!types.some(t => t.id === room.room_type_id)) {
        types.push({ id: room.room_type_id, name: room.room_type_name });
      }
    });
    typeSelect.innerHTML = '<option value="">Any category</option>'
      + types.map(t => `<option value="${t.id}">${t.name}</option>`).join('');
  }
  const acSelect = document.getElementById('walkin-ac');
  if (acSelect) acSelect.value = 'any';

  // Clear the previous guest, so a new walk-in never starts with old details.
  ['walkin-first-name', 'walkin-last-name', 'walkin-phone', 'walkin-email',
    'walkin-address', 'walkin-city', 'walkin-state', 'walkin-id-number'].forEach(id => {
    const field = document.getElementById(id);
    if (field) field.value = '';
  });
  const idType = document.getElementById('walkin-id-type');
  if (idType) idType.value = '';
  const walkInCountry = document.getElementById('walkin-country');
  if (walkInCountry) walkInCountry.value = 'India';
  document.getElementById('walkin-auto-assign').checked = false;
  if (typeof resetGuestRecognition === 'function') resetGuestRecognition('walkin');
  document.getElementById('walkin-adults').value = 1;
  document.getElementById('walkin-children').value = 0;
  document.getElementById('walkin-nights').value = 1;
  document.getElementById('walkin-deposit').value = 0;
  document.getElementById('walkin-hours').value = 2;
  if (document.getElementById('walkin-start-at')) document.getElementById('walkin-start-at').value = '';
  fillBookingTypeSelect('walkin-booking-type', opts.bookingType || 'overnight');
  onWalkInBookingTypeChange();
  renderWalkInRoomOptions();
  openModal('modal-walkin');
}

function inputDateTimeToSql(value) {
  if (!value) return null;
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text)) return `${text.replace('T', ' ')}:00`;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(text)) return text.slice(0, 19).replace('T', ' ');
  return text;
}

function onWalkInBookingTypeChange() {
  const type = (document.getElementById('walkin-booking-type') || {}).value || 'overnight';
  const nonOvernight = type !== 'overnight';
  ['walkin-start-wrap', 'walkin-hours-wrap'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    const show = id === 'walkin-hours-wrap' ? type === 'hourly' : nonOvernight;
    el.classList.toggle('hidden', !show);
  });
  const nightsInput = document.getElementById('walkin-nights');
  if (nightsInput) nightsInput.closest('div').classList.toggle('opacity-40', nonOvernight);
  const rateInput = document.getElementById('walkin-rate');
  if (rateInput) {
    rateInput.required = true;
    rateInput.placeholder = nonOvernight ? 'Auto tariff (type to edit)' : '';
  }
}

function onResvBookingTypeChange() {
  const type = (document.getElementById('res-booking-type') || {}).value || 'overnight';
  const nonOvernight = type !== 'overnight';
  const hoursWrap = document.getElementById('res-hours-wrap');
  if (hoursWrap) hoursWrap.classList.toggle('hidden', type !== 'hourly');
  ['res-start-wrap', 'res-end-wrap'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle('hidden', !nonOvernight);
  });
  ['res-check-in', 'res-check-out'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.required = !nonOvernight;
  });
}

function openWalkInModalWithRoom(roomId) {
  openWalkInModal().then(() => {
    const typeSelect = document.getElementById('walkin-room-type');
    const acSelect = document.getElementById('walkin-ac');
    if (typeSelect) typeSelect.value = '';
    if (acSelect) acSelect.value = 'any';
    renderWalkInRoomOptions();
    const select = document.getElementById('walkin-room-select');
    select.value = roomId;
    onWalkInRoomChange();
  });
}

function onWalkInRoomChange() {
  const select = document.getElementById('walkin-room-select');
  const opt = select.selectedOptions[0];
  if (!opt || !opt.value) return;
  const acSelect = document.getElementById('walkin-ac');
  const acWanted = acSelect ? acSelect.value : 'any';
  // The rate field follows the cooling choice, so the desk sees the Non-AC
  // price when it picks Non-AC. The desk can still type its own rate after.
  let rate = opt.dataset.rate;
  if (acWanted === 'non_ac' && opt.dataset.nonAcRate) rate = opt.dataset.nonAcRate;
  if (acWanted === 'ac' && opt.dataset.acRate) rate = opt.dataset.acRate;
      document.getElementById('walkin-rate').value = rate || 2800;
    walkinRateAuto = true;
    refreshWalkInRate();
}

async function handleWalkInSubmit(e) {
  e.preventDefault();
  const payload = {
    first_name: document.getElementById('walkin-first-name').value,
    last_name: document.getElementById('walkin-last-name').value,
    phone: document.getElementById('walkin-phone').value,
    email: document.getElementById('walkin-email').value,
    address: document.getElementById('walkin-address') ? document.getElementById('walkin-address').value.trim() : '',
    city: document.getElementById('walkin-city') ? document.getElementById('walkin-city').value.trim() : '',
    state: document.getElementById('walkin-state') ? document.getElementById('walkin-state').value.trim() : '',
    country: document.getElementById('walkin-country') ? (document.getElementById('walkin-country').value.trim() || 'India') : 'India',
    id_type: document.getElementById('walkin-id-type') ? (document.getElementById('walkin-id-type').value || null) : null,
    id_number: document.getElementById('walkin-id-number') ? (document.getElementById('walkin-id-number').value.trim() || null) : null,
    room_id: document.getElementById('walkin-auto-assign').checked ? null : (document.getElementById('walkin-room-select').value || null),
    auto_assign: document.getElementById('walkin-auto-assign').checked,
    room_type_id: document.getElementById('walkin-room-type') ? (document.getElementById('walkin-room-type').value || null) : null,
    ac_preference: document.getElementById('walkin-ac') ? document.getElementById('walkin-ac').value : 'any',
    adults: Number(document.getElementById('walkin-adults').value || 1),
    children: Number(document.getElementById('walkin-children').value || 0),
    booking_type: (document.getElementById('walkin-booking-type') || {}).value || 'overnight',
    check_in_at: inputDateTimeToSql((document.getElementById('walkin-start-at') || {}).value),
    hourly_hours: (document.getElementById('walkin-booking-type') || {}).value === 'hourly'
      ? Number((document.getElementById('walkin-hours') || {}).value || 0) : undefined,
    nights: document.getElementById('walkin-nights').value,
    rate_per_night: document.getElementById('walkin-rate').value,
    rate_is_auto: walkinRateAuto,
    deposit_paid: document.getElementById('walkin-deposit').value,
    ...(typeof getGuestLoyaltyPayload === 'function' ? getGuestLoyaltyPayload('walkin') : {})
  };

  try {
    await api('/stays/walk-in', { method: 'POST', body: JSON.stringify(payload) });
    alert('Walk-in guest checked in successfully!');
    closeModal('modal-walkin');
    loadDashboardData();
    loadFrontDeskData();
  } catch (err) {
    alert(err.message);
  }
}

async function openNewReservationModal() {
  await loadBookingOptions();
  const roomTypes = (await api('/rooms/types')).roomTypes;
  const select = document.getElementById('res-room-type');
  select.innerHTML = '';

  roomTypes.forEach(rt => {
    const opt = document.createElement('option');
    opt.value = rt.id;
    opt.dataset.rate = rt.base_rate;
    opt.dataset.acRate = rt.effective_ac_rate ?? rt.base_rate;
    opt.dataset.nonAcRate = rt.effective_non_ac_rate ?? rt.base_rate;
    opt.dataset.acMode = rt.ac_sale_mode || 'both';
    opt.dataset.variant = rt.ac_pricing_enabled ? '1' : '0';
    const price = Number(rt.ac_pricing_enabled)
      ? `AC ₹${rt.effective_ac_rate} · Non-AC ₹${rt.effective_non_ac_rate}`
      : `₹${rt.base_rate}`;
    opt.textContent = `${rt.name} (${price}/night)`;
    select.appendChild(opt);
  });

  const today = new Date().toISOString().slice(0, 10);
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  document.getElementById('res-check-in').value = today;
  document.getElementById('res-check-out').value = tomorrow;
  fillBookingTypeSelect('res-booking-type', 'overnight');
  if (document.getElementById('res-check-in-at')) document.getElementById('res-check-in-at').value = '';
  if (document.getElementById('res-check-out-at')) document.getElementById('res-check-out-at').value = '';
  onResvBookingTypeChange();
  document.getElementById('res-adults').value = 1;
  document.getElementById('res-children').value = 0;
  document.getElementById('res-auto-assign').checked = false;
  document.getElementById('res-accessible').checked = false;
  document.getElementById('res-bed').value = '';
  document.getElementById('res-ac').value = 'any';
  document.getElementById('res-floor').value = '';
  document.getElementById('res-smoking').value = 'any';
  document.getElementById('res-amenities').value = '';
  document.getElementById('res-booking-source').value = 'direct';
  document.getElementById('res-ota-reference').value = '';
  document.getElementById('res-ota-platform-name').value = '';
  document.getElementById('res-ota-notes').value = '';
  if (typeof resetGuestRecognition === 'function') resetGuestRecognition('res');
  document.getElementById('res-ota-paid-amount').value = 0;
  document.getElementById('res-hotel-received').value = 0;
  document.getElementById('res-ota-commission-rate').value = 0;
  document.getElementById('res-ota-commission-type').value = 'percentage';
  document.getElementById('res-ota-booking-date').value = '';
  document.getElementById('res-ota-booking-status').value = 'confirmed';
  document.getElementById('res-ota-payment-status').value = 'paid_to_ota';
  document.getElementById('res-hotel-collection-status').value = 'not_received';
  document.getElementById('res-payment-method').value = '';
  document.getElementById('res-payment-reference').value = '';
  document.getElementById('res-payment-date').value = '';
  document.getElementById('res-room-count').value = 1;
  document.getElementById('res-additional-charges').value = 0;
  document.getElementById('res-discount').value = 0;
  document.getElementById('res-special-requests').value = '';
  document.getElementById('res-internal-notes').value = '';
  document.getElementById('res-email').value = '';
  document.getElementById('res-address').value = '';
  document.getElementById('res-country').value = 'India';
  onBookingSourceChange();

  onResRoomTypeChange();
  openModal('modal-reservation');
}

function onBookingSourceChange() {
  const select = document.getElementById('res-booking-source');
  const panel = document.getElementById('res-ota-panel');
  if (!select || !panel) return;
  const source = select.value || 'direct';
  // Direct, OTC and hotel website bookings are hotel channels, not OTAs.
  const isOta = !['direct', 'otc', 'website'].includes(source);
  // Only real OTA sources show or submit OTA fields.
  panel.classList.toggle('hidden', !isOta);
  panel.querySelectorAll('input, select, textarea').forEach(field => { field.disabled = !isOta; });
  const platform = document.getElementById('res-ota-platform-wrap');
  if (platform) platform.classList.toggle('hidden', source !== 'other_ota');
  if (isOta) onOtaPaymentStatusChange();
  if (guestRecognition.res.guestId) refreshLoyaltyPreview('res');
}

// One choice about who already has the money replaces the whole financial block.
// "Guest paid the OTA" means the hotel collects nothing and needs no advance.
function onOtaPaymentStatusChange() {
  const select = document.getElementById('res-ota-payment-status');
  if (!select) return;
  const status = select.value;
  const prepaid = status === 'paid_to_ota';
  const note = document.getElementById('res-ota-prepay-note');
  if (note) note.classList.toggle('hidden', !prepaid);
  const paidWrap = document.getElementById('res-ota-paid-wrap');
  if (paidWrap) paidWrap.classList.toggle('hidden', !(status === 'partially_paid' || status === 'payment_pending'));
  if (prepaid) {
    const received = document.getElementById('res-hotel-received');
    if (received) received.value = 0;
    const collection = document.getElementById('res-hotel-collection-status');
    if (collection) collection.value = 'not_received';
    const paid = document.getElementById('res-ota-paid-amount');
    if (paid) paid.value = 0;
  }
}

async function onResRoomTypeChange() {
  const typeSelect = document.getElementById('res-room-type');
  const opt = typeSelect.selectedOptions[0];
  const acSelect = document.getElementById('res-ac');
  if (opt && acSelect) {
    const mode = opt.dataset.acMode || 'both';
    const variant = opt.dataset.variant === '1';
    const previous = acSelect.value;
    const options = mode === 'ac' ? [['ac', 'AC']]
      : mode === 'non_ac' ? [['non_ac', 'Non-AC']]
        : (variant
          ? [['ac', 'AC'], ['non_ac', 'Non-AC']]
          : [['any', 'Any'], ['ac', 'AC'], ['non_ac', 'Non-AC']]);
    acSelect.innerHTML = options.map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
    acSelect.value = options.some(([value]) => value === previous) ? previous : options[0][0];
  }
  const acWanted = acSelect ? acSelect.value : 'any';
  if (opt) {
    const rate = acWanted === 'non_ac'
      ? opt.dataset.nonAcRate
      : (acWanted === 'ac' ? opt.dataset.acRate : opt.dataset.rate);
    document.getElementById('res-rate').value = rate || opt.dataset.rate || 2800;
    resRateAuto = true;
    refreshReservationRate();
  }

  const checkIn = document.getElementById('res-check-in').value;
  const checkOut = document.getElementById('res-check-out').value;
  if (checkIn && checkOut && opt) {
    const acQuery = acWanted && acWanted !== 'any' ? `&ac_type=${acWanted}` : '';
    const availRes = await api(`/rooms/availability?check_in=${checkIn}&check_out=${checkOut}&room_type_id=${opt.value}${acQuery}`);
    const roomSelect = document.getElementById('res-room-select');
    // Room category, AC / Non-AC and room number are shown together, and only
    // the AC type the guest asked for is listed, so the desk picks a real room.
    const freeRooms = (availRes.rooms || []).filter(room => acWanted === 'any' || String(room.ac_type || 'ac') === acWanted);
    const requested = Math.max(1, Number((document.getElementById('res-room-count') || {}).value || 1));
    roomSelect.innerHTML = requested > 1
      ? '<option value="">-- Auto-assign all rooms on save --</option>'
      : '<option value="">-- Assign Later at Check-In --</option>';
    freeRooms.forEach(r => {
      const o = document.createElement('option');
      o.value = r.id;
      const acLabel = String(r.ac_type || 'ac') === 'non_ac' ? 'Non-AC' : 'AC';
      o.textContent = `Room ${r.room_number} · ${opt.text} · ${acLabel}`;
      roomSelect.appendChild(o);
    });
    if (!freeRooms.length) {
      roomSelect.innerHTML = '<option value="">No free room of this type and AC choice</option>';
    }
  }
}

async function handleReservationSubmit(e) {
  e.preventDefault();
  const payload = {
    guest_data: {
      first_name: document.getElementById('res-first-name').value,
      phone: document.getElementById('res-phone').value,
      email: document.getElementById('res-email').value || null,
      address: document.getElementById('res-address').value || null,
      country: document.getElementById('res-country').value || null
    },
    booking_source: document.getElementById('res-booking-source').value,
    room_count: Number(document.getElementById('res-room-count').value || 1),
    additional_charges: Number(document.getElementById('res-additional-charges').value || 0),
    discount: Number(document.getElementById('res-discount').value || 0),
    special_requests: document.getElementById('res-special-requests').value || null,
    internal_notes: document.getElementById('res-internal-notes').value || null,
    booking_type: (document.getElementById('res-booking-type') || {}).value || 'overnight',
    check_in_at: inputDateTimeToSql((document.getElementById('res-check-in-at') || {}).value),
    check_out_at: inputDateTimeToSql((document.getElementById('res-check-out-at') || {}).value),
    hourly_hours: (document.getElementById('res-booking-type') || {}).value === 'hourly'
      ? Number((document.getElementById('res-hours') || {}).value || 0) : undefined,
    check_in_date: document.getElementById('res-check-in').value,
    check_out_date: document.getElementById('res-check-out').value,
    room_type_id: document.getElementById('res-room-type').value,
    assigned_room_id: document.getElementById('res-auto-assign').checked ? null : (document.getElementById('res-room-select').value || null),
    auto_assign: document.getElementById('res-auto-assign').checked,
    adult_count: Number(document.getElementById('res-adults').value || 1),
    child_count: Number(document.getElementById('res-children').value || 0),
    bed_preference: document.getElementById('res-bed').value || null,
    ac_preference: document.getElementById('res-ac').value || 'any',
    floor_preference: document.getElementById('res-floor').value.trim() || null,
    smoking_preference: document.getElementById('res-smoking').value || 'any',
    amenities_preference: document.getElementById('res-amenities').value.trim() || null,
    accessibility_required: document.getElementById('res-accessible').checked,
    rate_per_night: document.getElementById('res-rate').value,
    rate_is_auto: resRateAuto,
    deposit_amount: document.getElementById('res-deposit').value,
    deposit_method: document.getElementById('res-deposit-method').value || 'cash',
    ...(typeof getGuestLoyaltyPayload === 'function' ? getGuestLoyaltyPayload('res') : {})
  };

  const source = document.getElementById('res-booking-source').value;
  if (!['direct', 'otc', 'website'].includes(source)) {
    const otaCommissionType = document.getElementById('res-ota-commission-type').value;
    const otaCommissionValue = Number(document.getElementById('res-ota-commission-rate').value || 0);
    Object.assign(payload, {
      ota_reference: document.getElementById('res-ota-reference').value || null,
      ota_booking_status: document.getElementById('res-ota-booking-status').value,
      ota_booking_date: document.getElementById('res-ota-booking-date').value || null,
      ota_payment_status: document.getElementById('res-ota-payment-status').value,
      // A fully OTA-prepaid booking sends 0: the server fills in the booking total
      // so the two numbers can never disagree.
      ota_paid_amount: document.getElementById('res-ota-payment-status').value === 'paid_to_ota'
        ? 0
        : Number(document.getElementById('res-ota-paid-amount').value || 0),
      hotel_received_amount: Number(document.getElementById('res-hotel-received').value || 0),
      ota_commission_type: otaCommissionType,
      // Percentage and fixed commission live in different server columns; the
      // shared input must not leave a stale value in the other one.
      ota_commission_rate: otaCommissionType === 'percentage' ? otaCommissionValue : 0,
      ota_commission_amount: otaCommissionType === 'fixed' ? otaCommissionValue : 0,
      ota_booking_notes: document.getElementById('res-ota-notes').value || null,
      hotel_collection_status: document.getElementById('res-hotel-collection-status').value,
      ota_payment_method: document.getElementById('res-payment-method').value || null,
      ota_payment_reference: document.getElementById('res-payment-reference').value || null,
      ota_payment_date: document.getElementById('res-payment-date').value || null
    });
    if (source === 'other_ota') {
      payload.ota_platform_name = document.getElementById('res-ota-platform-name').value || '';
    }
  }

  try {
    const res = await api('/reservations', { method: 'POST', body: JSON.stringify(payload) });
    const otaLine = res.otaReference ? `\nOTA: ${res.bookingSourceLabel} · ${res.otaReference}` : '';
    const taxLine = res.localTax && res.localTax.amount ? `\n${res.localTax.name}: ₹${Number(res.localTax.amount).toLocaleString()}` : '';
    const details = `Booking reference: ${res.bookingReference}${otaLine}${res.assignedRoom ? `\nRoom ${res.assignedRoom.room_number} ${res.assignedRoom.auto ? 'auto-assigned' : 'assigned'}.` : ''}${res.assignmentWarning ? `\nRoom assignment: ${res.assignmentWarning}` : ''}${taxLine}`;
    closeModal('modal-reservation');
    loadReservationsData();
    loadDashboardData();
    offerAdvanceInvoice(res.reservationId, details);
  } catch (err) {
    alert(err.message);
  }
}

// ---------------------------------------------------------
// Edit reservation (before check-in) and instant walk-in booking (after check-in)
// ---------------------------------------------------------
let bookingEditState = null;

async function openEditBooking(kind, id) {
  if (!canEditBookings()) return alert('Booking edit option is disabled in Settings.');
  try {
    const setValue = (fieldId, value) => {
      const el = document.getElementById(fieldId);
      if (el) el.value = value === null || value === undefined ? '' : value;
    };
    if (kind === 'reservation') {
      const [detail, typesRes] = await Promise.all([api(`/reservations/${id}`), api('/rooms/types')]);
      const r = detail.reservation || {};
      bookingEditState = {
        kind: 'reservation', id, reservation: r,
        roomTypes: typesRes.roomTypes || [], rooms: [],
        currentRoomId: r.assigned_room_id || '', currentRoomNumber: r.room_number || ''
      };
      document.getElementById('edit-booking-title').textContent = `Edit Reservation ${r.booking_reference || ''}`.trim();
      document.getElementById('edit-booking-type-wrap').classList.remove('hidden');
      const typeSelect = document.getElementById('edit-booking-room-type');
      typeSelect.innerHTML = (typesRes.roomTypes || []).map(rt => `<option value="${rt.id}" data-ac-mode="${escapeHtml(rt.ac_sale_mode || 'both')}" data-variant="${rt.ac_pricing_enabled ? '1' : '0'}" data-ac-rate="${rt.effective_ac_rate ?? rt.base_rate ?? ''}" data-non-ac-rate="${rt.effective_non_ac_rate ?? rt.base_rate ?? ''}">${escapeHtml(rt.name)}</option>`).join('');
      typeSelect.value = r.room_type_id || '';
      syncBookingEditAcSelect(false, r.ac_preference || '');
      setValue('edit-booking-first', r.guest_first_name || String(r.guest_name || '').split(' ')[0] || '');
      setValue('edit-booking-last', r.guest_last_name || String(r.guest_name || '').split(' ').slice(1).join(' ') || '');
      setValue('edit-booking-phone', r.guest_phone || '');
      setValue('edit-booking-email', r.guest_email || '');
      setValue('edit-booking-checkin', String(r.check_in_date || '').slice(0, 10));
      setValue('edit-booking-checkout', String(r.check_out_date || '').slice(0, 10));
      setValue('edit-booking-rate', Number(r.rate_per_night) || '');
      document.getElementById('edit-booking-ac-wrap').classList.remove('hidden');
      document.getElementById('edit-booking-note').textContent = 'Reservation edit works before check-in. A price change asks for confirmation.';
      await refreshBookingEditRooms();
    } else {
      const [info, typesRes] = await Promise.all([api(`/stays/${id}/edit-info`), api('/rooms/types')]);
      const s = info.stay || {};
      bookingEditState = {
        kind: 'stay', id, stay: s, rooms: info.rooms || [],
        roomTypes: typesRes.roomTypes || [], currentRoomId: s.room_id || '', currentRoomNumber: s.room_number || ''
      };
      document.getElementById('edit-booking-title').textContent = `Edit Instant Booking · Room ${s.room_number || ''}`;
      document.getElementById('edit-booking-type-wrap').classList.add('hidden');
      // Instant walk-in stays also show AC / Non-AC, including Both rooms.
      syncBookingEditAcSelect(false, s.ac_preference || '');
      setValue('edit-booking-first', s.guest_first_name || '');
      setValue('edit-booking-last', s.guest_last_name || '');
      setValue('edit-booking-phone', s.guest_phone || '');
      setValue('edit-booking-email', s.guest_email || '');
      setValue('edit-booking-checkin', String(s.check_in_time || '').slice(0, 10));
      setValue('edit-booking-checkout', String(s.expected_check_out || '').slice(0, 10));
      setValue('edit-booking-rate', Number(s.nightly_rate) || '');
      document.getElementById('edit-booking-note').textContent = 'Instant booking edit works after check-in. Room rent for all nights will be recalculated.';
      await refreshBookingEditRooms();
    }
    document.getElementById('edit-booking-kind').value = kind;
    document.getElementById('edit-booking-id').value = id;
    openModal('modal-booking-edit');
  } catch (err) {
    alert(err.message);
  }
}

function bookingEditStayRoom() {
  if (!bookingEditState || !bookingEditState.stay) return null;
  const select = document.getElementById('edit-booking-room');
  const selectedId = (select && select.value) || bookingEditState.currentRoomId;
  return (bookingEditState.rooms || []).find(room => room.id === selectedId) || null;
}

function bookingEditRoomType() {
  if (!bookingEditState) return null;
  if (bookingEditState.kind === 'stay') {
    const room = bookingEditStayRoom();
    const typeId = (room && room.room_type_id) || (bookingEditState.stay && bookingEditState.stay.room_type_id);
    return (bookingEditState.roomTypes || []).find(rt => rt.id === typeId) || null;
  }
  const typeSelect = document.getElementById('edit-booking-room-type');
  if (!typeSelect) return null;
  return (bookingEditState.roomTypes || []).find(rt => rt.id === typeSelect.value) || null;
}

// AC / Non-AC choice in reservation and instant walk-in edit. The options follow
// the selected category or physical room, and the rate follows the choice
// unless the desk edits it later.
function syncBookingEditAcSelect(applyRate = false, preferred = null) {
  if (!bookingEditState) return;
  const wrap = document.getElementById('edit-booking-ac-wrap');
  const select = document.getElementById('edit-booking-ac');
  const type = bookingEditRoomType();
  if (!wrap || !select) return;
  const label = value => String(value) === 'non_ac' ? 'Non-AC' : 'AC';
  let choices;
  if (bookingEditState.kind === 'stay') {
    const room = bookingEditStayRoom();
    const capability = String((room && (room.cooling_capability || room.ac_type)) || (bookingEditState.stay && bookingEditState.stay.ac_preference) || 'ac').toLowerCase();
    choices = capability === 'both' ? ['ac', 'non_ac'] : [capability === 'non_ac' ? 'non_ac' : 'ac'];
  } else {
    const mode = String((type && type.ac_sale_mode) || 'both').toLowerCase();
    choices = type && Array.isArray(type.ac_options) && type.ac_options.length
      ? type.ac_options.slice()
      : (mode === 'ac' ? ['ac'] : mode === 'non_ac' ? ['non_ac'] : ['ac', 'non_ac']);
  }
  const stored = bookingEditState.kind === 'stay'
    ? (bookingEditState.stay && bookingEditState.stay.ac_preference)
    : (bookingEditState.reservation && bookingEditState.reservation.ac_preference);
  const previous = preferred !== null && preferred !== undefined && preferred !== ''
    ? preferred
    : (select.value || stored || '');
  select.innerHTML = choices.map(value => `<option value="${escapeHtml(value)}">${label(value)}</option>`).join('');
  select.value = choices.includes(previous) ? previous : (choices.includes('ac') ? 'ac' : choices[0]);
  select.disabled = choices.length <= 1;
  wrap.classList.remove('hidden');
  if (applyRate && type) {
    const ac = select.value;
    const rate = ac === 'non_ac' ? (type.effective_non_ac_rate ?? type.non_ac_base_rate ?? type.base_rate) : (type.effective_ac_rate ?? type.ac_base_rate ?? type.base_rate);
    const rateInput = document.getElementById('edit-booking-rate');
    if (rateInput && Number(rate) > 0) rateInput.value = Number(rate);
  }
  if (applyRate) refreshBookingEditRooms();
}

// When the room changes during an instant booking edit, show the AC types that
// room supports and update the room list without losing the chosen room.
function onBookingEditRoomChange() {
  if (!bookingEditState) return;
  if (bookingEditState.kind === 'stay') {
    const select = document.getElementById('edit-booking-ac');
    const before = select ? select.value : '';
    syncBookingEditAcSelect(false);
    if (select && select.value !== before) syncBookingEditAcSelect(true);
    return;
  }
  refreshBookingEditRooms();
}

async function refreshBookingEditRooms() {
  if (!bookingEditState) return;
  const select = document.getElementById('edit-booking-room');
  const note = document.getElementById('edit-booking-room-note');
  if (!select) return;
  const previous = select.value;
  if (bookingEditState.kind === 'stay') {
    const s = bookingEditState.stay;
    const acWanted = (document.getElementById('edit-booking-ac') || {}).value || '';
    const rooms = (bookingEditState.rooms || []).filter(room =>
      room.id === s.room_id || (room.operational_status !== 'occupied'
        && !['out_of_order', 'out_of_service', 'blocked'].includes(room.operational_status)
        && (!acWanted || roomSupportsAc(room, acWanted)))
    );
    select.innerHTML = rooms.map(room => {
      const acText = walkInAcLabel(room);
      return `<option value="${room.id}">Room ${escapeHtml(room.room_number)}${room.room_type_name ? ` · ${escapeHtml(room.room_type_name)}` : ''} · ${escapeHtml(acText)}${room.id === s.room_id ? ' (current room)' : ''}</option>`;
    }).join('');
    select.value = previous && rooms.some(room => room.id === previous) ? previous : s.room_id;
    if (note) note.textContent = 'Choose the current room or a free room that matches the AC choice.';
    return;
  }
  const r = bookingEditState.reservation;
  const checkIn = (document.getElementById('edit-booking-checkin') || {}).value;
  const checkOut = (document.getElementById('edit-booking-checkout') || {}).value;
  const typeId = (document.getElementById('edit-booking-room-type') || {}).value;
  if (!checkIn || !checkOut || !typeId) {
    select.innerHTML = '<option value="">Select dates and category</option>';
    return;
  }
  try {
    const acValue = (document.getElementById('edit-booking-ac') || {}).value || r.ac_preference || '';
    const ac = acValue && acValue !== 'any' ? `&ac_type=${encodeURIComponent(acValue)}` : '';
    const avail = await api(`/rooms/availability?check_in=${encodeURIComponent(checkIn)}&check_out=${encodeURIComponent(checkOut)}&room_type_id=${encodeURIComponent(typeId)}${ac}`);
    const rooms = avail.rooms || [];
    const options = ['<option value="">Assign later</option>'];
    if (bookingEditState.currentRoomId && typeId === r.room_type_id && !rooms.some(room => room.id === bookingEditState.currentRoomId)) {
      options.push(`<option value="${bookingEditState.currentRoomId}">Room ${escapeHtml(bookingEditState.currentRoomNumber || '')} (current room)</option>`);
    }
    for (const room of rooms) {
      const acLabel = String(room.ac_label || room.ac_type || 'ac');
      options.push(`<option value="${room.id}">Room ${escapeHtml(room.room_number)}${room.room_type_name ? ` · ${escapeHtml(room.room_type_name)}` : ''} · ${escapeHtml(acLabel)}</option>`);
    }
    select.innerHTML = options.join('');
    const preferred = previous || bookingEditState.currentRoomId;
    if (preferred && [...select.options].some(option => option.value === preferred)) select.value = preferred;
    if (note) note.textContent = `${rooms.length} free room(s) for these dates.`;
  } catch (err) {
    select.innerHTML = '<option value="">Room list unavailable</option>';
    if (note) note.textContent = err.message;
  }
}

async function handleBookingEditSubmit(event) {
  event.preventDefault();
  const state = bookingEditState;
  if (!state) return;
  const payload = {
    guest_data: {
      first_name: document.getElementById('edit-booking-first').value.trim(),
      last_name: document.getElementById('edit-booking-last').value.trim(),
      phone: document.getElementById('edit-booking-phone').value.trim(),
      email: document.getElementById('edit-booking-email').value.trim()
    },
    check_in_date: document.getElementById('edit-booking-checkin').value,
    check_out_date: document.getElementById('edit-booking-checkout').value,
    rate_per_night: Number(document.getElementById('edit-booking-rate').value || 0)
  };
  const roomId = document.getElementById('edit-booking-room').value || null;
  if (state.kind === 'reservation') {
    payload.room_type_id = document.getElementById('edit-booking-room-type').value;
    payload.ac_preference = document.getElementById('edit-booking-ac').value || null;
    payload.assigned_room_id = roomId;
  } else {
    payload.room_id = roomId || state.currentRoomId;
    payload.nightly_rate = payload.rate_per_night;
    payload.ac_preference = document.getElementById('edit-booking-ac').value || null;
  }
  if (!(payload.rate_per_night > 0)) return alert('Enter a valid nightly rate.');
  try {
    if (state.kind === 'reservation') {
      let res;
      try {
        res = await api(`/reservations/${state.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
      } catch (err) {
        if (err.data && err.data.requires_confirmation && err.data.change_summary) {
          const summary = err.data.change_summary;
          const message = `Old total: ₹${Number(summary.old_total).toLocaleString()}\nNew total: ₹${Number(summary.new_total).toLocaleString()}\nDifference: ₹${Number(summary.difference).toLocaleString()}\n\nConfirm this change?`;
          if (!confirm(message)) return;
          payload.confirm_change = true;
          res = await api(`/reservations/${state.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
        } else {
          throw err;
        }
      }
      alert(res.message || 'Reservation updated');
      closeModal('modal-booking-edit');
      bookingEditState = null;
      loadReservationsData();
      loadDashboardData();
    } else {
      const res = await api(`/stays/${state.id}/edit`, { method: 'PATCH', body: JSON.stringify(payload) });
      alert(res.message || 'Instant booking updated');
      closeModal('modal-booking-edit');
      bookingEditState = null;
      loadFrontDeskData();
      loadDashboardData();
    }
  } catch (err) {
    alert(err.message);
  }
}

// ---------------------------------------------------------
// OTA booking management
// ---------------------------------------------------------
const OTA_PAYMENT_LABELS = {
  paid_to_ota: 'Paid to OTA', pay_at_hotel: 'Pay at Hotel',
  partially_paid: 'Partially Paid', payment_pending: 'Payment Pending'
};
const OTA_SETTLEMENT_LABELS = {
  not_settled: 'Not Settled', partially_settled: 'Partially Settled', fully_settled: 'Fully Settled'
};

function otaFilterQuery() {
  const val = (id) => (document.getElementById(id) || {}).value || '';
  const params = new URLSearchParams();
  const source = val('ota-filter-source');
  if (source) params.set('booking_source', source);
  else params.set('ota_only', '1');
  const pairs = [
    ['from', val('ota-filter-from')], ['to', val('ota-filter-to')],
    ['booking_date_from', val('ota-filter-booked-from')], ['booking_date_to', val('ota-filter-booked-to')],
    ['payment_status', ''], ['settlement_status', val('ota-filter-settlement')],
    ['status', val('ota-filter-status')], ['guest_name', val('ota-filter-guest')],
    ['ota_reference', val('ota-filter-reference')]
  ];
  for (const [key, value] of pairs) if (value) params.set(key, value);
  const payment = val('ota-filter-payment');
  if (payment) params.set('ota_payment_status', payment);
  return params.toString();
}

async function loadOtaBookings() {
  const tbody = document.getElementById('tbody-ota-bookings');
  if (!tbody) return;
  try {
    const query = otaFilterQuery();
    const data = await api(`/reservations?${query}`);
    const rows = data.reservations || [];
    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="13" class="text-center py-6 text-slate-500">No OTA bookings match these filters.</td></tr>';
    } else {
      tbody.innerHTML = rows.map(r => {
        const outstanding = Math.max(0, Number(r.expected_settlement || 0) - Number(r.actual_settlement || 0));
        const canSettle = Number(r.expected_settlement || 0) > 0 && outstanding > 0.004 && r.status !== 'cancelled';
        return `<tr class="hover:bg-slate-800/40">
          <td class="px-3 py-2 font-mono text-indigo-400">${kitchenText(r.booking_reference)}</td>
          <td class="px-3 py-2">${kitchenText(r.booking_source_label || r.booking_source)}${r.ota_platform_name ? `<div class="text-[10px] text-slate-500">${kitchenText(r.ota_platform_name)}</div>` : ''}</td>
          <td class="px-3 py-2 font-mono">${kitchenText(r.ota_reference || '—')}</td>
          <td class="px-3 py-2 text-white">${kitchenText(r.guest_name)}<div class="text-[10px] text-slate-500">${kitchenText(r.guest_phone || '')}</div></td>
          <td class="px-3 py-2">${kitchenText(r.check_in_date)}</td>
          <td class="px-3 py-2">${kitchenText(r.check_out_date)}</td>
          <td class="px-3 py-2">${kitchenText(r.room_type_name || '')}</td>
          <td class="px-3 py-2 font-mono">₹${Number(r.total_amount || 0).toLocaleString()}</td>
          <td class="px-3 py-2">${kitchenText(OTA_PAYMENT_LABELS[r.ota_payment_status] || r.ota_payment_status || '—')}</td>
          <td class="px-3 py-2 font-mono">₹${Number(r.ota_commission_amount || 0).toLocaleString()}</td>
          <td class="px-3 py-2">${kitchenText(OTA_SETTLEMENT_LABELS[r.settlement_status] || 'Not Settled')}
            <div class="text-[10px] text-slate-500">₹${Number(r.actual_settlement || 0).toLocaleString()} of ₹${Number(r.expected_settlement || 0).toLocaleString()}</div>
          </td>
          <td class="px-3 py-2"><span class="px-2 py-0.5 text-[10px] font-bold rounded uppercase ${getReservationStatusBadge(r.status)}">${kitchenText(String(r.status).replace(/_/g, ' '))}</span></td>
          <td class="px-3 py-2 whitespace-nowrap">
            <button onclick="openReservationManage('${r.id}')" class="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-indigo-300 rounded text-[11px] font-semibold border border-slate-700">Manage</button>
            ${r.is_ota ? `<button onclick="editOtaBooking('${r.id}')" class="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-amber-300 rounded text-[11px] font-semibold border border-slate-700">Edit OTA</button>` : ''}
            ${canSettle ? `<button onclick="recordOtaSettlement('${r.id}', ${outstanding})" class="px-2 py-1 bg-emerald-600/20 hover:bg-emerald-600 text-emerald-300 rounded text-[11px] font-semibold border border-emerald-500/30">Settle</button>` : ''}
          </td>
        </tr>`;
      }).join('');
    }
    await loadOtaSummary();
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="13" class="text-center py-6 text-rose-400">${kitchenText(err.message)}</td></tr>`;
  }
}

async function loadOtaSummary() {
  const box = document.getElementById('ota-summary');
  if (!box) return;
  try {
    const from = (document.getElementById('ota-filter-from') || {}).value || '';
    const to = (document.getElementById('ota-filter-to') || {}).value || '';
    const qs = new URLSearchParams();
    if (from) qs.set('from', from);
    if (to) qs.set('to', to);
    const data = await api(`/reservations/ota/summary?${qs.toString()}`);
    const t = data.totals || {};
    const card = (label, value, note) => `<div class="bg-slate-800/50 border border-slate-700 rounded-lg p-2"><div class="text-[10px] text-slate-400 uppercase">${label}</div><div class="font-mono text-white">${value}</div>${note ? `<div class="text-[10px] text-slate-500">${note}</div>` : ''}</div>`;
    box.innerHTML = [
      card('OTA bookings', t.bookings || 0, `${t.cancelled || 0} cancelled`),
      card('Gross booking value', `₹${Number(t.gross_booking_value || 0).toLocaleString()}`),
      card('OTA collected', `₹${Number(t.ota_collected || 0).toLocaleString()}`, 'Not hotel cash'),
      card('Hotel collected', `₹${Number(t.hotel_collected || 0).toLocaleString()}`),
      card('Commission', `₹${Number(t.commission || 0).toLocaleString()}`),
      card('Expected settlement', `₹${Number(t.expected_settlement || 0).toLocaleString()}`),
      card('Outstanding settlement', `₹${Number(t.outstanding_settlement || 0).toLocaleString()}`)
    ].join('');
  } catch (err) {
    box.innerHTML = `<div class="text-rose-400 col-span-4">${kitchenText(err.message)}</div>`;
  }
}

// OTA modification in one validated form. The API revalidates the reference,
// recalculates commission and the expected settlement, and keeps the audit trail.
let otaEditReservation = null;

function otaEditNumber(id) {
  const el = document.getElementById(id);
  if (!el) return 0;
  const raw = String(el.value == null ? '' : el.value).trim();
  return raw === '' ? 0 : Number(raw);
}

function formatOtaMoney(value) {
  return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function showOtaEditError(message) {
  const box = document.getElementById('ota-edit-error');
  if (!box) return;
  box.textContent = message;
  box.classList.toggle('hidden', !message);
}

function updateOtaEditPreview() {
  const box = document.getElementById('ota-edit-preview');
  const label = document.getElementById('ota-edit-commission-label');
  if (!box) return;
  const total = Number(otaEditReservation && otaEditReservation.total_amount) || 0;
  const type = (document.getElementById('ota-edit-commission-type') || {}).value || 'percentage';
  const input = otaEditNumber('ota-edit-commission-rate');
  if (label) label.textContent = type === 'fixed' ? 'Commission Amount (₹)' : 'Commission Rate (%)';
  let commission = type === 'percentage' ? total * (input / 100) : input;
  commission = Math.round(Math.min(Math.max(commission, 0), total) * 100) / 100;
  const expected = Math.round((total - commission) * 100) / 100;
  box.innerHTML = `Booking total <span class="text-white font-mono">${formatOtaMoney(total)}</span>` +
    ` · Commission <span class="text-amber-300 font-mono">${formatOtaMoney(commission)}</span>` +
    ` · Expected hotel settlement <span class="text-emerald-300 font-mono">${formatOtaMoney(expected)}</span>`;
}

async function editOtaBooking(reservationId) {
  try {
    const data = await api(`/reservations/${reservationId}`);
    const r = data.reservation || {};
    if (!r.is_ota && !(r.booking_source && r.booking_source !== 'direct')) {
      alert('This booking is a direct booking, not an OTA booking.');
      return;
    }
    otaEditReservation = r;
    const set = (id, value) => {
      const el = document.getElementById(id);
      if (el) el.value = value == null ? '' : value;
    };
    const commissionType = r.ota_commission_type === 'fixed' ? 'fixed' : 'percentage';
    set('ota-edit-reservation-id', reservationId);
    set('ota-edit-reference', r.ota_reference || '');
    set('ota-edit-booking-status', r.ota_booking_status || 'confirmed');
    set('ota-edit-booking-date', String(r.ota_booking_date || '').slice(0, 10));
    set('ota-edit-payment-status', r.ota_payment_status || 'payment_pending');
    set('ota-edit-paid-amount', Number(r.ota_paid_amount || 0));
    set('ota-edit-hotel-received', Number(r.hotel_received_amount || 0));
    set('ota-edit-commission-type', commissionType);
    set('ota-edit-commission-rate', commissionType === 'fixed'
      ? Number(r.ota_commission_amount || 0)
      : Number(r.ota_commission_rate || 0));
    set('ota-edit-collection-status', r.hotel_collection_status || 'not_received');
    set('ota-edit-payment-method', r.ota_payment_method || '');
    set('ota-edit-payment-reference', r.ota_payment_reference || '');
    set('ota-edit-payment-date', String(r.ota_payment_date || '').slice(0, 10));
    set('ota-edit-notes', r.ota_booking_notes || '');
    set('ota-edit-internal-notes', r.internal_notes || '');

    const heading = document.getElementById('ota-edit-booking');
    if (heading) {
      heading.textContent = [r.booking_reference, r.booking_source_label || r.booking_source, r.guest_name]
        .filter(Boolean).join(' · ');
    }
    showOtaEditError('');
    updateOtaEditPreview();
    openModal('modal-ota-edit');
  } catch (err) {
    alert(err.message);
  }
}

async function handleOtaEditSubmit(event) {
  event.preventDefault();
  showOtaEditError('');
  const reservationId = (document.getElementById('ota-edit-reservation-id') || {}).value;
  if (!reservationId) return showOtaEditError('Reload the OTA list and open the booking again.');

  const reference = document.getElementById('ota-edit-reference').value.trim();
  if (!reference) return showOtaEditError('OTA booking reference is required.');
  if (reference.length > 120) return showOtaEditError('OTA booking reference must be 120 characters or fewer.');

  const bookingStatus = document.getElementById('ota-edit-booking-status').value;
  const bookingDate = document.getElementById('ota-edit-booking-date').value || null;
  const paymentStatus = document.getElementById('ota-edit-payment-status').value;
  const collectionStatus = document.getElementById('ota-edit-collection-status').value;
  const commissionType = document.getElementById('ota-edit-commission-type').value;
  const paidAmount = otaEditNumber('ota-edit-paid-amount');
  const hotelReceived = otaEditNumber('ota-edit-hotel-received');
  const commissionInput = otaEditNumber('ota-edit-commission-rate');
  const paymentDate = document.getElementById('ota-edit-payment-date').value || null;
  const allowedBookingStatuses = ['confirmed', 'pending', 'modified', 'cancelled'];
  const allowedPaymentStatuses = ['paid_to_ota', 'pay_at_hotel', 'partially_paid', 'payment_pending'];
  const allowedCollectionStatuses = ['not_received', 'partially_received', 'fully_received'];

  if (!allowedBookingStatuses.includes(bookingStatus)) return showOtaEditError('Choose a valid OTA booking status.');
  if (!allowedPaymentStatuses.includes(paymentStatus)) return showOtaEditError('Choose a valid OTA payment status.');
  if (!allowedCollectionStatuses.includes(collectionStatus)) return showOtaEditError('Choose a valid hotel collection status.');

  for (const [label, value] of [
    ['Guest paid to OTA', paidAmount],
    ['Amount received by hotel', hotelReceived],
    ['Commission', commissionInput]
  ]) {
    if (!Number.isFinite(value) || value < 0) return showOtaEditError(`${label} must be zero or a positive amount.`);
  }
  if (commissionType === 'percentage' && commissionInput > 100) {
    return showOtaEditError('Commission percentage cannot be more than 100%.');
  }
  const bookingTotal = Number(otaEditReservation && otaEditReservation.total_amount) || 0;
  if (commissionType === 'fixed' && commissionInput > bookingTotal) {
    return showOtaEditError(`Commission cannot be more than the booking total (${formatOtaMoney(bookingTotal)}).`);
  }
  if (paymentDate && !/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) {
    return showOtaEditError('Payment date must be a valid date.');
  }

  const payload = {
    ota_reference: reference,
    ota_booking_status: bookingStatus,
    ota_booking_date: bookingDate,
    ota_payment_status: paymentStatus,
    ota_paid_amount: paidAmount,
    hotel_received_amount: hotelReceived,
    ota_commission_type: commissionType,
    // The server derives the same figures; sending the matching pair keeps a
    // historical value from being reused when the commission type changes.
    ota_commission_rate: commissionType === 'percentage' ? commissionInput : 0,
    ota_commission_amount: commissionType === 'fixed' ? commissionInput : 0,
    hotel_collection_status: collectionStatus,
    ota_payment_method: document.getElementById('ota-edit-payment-method').value || null,
    ota_payment_reference: document.getElementById('ota-edit-payment-reference').value.trim() || null,
    ota_payment_date: paymentDate,
    ota_booking_notes: document.getElementById('ota-edit-notes').value.trim() || null,
    internal_notes: document.getElementById('ota-edit-internal-notes').value.trim() || null,
    confirm_change: true
  };

  const save = document.getElementById('ota-edit-save');
  if (save) { save.disabled = true; save.textContent = 'Saving…'; }
  try {
    const res = await api(`/reservations/${reservationId}`, { method: 'PATCH', body: JSON.stringify(payload) });
    closeModal('modal-ota-edit');
    const updated = res.reservation || {};
    alert(`OTA booking ${updated.ota_reference || reference} updated.\nCommission ${formatOtaMoney(updated.ota_commission_amount)} · Expected settlement ${formatOtaMoney(updated.expected_settlement)}.`);
    loadOtaBookings();
  } catch (err) {
    showOtaEditError(err.message);
  } finally {
    if (save) { save.disabled = false; save.textContent = 'Save OTA Changes'; }
  }
}

async function recordOtaSettlement(reservationId, outstanding) {
  const raw = prompt(`OTA settlement received by the hotel (₹)`, Number(outstanding).toFixed(2));
  if (raw === null) return;
  const amount = Number(raw);
  if (!(amount > 0)) { alert('Enter a settlement amount greater than zero.'); return; }
  const reference = prompt('Settlement / bank reference (optional)') || null;
  const date = prompt('Settlement date (YYYY-MM-DD)', new Date().toISOString().slice(0, 10)) || null;
  try {
    await api(`/reservations/${reservationId}/ota-settlements`, {
      method: 'POST',
      body: JSON.stringify({ amount, reference, settlement_date: date })
    });
    alert('OTA settlement recorded. Guest payments were not affected.');
    loadOtaBookings();
  } catch (err) {
    alert(err.message);
  }
}

async function loadOtaReport() {
  const box = document.getElementById('ota-report-block');
  if (!box) return;
  box.classList.remove('hidden');
  box.innerHTML = '<div class="text-slate-400">Building OTA report…</div>';
  try {
    const from = (document.getElementById('ota-filter-from') || {}).value || '';
    const to = (document.getElementById('ota-filter-to') || {}).value || '';
    const qs = new URLSearchParams();
    if (from) qs.set('from', from);
    if (to) qs.set('to', to);
    const data = await api(`/reports/ota?${qs.toString()}`);
    const rows = data.sources || [];
    box.innerHTML = `
      <div class="flex justify-between items-center mb-2">
        <h4 class="text-xs font-bold text-white">OTA report ${kitchenText(data.from)} to ${kitchenText(data.to)}</h4>
        <button type="button" class="text-[11px] text-indigo-300 underline" onclick="downloadOtaCsv()">Download CSV</button>
      </div>
      <div class="overflow-x-auto"><table class="w-full text-left text-[11px]">
        <thead class="text-slate-400 uppercase text-[10px]">
          <tr><th class="py-1">Source</th><th>Bookings</th><th>Cancelled</th><th>Modified</th><th>Gross</th><th>OTA collected</th><th>Hotel collected</th><th>Commission</th><th>Expected</th><th>Actual</th><th>Outstanding</th></tr>
        </thead>
        <tbody>${rows.map(r => `<tr class="border-t border-slate-800">
          <td class="py-1">${kitchenText(r.booking_source)}</td>
          <td>${Number(r.bookings) || 0}</td><td>${Number(r.cancelled) || 0}</td><td>${Number(r.modified) || 0}</td>
          <td>₹${Number(r.gross_booking_value || 0).toLocaleString()}</td>
          <td>₹${Number(r.ota_collected || 0).toLocaleString()}</td>
          <td>₹${Number(r.hotel_collected || 0).toLocaleString()}</td>
          <td>₹${Number(r.commission || 0).toLocaleString()}</td>
          <td>₹${Number(r.expected_settlement || 0).toLocaleString()}</td>
          <td>₹${Number(r.actual_settlement || 0).toLocaleString()}</td>
          <td>₹${Number(r.outstanding_settlement || 0).toLocaleString()}</td>
        </tr>`).join('') || '<tr><td colspan="11" class="py-2 text-slate-500">No OTA bookings in this period.</td></tr>'}</tbody>
      </table></div>`;
  } catch (err) {
    box.innerHTML = `<div class="text-rose-400">${kitchenText(err.message)}</div>`;
  }
}

// Reports module panel. Uses the same authoritative /reports/ota endpoint and
// distinguishes gross value, OTA collections, hotel collections, commission and
// settlements so nothing is double-counted.
async function loadOtaReportPanel() {
  const box = document.getElementById('ota-report-panel');
  if (!box) return;
  const from = (document.getElementById('ota-report-from') || {}).value
    || (document.getElementById('pl-from') || {}).value || '';
  const to = (document.getElementById('ota-report-to') || {}).value
    || (document.getElementById('pl-to') || {}).value || '';
  const qs = new URLSearchParams();
  if (from) qs.set('from', from);
  if (to) qs.set('to', to);
  box.innerHTML = '<div class="text-slate-400">Loading OTA report…</div>';
  try {
    const data = await api(`/reports/ota?${qs.toString()}`);
    const rows = data.sources || [];
    const t = data.totals || {};
    const defs = data.definitions || {};
    const head = ['Source', 'Bookings', 'Cancelled', 'Modified', 'Gross value', 'OTA collected', 'Hotel collected', 'Commission', 'Expected settlement', 'Actual settlement', 'Outstanding'];
    box.innerHTML = `
      <div class="flex justify-between items-center mb-2">
        <span class="text-[11px] text-slate-400">${kitchenText(data.from)} to ${kitchenText(data.to)}</span>
        <button type="button" class="text-[11px] text-indigo-300 underline" onclick="downloadOtaCsv()">Download CSV</button>
      </div>
      <div class="overflow-x-auto"><table class="w-full text-left text-[11px] text-slate-300">
        <thead class="bg-slate-800/60 uppercase text-[10px] text-slate-400"><tr>${head.map(h => `<th class="px-2 py-1">${h}</th>`).join('')}</tr></thead>
        <tbody>${rows.map(r => `<tr class="border-t border-slate-800">
          <td class="px-2 py-1">${kitchenText(r.booking_source)}</td>
          <td class="px-2 py-1">${Number(r.bookings) || 0}</td>
          <td class="px-2 py-1">${Number(r.cancelled) || 0}</td>
          <td class="px-2 py-1">${Number(r.modified) || 0}</td>
          <td class="px-2 py-1">₹${Number(r.gross_booking_value || 0).toLocaleString()}</td>
          <td class="px-2 py-1">₹${Number(r.ota_collected || 0).toLocaleString()}</td>
          <td class="px-2 py-1">₹${Number(r.hotel_collected || 0).toLocaleString()}</td>
          <td class="px-2 py-1">₹${Number(r.commission || 0).toLocaleString()}</td>
          <td class="px-2 py-1">₹${Number(r.expected_settlement || 0).toLocaleString()}</td>
          <td class="px-2 py-1">₹${Number(r.actual_settlement || 0).toLocaleString()}</td>
          <td class="px-2 py-1">₹${Number(r.outstanding_settlement || 0).toLocaleString()}</td>
        </tr>`).join('') || '<tr><td colspan="11" class="px-2 py-2 text-slate-500">No OTA bookings in this period.</td></tr>'}</tbody>
        <tfoot><tr class="border-t-2 border-slate-700 font-bold text-white">
          <td class="px-2 py-1">Total</td><td class="px-2 py-1">${t.bookings || 0}</td><td class="px-2 py-1">${t.cancelled || 0}</td><td class="px-2 py-1">${t.modified || 0}</td>
          <td class="px-2 py-1">₹${Number(t.gross_booking_value || 0).toLocaleString()}</td>
          <td class="px-2 py-1">₹${Number(t.ota_collected || 0).toLocaleString()}</td>
          <td class="px-2 py-1">₹${Number(t.hotel_collected || 0).toLocaleString()}</td>
          <td class="px-2 py-1">₹${Number(t.commission || 0).toLocaleString()}</td>
          <td class="px-2 py-1">₹${Number(t.expected_settlement || 0).toLocaleString()}</td>
          <td class="px-2 py-1">₹${Number(t.actual_settlement || 0).toLocaleString()}</td>
          <td class="px-2 py-1">₹${Number(t.outstanding_settlement || 0).toLocaleString()}</td>
        </tr></tfoot>
      </table></div>
      <div class="grid grid-cols-2 md:grid-cols-4 gap-2 mt-3">
        <div class="bg-slate-800/50 rounded p-2"><div class="text-[10px] text-slate-400 uppercase">Prepaid via OTA</div><div class="font-mono text-white">${t.prepaid_bookings || 0} bookings</div></div>
        <div class="bg-slate-800/50 rounded p-2"><div class="text-[10px] text-slate-400 uppercase">Pay at hotel</div><div class="font-mono text-white">${t.pay_at_hotel_bookings || 0} bookings</div></div>
        <div class="bg-slate-800/50 rounded p-2"><div class="text-[10px] text-slate-400 uppercase">Partially paid</div><div class="font-mono text-white">${t.partially_paid_bookings || 0} bookings</div></div>
        <div class="bg-slate-800/50 rounded p-2"><div class="text-[10px] text-slate-400 uppercase">Payment pending</div><div class="font-mono text-white">${t.pending_bookings || 0} bookings</div></div>
      </div>
      <div class="mt-2 text-[10px] text-slate-500 leading-relaxed">
        ${Object.entries(defs).map(([k, v]) => `<div><strong>${kitchenText(k.replace(/_/g, ' '))}:</strong> ${kitchenText(v)}</div>`).join('')}
      </div>
      ${(data.settlements || []).length ? `<div class="mt-3"><div class="text-[11px] font-bold text-white mb-1">Recorded OTA settlements</div><div class="overflow-x-auto"><table class="w-full text-left text-[11px]"><thead class="text-slate-400 uppercase text-[10px]"><tr><th class="py-1">Date</th><th>Booking</th><th>OTA ref</th><th>Amount</th><th>Reference</th></tr></thead><tbody>${data.settlements.map(s => `<tr class="border-t border-slate-800"><td class="py-1">${kitchenText(s.settlement_date || String(s.created_at).slice(0, 10))}</td><td>${kitchenText(s.booking_reference)}</td><td>${kitchenText(s.ota_reference || '—')}</td><td>₹${Number(s.amount || 0).toLocaleString()}</td><td>${kitchenText(s.reference || '—')}</td></tr>`).join('')}</tbody></table></div></div>` : ''}`;
  } catch (err) {
    box.innerHTML = `<div class="text-rose-400">${kitchenText(err.message)}</div>`;
  }
}

async function downloadOtaCsv() {
  const from = (document.getElementById('ota-report-from') || {}).value
    || (document.getElementById('ota-filter-from') || {}).value || '';
  const to = (document.getElementById('ota-report-to') || {}).value
    || (document.getElementById('ota-filter-to') || {}).value || '';
  const qs = new URLSearchParams({ format: 'csv' });
  if (from) qs.set('from', from);
  if (to) qs.set('to', to);
  try {
    const res = await fetch(`${API_BASE}/reports/ota?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${localStorage.getItem('nexuzy_token')}` }
    });
    if (!res.ok) throw new Error('Could not export the OTA report');
    const blob = await res.blob();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `ota-report-${from || 'all'}-to-${to || 'today'}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  } catch (err) {
    alert(err.message);
  }
}

// A direct group needs no event or group name. Other sources keep the name.
function onGroupSourceChange() {
  const source = (document.getElementById('grp-source') || {}).value || 'direct';
  const nameInput = document.getElementById('grp-name');
  const label = document.getElementById('grp-name-label');
  const hint = document.getElementById('grp-name-hint');
  if (!nameInput) return;
  const direct = source === 'direct';
  nameInput.required = !direct;
  nameInput.placeholder = direct ? 'Not needed for a direct group' : 'e.g. Acme Corp Offsite';
  if (label) label.textContent = direct ? 'Group / Event Name (optional)' : 'Group / Event Name *';
  if (hint) hint.classList.toggle('hidden', !direct);
}

let editingGroupId = null;
let groupAllRooms = [];

function closeGroupModal() {
  editingGroupId = null;
  groupAllRooms = [];
  const deposit = document.getElementById('grp-deposit');
  if (deposit) deposit.disabled = false;
  const depositMethod = document.getElementById('grp-deposit-method');
  if (depositMethod) depositMethod.disabled = false;
  closeModal('modal-group');
}

async function openNewGroupModal() {
  editingGroupId = null;
  groupAllRooms = [];
  const today = new Date().toISOString().slice(0, 10);
  const nextWeek = new Date(Date.now() + 86400000 * 4).toISOString().slice(0, 10);
  const title = document.getElementById('grp-modal-title');
  if (title) title.textContent = 'Create Group Booking';
  const submitLabel = document.getElementById('grp-submit-label');
  if (submitLabel) submitLabel.textContent = 'Create Group Booking';
  document.getElementById('grp-start-date').value = today;
  document.getElementById('grp-end-date').value = nextWeek;
  ['grp-name', 'grp-contact-name', 'grp-contact-phone', 'grp-address', 'grp-city', 'grp-state'].forEach(id => {
    const field = document.getElementById(id);
    if (field) field.value = '';
  });
  const sourceField = document.getElementById('grp-source');
  if (sourceField) sourceField.value = 'direct';
  const depositField = document.getElementById('grp-deposit');
  if (depositField) { depositField.value = 0; depositField.disabled = false; }
  const depositMethod = document.getElementById('grp-deposit-method');
  if (depositMethod) { depositMethod.value = 'cash'; depositMethod.disabled = false; }
  const grpAdults = document.getElementById('grp-adults');
  if (grpAdults) grpAdults.value = 1;
  const grpChildren = document.getElementById('grp-children');
  if (grpChildren) grpChildren.value = 0;
  const countryField = document.getElementById('grp-country');
  if (countryField) countryField.value = 'India';
  onGroupSourceChange();

  const container = document.getElementById('grp-room-slots-container');
  container.innerHTML = '';
  await loadGroupFreeRooms();
  await addGroupRoomRow();

  openModal('modal-group');
}

// Admin / general manager can edit an existing group booking and its rooms.
async function openEditGroupModal(groupId) {
  try {
    const [data, roomsData] = await Promise.all([api(`/groups/${groupId}`), api('/rooms')]);
    const group = data.group;
    editingGroupId = groupId;
    groupAllRooms = roomsData.rooms || [];
    const title = document.getElementById('grp-modal-title');
    if (title) title.textContent = 'Edit Group Booking';
    const submitLabel = document.getElementById('grp-submit-label');
    if (submitLabel) submitLabel.textContent = 'Save Group Changes';
    document.getElementById('grp-name').value = group.group_name || '';
    const sourceField = document.getElementById('grp-source');
    if (sourceField) sourceField.value = group.booking_source || 'direct';
    document.getElementById('grp-contact-name').value = group.contact_name || '';
    document.getElementById('grp-contact-phone').value = group.contact_phone || '';
    document.getElementById('grp-address').value = group.address || '';
    document.getElementById('grp-city').value = group.city || '';
    document.getElementById('grp-state').value = group.state || '';
    const countryField = document.getElementById('grp-country');
    if (countryField) countryField.value = group.country || 'India';
    const grpAdults = document.getElementById('grp-adults');
    if (grpAdults) grpAdults.value = Number(group.adult_count) || 1;
    const grpChildren = document.getElementById('grp-children');
    if (grpChildren) grpChildren.value = Number(group.child_count) || 0;
    document.getElementById('grp-start-date').value = String(group.planned_start_date || '').slice(0, 10);
    document.getElementById('grp-end-date').value = String(group.planned_end_date || '').slice(0, 10);
    const depositField = document.getElementById('grp-deposit');
    if (depositField) { depositField.value = Number(group.deposit_amount) || 0; depositField.disabled = true; }
    const depositMethod = document.getElementById('grp-deposit-method');
    if (depositMethod) depositMethod.disabled = true;
    onGroupSourceChange();

    const container = document.getElementById('grp-room-slots-container');
    container.innerHTML = '';
    const editable = (data.rooms || []).filter(room => !['cancelled', 'checked_out'].includes(room.status));
    for (const room of editable) {
      await addGroupRoomRow({
        id: room.id,
        status: room.status,
        room_type_id: room.room_type_id,
        ac_type: room.ac_type || 'ac',
        assigned_room_id: room.assigned_room_id || '',
        room_number: room.room_number || '',
        guest_name: room.guest_name || '',
        guest_phone: room.guest_phone || '',
        nightly_rate: room.nightly_rate
      });
    }
    if (!editable.length) await addGroupRoomRow();
    updateGroupEditSummary();
    openModal('modal-group');
  } catch (err) {
    alert(err.message);
  }
}

// Rooms a group slot may use. The list holds only rooms that are free for the
// group dates, so a room already booked for those days is never offered.
let groupFreeRooms = [];
let groupRoomsForDates = '';

function groupDates() {
  const checkIn = (document.getElementById('grp-start-date') || {}).value || '';
  const checkOut = (document.getElementById('grp-end-date') || {}).value || '';
  return { checkIn, checkOut };
}

async function loadGroupFreeRooms() {
  const { checkIn, checkOut } = groupDates();
  if (!checkIn || !checkOut || checkIn >= checkOut) {
    groupFreeRooms = [];
    groupRoomsForDates = '';
    return;
  }
  try {
    const data = await api(`/rooms/availability?check_in=${checkIn}&check_out=${checkOut}`);
    groupFreeRooms = data.rooms || [];
  } catch (err) {
    groupFreeRooms = [];
    alert(err.message);
  }
  groupRoomsForDates = `${checkIn}|${checkOut}`;
}

// Rooms offered in a group room slot. Only rooms of the chosen room type are
// listed, so a Standard slot never offers a Deluxe room. A room picked in
// another slot is hidden, so one room cannot be booked twice.
function groupRoomOptions(roomTypeId, currentRow, acType) {
  const used = new Set();
  document.querySelectorAll('#grp-room-slots-container [name="slot-room"]').forEach(select => {
    if (currentRow && select === currentRow.querySelector('[name="slot-room"]')) return;
    if (select.value) used.add(select.value);
  });
  const wantedAc = String(acType || '').toLowerCase();
  const roomPool = editingGroupId ? groupAllRooms : groupFreeRooms;
  const rooms = roomPool.filter(room => {
    if (roomTypeId && room.room_type_id !== roomTypeId) return false;
    if (used.has(room.id)) return false;
    if (!wantedAc) return true;
    // A room set to AC / Non-AC can fill an AC slot or a Non-AC slot.
    const capability = String(room.cooling_capability || room.ac_type || 'ac').toLowerCase();
    return capability === 'both' || capability === wantedAc;
  });
  const unassigned = rooms.length ? `Unassigned (${rooms.length} free)` : 'No free room for this cooling type';
  const coolingLabel = (room) => {
    const capability = String(room.cooling_capability || room.ac_type || 'ac').toLowerCase();
    if (capability === 'both') return 'AC / Non-AC';
    return capability === 'non_ac' ? 'Non-AC' : 'AC';
  };
  return `<option value="">${unassigned}</option>${rooms
    .map(room => `<option value="${room.id}">Room #${room.room_number} · ${coolingLabel(room)}</option>`)
    .join('')}`;
}

function groupAcLabel(value) {
  return String(value || 'ac') === 'non_ac' ? 'Non-AC' : 'AC';
}

function groupAcOptionsHtml(mode, selected) {
  const choices = mode === 'ac' ? ['ac'] : mode === 'non_ac' ? ['non_ac'] : ['ac', 'non_ac'];
  const chosen = choices.includes(selected) ? selected : choices[0];
  return choices.map(value => `<option value="${value}" ${value === chosen ? 'selected' : ''}>${groupAcLabel(value)}</option>`).join('');
}

// Keep the cooling choice and the nightly rate in step with the room category.
// A category sold as AC only has one choice; a mixed category offers both.
function syncGroupSlotAc(row) {
  const typeSelect = row.querySelector('[name="slot-type"]');
  const acSelect = row.querySelector('[name="slot-ac"]');
  const roomSelect = row.querySelector('[name="slot-room"]');
  const rateInput = row.querySelector('[name="slot-rate"]');
  if (!typeSelect || !acSelect) return;
  const option = typeSelect.options[typeSelect.selectedIndex];
  const mode = (option && option.dataset.acMode) || 'ac';
  const previous = acSelect.value;
  acSelect.innerHTML = groupAcOptionsHtml(mode, previous);
  acSelect.disabled = mode !== 'both';
  const acType = acSelect.value || (mode === 'non_ac' ? 'non_ac' : 'ac');
  if (roomSelect) roomSelect.innerHTML = groupRoomOptions(typeSelect.value, row, acType);
  if (rateInput && option) {
    const variantRate = acType === 'non_ac' ? option.dataset.nonAcRate : option.dataset.acRate;
    const rate = Number(variantRate || option.dataset.rate);
    if (rate > 0) rateInput.value = rate;
  }
}

function onGroupSlotTypeChange(select) {
  const row = select.closest('div[id^="grp-slot-"]');
  if (row) syncGroupSlotAc(row);
}

function onGroupSlotAcChange(select) {
  const row = select.closest('div[id^="grp-slot-"]');
  if (!row) return;
  const typeSelect = row.querySelector('[name="slot-type"]');
  const option = typeSelect && typeSelect.options[typeSelect.selectedIndex];
  const roomSelect = row.querySelector('[name="slot-room"]');
  if (roomSelect) roomSelect.innerHTML = groupRoomOptions(typeSelect.value, row, select.value);
  const rateInput = row.querySelector('[name="slot-rate"]');
  if (rateInput && option) {
    const variantRate = select.value === 'non_ac' ? option.dataset.nonAcRate : option.dataset.acRate;
    const rate = Number(variantRate || option.dataset.rate);
    if (rate > 0) rateInput.value = rate;
  }
}

// Called when the group dates change: the room list follows the new dates.
async function refreshGroupRoomOptions() {
  await loadGroupFreeRooms();
  document.querySelectorAll('#grp-room-slots-container > div').forEach(row => {
    const typeSelect = row.querySelector('[name="slot-type"]');
    const roomSelect = row.querySelector('[name="slot-room"]');
    if (!typeSelect || !roomSelect) return;
    const chosen = roomSelect.value;
    const acSelect = row.querySelector('[name="slot-ac"]');
    roomSelect.innerHTML = groupRoomOptions(typeSelect.value, row, acSelect ? acSelect.value : null);
    if (chosen && [...roomSelect.options].some(option => option.value === chosen)) {
      roomSelect.value = chosen;
    }
  });
}

async function addGroupRoomRow(prefill = {}) {
  const container = document.getElementById('grp-room-slots-container');
  const roomTypes = (await api('/rooms/types')).roomTypes;
  const { checkIn, checkOut } = groupDates();
  if (!editingGroupId && checkIn && checkOut && groupRoomsForDates !== `${checkIn}|${checkOut}`) {
    await loadGroupFreeRooms();
  }

  const rowId = `grp-slot-${Date.now()}-${Math.random().toString().slice(2, 6)}`;
  const div = document.createElement('div');
  div.id = rowId;
  div.dataset.slotId = prefill.id || '';
  div.dataset.status = prefill.status || 'new';
  div.className = 'grid grid-cols-2 md:grid-cols-12 gap-1.5 md:gap-2 items-center p-1.5 md:p-2 bg-slate-800 rounded-lg text-xs';
  const chosenType = roomTypes.find(rt => rt.id === prefill.room_type_id) || roomTypes[0] || {};
  const firstRate = Number(prefill.nightly_rate || chosenType.base_rate) || 3500;
  const firstMode = chosenType.ac_sale_mode || 'ac';
  const chosenAc = prefill.ac_type || (firstMode === 'non_ac' ? 'non_ac' : 'ac');
  const locked = prefill.status === 'checked_in';
  const lock = locked ? 'disabled title="Checked-in room: change room from the room change / transfer option"' : '';
  div.innerHTML = `
    ${prefill.id ? `<input type="hidden" name="slot-id" value="${escapeHtml(prefill.id)}">` : ''}
    <select name="slot-type" onchange="onGroupSlotTypeChange(this)" class="col-span-2 md:col-span-3 px-2 py-1.5 bg-slate-900 border border-slate-700 rounded text-white" title="Room category" ${lock}>
      ${roomTypes.map(rt => `<option value="${rt.id}" ${rt.id === chosenType.id ? 'selected' : ''} data-rate="${rt.base_rate}" data-ac-mode="${rt.ac_sale_mode || 'ac'}" data-ac-rate="${rt.ac_base_rate !== null && rt.ac_base_rate !== undefined ? rt.ac_base_rate : rt.base_rate}" data-non-ac-rate="${rt.non_ac_base_rate !== null && rt.non_ac_base_rate !== undefined ? rt.non_ac_base_rate : rt.base_rate}">${escapeHtml(rt.name)}</option>`).join('')}
    </select>
    <select name="slot-ac" onchange="onGroupSlotAcChange(this)" class="md:col-span-2 px-2 py-1.5 bg-slate-900 border border-slate-700 rounded text-white" title="Cooling type priced for this slot" ${locked ? 'disabled' : ''}>
      ${groupAcOptionsHtml(firstMode, chosenAc)}
    </select>
    <select name="slot-room" class="md:col-span-2 px-2 py-1.5 bg-slate-900 border border-slate-700 rounded text-white" title="Room for these dates" ${lock}>
      ${groupRoomOptions(chosenType.id || '', div, chosenAc)}
    </select>
    <input type="text" name="slot-guest" value="${escapeHtml(prefill.guest_name || '')}" placeholder="Guest name" class="col-span-2 md:col-span-2 px-2 py-1.5 bg-slate-900 border border-slate-700 rounded text-white">
    <input type="text" name="slot-guest-phone" value="${escapeHtml(prefill.guest_phone || '')}" placeholder="Guest phone" class="col-span-2 md:col-span-1 px-2 py-1.5 bg-slate-900 border border-slate-700 rounded text-white min-w-0">
    <div class="col-span-2 md:col-span-2 flex items-center space-x-1 min-w-0">
      <input type="number" name="slot-rate" value="${firstRate}" title="Nightly rate" class="w-full min-w-0 px-2 py-1.5 bg-slate-900 border border-slate-700 rounded text-white font-mono">
      <button type="button" onclick="removeGroupEditRoomRow(this)" class="text-rose-400 font-bold px-1" title="Remove room">&times;</button>
    </div>
  `;
  container.appendChild(div);
  updateGroupEditSummary();
  const roomSelect = div.querySelector('[name="slot-room"]');
  if (roomSelect && prefill.assigned_room_id) {
    if (![...roomSelect.options].some(option => option.value === prefill.assigned_room_id)) {
      const label = prefill.room_number ? `Room #${prefill.room_number}` : 'Current room';
      roomSelect.insertAdjacentHTML('beforeend', `<option value="${escapeHtml(prefill.assigned_room_id)}">${escapeHtml(label)}</option>`);
    }
    roomSelect.value = prefill.assigned_room_id;
  }
}

// Remove a room slot from the edit form with a confirmation that explains the
// advance redistribution. Existing removed slots are cancelled on save; history
// and receipts stay unchanged. Checked-in rooms cannot be removed here.
function removeGroupEditRoomRow(button) {
  const row = button.closest('#grp-room-slots-container > div');
  if (!row) return;
  const status = row.dataset.status || 'new';
  if (status === 'checked_in') {
    alert('A checked-in room cannot be removed. Check out the room first.');
    return;
  }
  const allRows = [...document.querySelectorAll('#grp-room-slots-container > div')];
  if (allRows.length <= 1) {
    alert('At least one room is required in a group booking.');
    return;
  }
  const deposit = Number((document.getElementById('grp-deposit') || {}).value) || 0;
  const remaining = allRows.filter(item => item !== row);
  const distributable = remaining.filter(item => item.dataset.status !== 'checked_in').length || remaining.length;
  const preview = deposit > 0 && distributable > 0 ? `\nThe group advance of ₹${deposit.toLocaleString()} will be redistributed equally: about ₹${(deposit / distributable).toLocaleString('en-IN', { maximumFractionDigits: 2 })} per eligible room.` : '';
  const slotLabel = row.querySelector('[name="slot-room"]');
  const roomLabel = slotLabel && slotLabel.selectedOptions[0] ? slotLabel.selectedOptions[0].textContent : 'this room';
  if (!confirm(`Remove ${roomLabel} from this group?\nThe room slot is cancelled, availability is released and financial history is kept.${preview}`)) return;
  row.remove();
  updateGroupEditSummary();
}

function updateGroupEditSummary() {
  const box = document.getElementById('grp-edit-summary');
  if (!box) return;
  if (!editingGroupId) {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }
  const rows = [...document.querySelectorAll('#grp-room-slots-container > div')];
  const deposit = Number((document.getElementById('grp-deposit') || {}).value) || 0;
  const reservedCount = rows.filter(row => row.dataset.status !== 'checked_in').length;
  const checkedInCount = rows.length - reservedCount;
  const equalShare = reservedCount > 0 ? deposit / reservedCount : 0;
  box.classList.remove('hidden');
  box.innerHTML = `<div class="flex flex-wrap gap-x-4 gap-y-1"><span><b>Rooms on save:</b> ${rows.length}</span><span><b>Checked-in:</b> ${checkedInCount}</span><span><b>Reserved / new:</b> ${reservedCount}</span><span><b>Group advance:</b> ₹${deposit.toLocaleString()}</span><span><b>Equal share for reserved rooms:</b> ₹${equalShare.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</span></div><div class="text-[10px] text-slate-400 mt-1">Removing a reserved room cancels its slot and redistributes eligible unapplied advance equally. Checked-in rooms must be checked out first. Existing receipts are never changed.</div>`;
}

async function handleGroupSubmit(e) {
  e.preventDefault();
  const slotRows = document.querySelectorAll('#grp-room-slots-container > div');
  if (!slotRows.length) {
    alert('Please add at least one room slot.');
    return;
  }

  const rooms = [];
  slotRows.forEach(row => {
    const slotId = (row.querySelector('[name="slot-id"]') || {}).value || '';
    const item = {
      room_type_id: row.querySelector('[name="slot-type"]').value,
      ac_type: row.querySelector('[name="slot-ac"]').value || 'ac',
      assigned_room_id: row.querySelector('[name="slot-room"]').value || null,
      guest_name: row.querySelector('[name="slot-guest"]').value || '',
      guest_phone: (row.querySelector('[name="slot-guest-phone"]') || {}).value || '',
      nightly_rate: Number(row.querySelector('[name="slot-rate"]').value) || 3500
    };
    if (slotId) item.id = slotId;
    rooms.push(item);
  });

  const payload = {
    group_name: document.getElementById('grp-name').value,
    booking_source: document.getElementById('grp-source').value,
    contact_name: document.getElementById('grp-contact-name').value,
    contact_phone: document.getElementById('grp-contact-phone').value,
    address: document.getElementById('grp-address').value,
    city: document.getElementById('grp-city').value,
    state: document.getElementById('grp-state').value,
    country: document.getElementById('grp-country').value,
    adult_count: Number(document.getElementById('grp-adults').value || 1),
    child_count: Number(document.getElementById('grp-children').value || 0),
    planned_start_date: document.getElementById('grp-start-date').value,
    planned_end_date: document.getElementById('grp-end-date').value,
    rooms
  };

  try {
    if (editingGroupId) {
      const res = await api(`/groups/${editingGroupId}`, { method: 'PATCH', body: JSON.stringify(payload) });
      alert(res.message || 'Group booking updated');
      groupAllRooms = [];
      const savedId = editingGroupId;
      closeGroupModal();
      loadGroupsData();
      loadDashboardData();
      return;
    }
    payload.deposit_amount = document.getElementById('grp-deposit').value;
    payload.deposit_method = document.getElementById('grp-deposit-method').value || 'cash';
    const res = await api('/groups', { method: 'POST', body: JSON.stringify(payload) });
    closeGroupModal();
    loadGroupsData();
    loadDashboardData();
    offerGroupAdvanceInvoice(
      res.groupId,
      `Group #: ${res.groupBookingNumber}\nRooms: ${rooms.length}\nAdvance: ₹${Number(payload.deposit_amount || 0).toLocaleString()}`
    );
  } catch (err) {
    alert(err.message);
  }
}

function openAddChargeModal(folioId) {
  currentSelectedFolioId = folioId;
  openModal('modal-add-charge');
}

async function handleAddChargeSubmit(e) {
  e.preventDefault();
  const payload = {
    department: document.getElementById('charge-dept').value,
    description: document.getElementById('charge-desc').value,
    quantity: document.getElementById('charge-qty').value,
    unit_price: document.getElementById('charge-price').value,
    tax_rate: document.getElementById('charge-tax-rate').value
  };

  try {
    await api(`/folios/${currentSelectedFolioId}/entries`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    alert('Charge posted to folio successfully!');
    closeModal('modal-add-charge');
    loadSelectedFolio();
    loadDashboardData();
    const checkoutModal = document.getElementById('modal-checkout');
    if (typeof checkoutPreviewState !== 'undefined' && checkoutPreviewState && typeof openCheckoutPreview === 'function' && checkoutModal && !checkoutModal.classList.contains('hidden')) {
      openCheckoutPreview(checkoutPreviewState.stayId);
    }
  } catch (err) {
    alert(err.message);
  }
}

function openAddPaymentModal(folioId) {
  currentSelectedFolioId = folioId;
  openModal('modal-add-payment');
}

async function handleAddPaymentSubmit(e) {
  e.preventDefault();
  const payload = {
    amount: document.getElementById('pay-amount').value,
    payment_method: document.getElementById('pay-method').value,
    transaction_ref: document.getElementById('pay-ref').value,
    notes: document.getElementById('pay-notes').value
  };

  try {
    const payloadWithKey = { ...payload, idempotency_key: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())) };
    const res = await api(`/folios/${currentSelectedFolioId}/payments`, {
      method: 'POST',
      body: JSON.stringify(payloadWithKey),
      headers: { 'Idempotency-Key': payloadWithKey.idempotency_key }
    });
    alert(res.duplicate ? `Payment already recorded. Receipt: ${res.receiptNumber}` : `Payment recorded! Receipt Number: ${res.receiptNumber}`);
    closeModal('modal-add-payment');
    loadSelectedFolio();
    loadDashboardData();
    if (checkoutPreviewState && !document.getElementById('modal-checkout').classList.contains('hidden')) {
      openCheckoutPreview(checkoutPreviewState.stayId);
    }
  } catch (err) {
    alert(err.message);
  }
}

function filterInHouseTable() {
  const query = document.getElementById('search-inhouse').value.toLowerCase();
  const rows = document.querySelectorAll('#tbody-inhouse tr');
  rows.forEach(r => {
    r.style.display = r.textContent.toLowerCase().includes(query) ? '' : 'none';
  });
}

// ---------------------------------------------------------------------------
// Nexuzy Booking website integration (Settings Integrations)
// The PMS makes every outbound call itself; the secret is shown only once.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Audit log export, pre-update copies and background jobs
// ---------------------------------------------------------------------------

async function exportAuditLog(format = 'csv') {
  try {
    const token = localStorage.getItem('nexuzy_token');
    const res = await fetch(`${API_BASE}/system/audit/export?format=${encodeURIComponent(format)}`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `audit-log-${new Date().toISOString().slice(0, 10)}.${format}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch (err) {
    alert(`Audit export failed: ${err.message}`);
  }
}

async function loadUpdateBackups() {
  const select = document.getElementById('update-backup-select');
  const status = document.getElementById('update-backup-status');
  try {
    const data = await api('/system/update/backups');
    const backups = Array.isArray(data.backups) ? data.backups : [];
    if (select) {
      select.innerHTML = backups.length
        ? backups.map(item => `<option value="${item.file}">${item.file} · ${(item.bytes / 1024 / 1024).toFixed(1)} MB · ${item.created_at.slice(0, 16).replace('T', ' ')}</option>`).join('')
        : '<option value="">No pre-update backups yet</option>';
    }
    if (status) {
      status.textContent = backups.length
        ? `${backups.length} copy/copies in the backups folder. One is also taken automatically before every update.`
        : 'Nothing yet — a copy is taken automatically before each update.';
    }
  } catch (err) {
    if (status) status.textContent = err.message;
  }
}

async function rollbackUpdate() {
  const select = document.getElementById('update-backup-select');
  const file = select ? select.value : '';
  if (!file) return alert('Take or select a pre-update backup first.');
  const ok = confirm(`Restore your data from ${file} on the next start?\n\nEverything recorded after that copy was taken will be lost.`);
  if (!ok) return;
  try {
    const res = await api('/system/update/rollback', { method: 'POST', body: JSON.stringify({ file }) });
    alert(res.message);
  } catch (err) {
    alert(`Rollback failed: ${err.message}`);
  }
}

async function loadJobQueue() {
  const el = document.getElementById('job-queue-status');
  if (!el) return;
  try {
    const data = await api('/system/jobs?limit=10');
    const counts = data.counts || {};
    const failed = (data.jobs || []).filter(job => job.status === 'failed');
    let text = `Pending ${counts.pending || 0} · running ${counts.running || 0} · done ${counts.done || 0} · failed ${counts.failed || 0}`;
    if (failed.length) {
      text += ` — latest error: ${failed[0].last_error || 'unknown'}`;
      text += ` (${failed[0].type})`;
    }
    el.textContent = text;
  } catch (err) {
    el.textContent = err.message;
  }
}

async function loadWebsiteIntegration() {
  const badge = document.getElementById('website-status-badge');
  if (!badge) return;
  try {
    const data = await api('/website');
    const integration = data.integration || {};
    const nameInput = document.getElementById('website-integration-name');
    if (nameInput) nameInput.value = integration.integration_name || '';
    const urlInput = document.getElementById('website-base-url');
    if (urlInput) urlInput.value = integration.base_url || '';
    const enabled = document.getElementById('website-enabled');
    if (enabled) enabled.checked = Boolean(integration.enabled);
    const availability = document.getElementById('website-availability');
    if (availability) availability.checked = Boolean(integration.availability_enabled);
    const reservations = document.getElementById('website-reservations');
    if (reservations) reservations.checked = Boolean(integration.reservation_enabled);
    const payments = document.getElementById('website-payments');
    if (payments) payments.checked = Boolean(integration.payment_enabled);
    const interval = document.getElementById('website-sync-interval');
    if (interval) interval.value = integration.sync_interval || 10;
    const days = document.getElementById('website-availability-days');
    if (days) days.value = integration.availability_days || 90;

    const connected = Boolean(integration.connected);
    // Restored from another PC: the row is here but its key is not, so the link
    // can never sign a request until it is reconnected. Saying "Enabled" would
    // hide that behind a permanently failing integration.
    const reconnect = Boolean(integration.reconnect_required);
    const lastSuccess = integration.last_success_at ? String(integration.last_success_at) : '';
    const lastFailure = integration.last_error_at ? String(integration.last_error_at) : '';
    // A stored error is only current when nothing has succeeded after it. The
    // badge used to say "last sync failed" for weeks after a later sync worked,
    // which made a healthy integration look broken.
    const failureCurrent = Boolean(integration.last_error)
      && (!lastSuccess || !lastFailure || lastFailure >= lastSuccess);
    badge.textContent = reconnect
      ? 'Reconnect required'
      : (integration.enabled
        ? (failureCurrent ? 'Enabled · last sync failed' : (lastSuccess ? 'Enabled · synced' : 'Enabled'))
        : (connected ? 'Credentials saved · disabled' : 'Not connected'));
    badge.className = 'px-2.5 py-1 rounded-lg text-[11px] font-bold border ' + (
      reconnect
        ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
        : (integration.enabled && !failureCurrent
          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
          : (failureCurrent ? 'border-rose-500/40 bg-rose-500/10 text-rose-300' : 'border-slate-700 bg-slate-800 text-slate-300'))
    );

    const keyEl = document.getElementById('website-key-id');
    if (keyEl) keyEl.textContent = integration.key_id ? integration.key_id : 'No credentials generated yet';
    const hintEl = document.getElementById('website-secret-hint');
    if (hintEl) hintEl.textContent = integration.secret_hint || '';
    const pendingEl = document.getElementById('website-pending');
    if (pendingEl) pendingEl.textContent = String(integration.pending_bookings || 0);
    const failedEl = document.getElementById('website-failed');
    if (failedEl) failedEl.textContent = String(integration.failed_events || 0);
    const lastEl = document.getElementById('website-last-success');
    if (lastEl) lastEl.textContent = integration.last_success_at || 'Never';
    const errorEl = document.getElementById('website-last-error');
    if (errorEl) {
      const warnings = Array.isArray(data.warnings) ? data.warnings : [];
      errorEl.textContent = reconnect
        ? 'These website credentials were saved on another computer, so this one cannot read them. Generate new credentials below and paste them into Nexuzy Booking to reconnect.'
        : (warnings.length
          ? ('Some settings data could not be read: ' + warnings.join(' · '))
          : (integration.last_error
            ? (failureCurrent
              ? integration.last_error
              : `Earlier error (${lastFailure || 'time not recorded'}): ${integration.last_error}. A later sync succeeded.`)
            : ''));
    }

    // Proof that the background scheduler is alive: without this line a saved
    // error from a previous run looked like the current state after a restart.
    const autoEl = document.getElementById('website-auto-sync');
    if (autoEl) {
      const auto = data.auto_sync || {};
      if (auto.disabled) {
        autoEl.textContent = 'Automatic sync is switched off on this server (NXB_DISABLE_WEBSITE_SYNC=1).';
      } else if (!auto.started) {
        autoEl.textContent = 'Automatic sync is not running in this process. Restart Nexuzy PMS.';
      } else {
        const when = auto.last_attempt_at
          ? new Date(auto.last_attempt_at).toLocaleString()
          : 'waiting for the first check';
        const interval = integration.sync_interval || 10;
        autoEl.textContent = `Automatic sync is running: it checks the connection and pulls website bookings every ${interval} seconds. Last check: ${when}.`;
      }
    }

    // Persistence proof: the row lives in this database file and was last
    // written at saved_at. A changing path between restarts explains lost settings.
    const dbEl = document.getElementById('website-db-path');
    if (dbEl) {
      const savedAt = integration.saved_at ? ' · last saved ' + integration.saved_at + ' UTC' : '';
      dbEl.textContent = data.database ? 'Saved in ' + data.database + savedAt : savedAt.replace(/^ · /, '');
    }

    // Every key ever issued for this hotel, with revoke and delete actions.
    const keysBody = document.getElementById('website-api-keys');
    if (keysBody) {
      const keys = Array.isArray(data.keys) ? data.keys : [];
      if (!keys.length) {
        keysBody.innerHTML = '<tr><td colspan="5" class="px-3 py-4 text-center text-slate-500">No API keys yet.</td></tr>';
      } else {
        keysBody.innerHTML = keys.map(function (row) {
          const active = row.status === 'active';
          const badge = active
            ? '<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">Active</span>'
            : '<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-slate-700/40 text-slate-400 border border-slate-600">Revoked</span>';
          const current = row.current ? '<span class="ml-1 text-[9px] font-bold text-sky-300">CURRENT</span>' : '';
          return '<tr class="border-b border-slate-800/60">'
            + '<td class="px-3 py-2 font-mono text-[11px] text-slate-300 break-all">' + row.key_id + current + '</td>'
            + '<td class="px-3 py-2 text-slate-400">' + (row.secret_hint || '—') + '</td>'
            + '<td class="px-3 py-2">' + badge + '</td>'
            + '<td class="px-3 py-2 text-slate-400">' + formatNexuzyDateTime(row.created_at) + '</td>'
            + '<td class="px-3 py-2 text-right whitespace-nowrap">'
            + (active ? '<button type="button" onclick="revokeApiKey(\'' + row.key_id + '\')" class="text-rose-300 hover:text-rose-200 font-bold mr-3">Revoke</button>' : '')
            + '<button type="button" onclick="deleteApiKey(\'' + row.key_id + '\')" class="text-slate-400 hover:text-rose-300 font-bold">Delete</button>'
            + '</td></tr>';
        }).join('');
      }
    }

    const generateBtn = document.getElementById('website-generate-btn');
    if (generateBtn) generateBtn.textContent = connected ? 'Regenerate secret' : 'Generate integration secret';
    const revokeBtn = document.getElementById('website-revoke-btn');
    if (revokeBtn) revokeBtn.style.display = connected ? '' : 'none';

    const tbody = document.getElementById('website-sync-log');
    if (tbody) {
      const logs = data.logs || [];
      if (!logs.length) {
        tbody.innerHTML = '<tr><td colspan="5" class="px-3 py-4 text-center text-slate-500">No synchronisation activity yet.</td></tr>';
      } else {
        tbody.innerHTML = logs.slice(0, 20).map(function (row) {
          const tone = row.status === 'ok'
            ? 'text-emerald-300'
            : (row.status === 'failed' ? 'text-rose-300' : 'text-amber-300');
          return '<tr class="border-b border-slate-800/60">'
            + '<td class="px-3 py-2 text-slate-400">' + formatNexuzyDateTime(row.created_at) + '</td>'
            + '<td class="px-3 py-2 text-slate-300">' + (row.direction || '') + '</td>'
            + '<td class="px-3 py-2 font-mono text-[11px] text-slate-300">' + (row.event_type || '') + '</td>'
            + '<td class="px-3 py-2 ' + tone + ' font-semibold">' + (row.status || '') + '</td>'
            + '<td class="px-3 py-2 text-slate-500">' + (row.detail || '') + '</td>'
            + '</tr>';
        }).join('');
      }
    }
  } catch (err) {
    badge.textContent = 'Could not load settings';
    badge.className = 'px-2.5 py-1 rounded-lg text-[11px] font-bold border border-rose-500/40 bg-rose-500/10 text-rose-300';
    const errorEl = document.getElementById('website-last-error');
    if (errorEl) {
      errorEl.textContent = `Website integration settings could not be loaded: ${err.message}. `
        + 'Your saved URL and credentials are stored in the hotel database and have not been deleted — do not re-enter them. '
        + 'Restart Nexuzy PMS once so the database is upgraded, then reload this page.';
    }
  }
}

async function handleSaveWebsiteIntegration(e) {
  if (e) e.preventDefault();
  try {
    const res = await api('/website', {
      method: 'PATCH',
      body: JSON.stringify({
        integration_name: (document.getElementById('website-integration-name') || {}).value || '',
        base_url: (document.getElementById('website-base-url') || {}).value || '',
        is_enabled: Boolean((document.getElementById('website-enabled') || {}).checked),
        availability_enabled: Boolean((document.getElementById('website-availability') || {}).checked),
        reservation_enabled: Boolean((document.getElementById('website-reservations') || {}).checked),
        payment_enabled: Boolean((document.getElementById('website-payments') || {}).checked),
        sync_interval: Number((document.getElementById('website-sync-interval') || {}).value || 10),
        availability_days: Number((document.getElementById('website-availability-days') || {}).value || 90)
      })
    });
    alert(res.success ? 'Website integration settings saved.' : 'Could not save the settings.');
    await loadWebsiteIntegration();
  } catch (err) {
    alert(err.message);
  }
}

async function connectWebsiteWithApiKey() {
  const baseUrl = ((document.getElementById('website-base-url') || {}).value || '').trim();
  const keyId = ((document.getElementById('website-key-input') || {}).value || '').trim();
  const secret = ((document.getElementById('website-secret-input') || {}).value || '').trim();
  if (!baseUrl || !keyId || !secret) {
    alert('Enter the website URL, API key and API secret from Nexuzy Booking first.');
    return;
  }
  try {
    const res = await api('/website/connect', {
      method: 'POST',
      body: JSON.stringify({ base_url: baseUrl, key_id: keyId, secret })
    });
    if (!res.success) {
      alert(res.error || 'The website did not accept these credentials.');
    } else {
      const secretInput = document.getElementById('website-secret-input');
      if (secretInput) secretInput.value = '';
      alert('Connected. This hotel\'s details, room rates and availability are being pulled into the website now.');
    }
    await loadWebsiteIntegration();
  } catch (err) {
    alert(err.message);
  }
}

async function generateWebsiteSecret() {
  const connected = document.getElementById('website-key-id') && document.getElementById('website-key-id').textContent.indexOf('nxb_') === 0;
  if (connected && !confirm('Regenerate the secret? The website will stop syncing until you paste the new secret into Nexuzy Booking.')) return;
  try {
    const res = await api('/website/generate', {
      method: 'POST',
      body: JSON.stringify({ rotate: Boolean(connected) })
    });
    const credentials = res.credentials || {};
    const panel = document.getElementById('website-secret-panel');
    const value = document.getElementById('website-secret-value');
    if (panel && value) {
      value.value = credentials.secret || '';
      const keyLabel = document.getElementById('website-secret-key');
      if (keyLabel) keyLabel.textContent = credentials.key_id || '';
      panel.classList.remove('hidden');
    }
    await loadWebsiteIntegration();
  } catch (err) {
    alert(err.message);
  }
}

function copyWebsiteSecret() {
  const value = document.getElementById('website-secret-value');
  if (!value) return;
  value.select();
  if (navigator.clipboard) navigator.clipboard.writeText(value.value);
  alert('Secret copied. Paste it into Nexuzy Booking Settings Nexuzy PMS.');
}

async function testWebsiteConnection() {
  try {
    const res = await api('/website/test', { method: 'POST' });
    alert(res.success
      ? 'Connection verified. The website accepted the signed handshake.'
      : ('Connection failed: ' + (res.error || 'unknown error')));
    await loadWebsiteIntegration();
  } catch (err) {
    alert('Connection failed: ' + err.message);
  }
}

async function syncWebsiteNow() {
  try {
    const res = await api('/website/sync', { method: 'POST', body: JSON.stringify({ scope: 'all' }) });
    alert(res.success ? 'Hotel profile, room categories and availability published.' : 'Sync finished with errors — see the log below.');
    await loadWebsiteIntegration();
  } catch (err) {
    alert(err.message);
  }
}

async function revokeApiKey(keyId) {
  if (!confirm('Revoke this API key? Requests signed with it stop working.')) return;
  try {
    const res = await api('/website/keys/' + encodeURIComponent(keyId) + '/revoke', { method: 'POST' });
    alert(res.message || 'API key revoked.');
    await loadWebsiteIntegration();
  } catch (err) {
    alert(err.message);
  }
}

async function deleteApiKey(keyId) {
  if (!confirm('Delete this API key from the list? This cannot be undone.')) return;
  try {
    const res = await api('/website/keys/' + encodeURIComponent(keyId), { method: 'DELETE' });
    alert(res.message || 'API key deleted.');
    await loadWebsiteIntegration();
  } catch (err) {
    alert(err.message);
  }
}

async function revokeWebsiteIntegration() {
  if (!confirm('Revoke the website connection? The PMS stops syncing. Bookings stay in both systems.')) return;
  try {
    const res = await api('/website/revoke', { method: 'POST' });
    alert(res.message || 'Connection revoked.');
    await loadWebsiteIntegration();
  } catch (err) {
    alert(err.message);
  }
}

// =========================================================
// Repeat guest recognition & loyalty pricing UI
// =========================================================
const guestRecognition = {
  res: { guestId: null, profile: null, candidates: [], timer: null, dismissedKey: '' },
  walkin: { guestId: null, profile: null, candidates: [], timer: null, dismissedKey: '' }
};
let loyaltySystemTiers = [];

function loyEsc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function guestRecognitionKey(kind) {
  const f = guestRecognitionInput(kind);
  return `${String(f.first_name || '').trim().toLowerCase()}|${String(f.last_name || '').trim().toLowerCase()}|${String(f.phone || '').replace(/[^0-9]/g, '')}|${String(f.email || '').trim().toLowerCase()}`;
}

function resetGuestRecognition(kind) {
  const state = guestRecognition[kind];
  if (!state) return;
  clearTimeout(state.timer);
  state.guestId = null;
  state.profile = null;
  state.candidates = [];
  state.dismissedKey = '';
  const panel = document.getElementById(`${kind}-loyalty-panel`);
  if (panel) {
    panel.classList.add('hidden');
    panel.innerHTML = '';
  }
}

// Staff chose "not this guest" or "new guest". Hide the match until the name,
// phone or email changes, so the next keystroke does not link the old profile.
function dismissGuestRecognition(kind) {
  const state = guestRecognition[kind];
  if (!state) return;
  state.dismissedKey = guestRecognitionKey(kind);
  state.guestId = null;
  state.profile = null;
  state.candidates = [];
  const panel = document.getElementById(`${kind}-loyalty-panel`);
  if (panel) {
    panel.classList.add('hidden');
    panel.innerHTML = '';
  }
}

function scheduleGuestResolve(kind) {
  const state = guestRecognition[kind];
  if (!state) return;
  clearTimeout(state.timer);
  state.timer = setTimeout(() => resolveGuestIdentity(kind), 400);
}

function guestRecognitionInput(kind) {
  if (kind === 'walkin') {
    return {
      first_name: (document.getElementById('walkin-first-name') || {}).value || '',
      last_name: (document.getElementById('walkin-last-name') || {}).value || '',
      phone: (document.getElementById('walkin-phone') || {}).value || '',
      email: (document.getElementById('walkin-email') || {}).value || ''
    };
  }
  return {
    first_name: (document.getElementById('res-first-name') || {}).value || '',
    last_name: '',
    phone: (document.getElementById('res-phone') || {}).value || '',
    email: (document.getElementById('res-email') || {}).value || ''
  };
}

async function resolveGuestIdentity(kind) {
  const state = guestRecognition[kind];
  if (!state) return;
  const fields = guestRecognitionInput(kind);
  const name = `${fields.first_name} ${fields.last_name}`.trim();
  if (!name && !fields.phone && !fields.email) {
    resetGuestRecognition(kind);
    return;
  }
  if (state.dismissedKey && state.dismissedKey === guestRecognitionKey(kind)) return;
  try {
    const result = await api('/reservations/guests/resolve', {
      method: 'POST',
      body: JSON.stringify({ name, phone: fields.phone, email: fields.email })
    });
    state.candidates = result.candidates || [];
    if (result.auto_link && state.candidates[0]) {
      await selectGuestForBooking(kind, state.candidates[0].guest_id, true);
    } else {
      state.guestId = null;
      state.profile = null;
      renderGuestPanel(kind, { candidates: state.candidates });
    }
  } catch (err) {
    console.warn('Guest recognition failed:', err.message);
  }
}

async function selectGuestForBooking(kind, guestId, silent) {
  const state = guestRecognition[kind];
  if (!state) return;
  try {
    const data = await api(`/reservations/guests/${encodeURIComponent(guestId)}/loyalty`);
    if (!data.profile) return;
    state.guestId = guestId;
    state.profile = data.profile;
    state.candidates = [];
    renderGuestPanel(kind, { profile: data.profile });
  } catch (err) {
    if (!silent) alert(err.message);
  }
}

function renderGuestPanel(kind, payload) {
  const panel = document.getElementById(`${kind}-loyalty-panel`);
  if (!panel) return;
  const state = guestRecognition[kind];
  if (payload.profile && state.profile) {
    const profile = state.profile;
    const settings = profile.settings || {};
    const tier = profile.loyalty_tier;
    const repeat = profile.status === 'REPEAT_GUEST';
    const tierText = tier ? `${loyEsc(tier.name)} · ${tier.discount_type === 'fixed' ? `₹${tier.discount_value}` : `${tier.discount_value}%`}` : 'No loyalty tier';
    const history = (profile.history || []).slice(0, 4).map(h => {
      const when = h.check_out || h.check_in || '';
      const room = h.room_type || h.room_category || 'Stay';
      return `<li>${loyEsc(when)} · ${loyEsc(room)}</li>`;
    }).join('');
    const applyChecked = repeat && settings.enabled ? 'checked' : '';
    const tierList = Array.isArray(profile.tiers) && profile.tiers.length ? profile.tiers : [];
    const maxPercent = Number(settings.max_discount_percent) || 100;
    const overridePercents = Array.from(new Set(tierList
      .filter(t => t.discount_type !== 'fixed' && Number(t.discount_value) > 0)
      .map(t => Number(t.discount_value))
      .concat([3, 5, 7, 10])))
      .filter(n => Number.isFinite(n) && n > 0 && n <= maxPercent)
      .sort((a, b) => a - b);
    const overrideBox = settings.allow_manual_override
      ? `<label class="flex items-center gap-2">Manual override <select id="${kind}-loyalty-override" class="input-field !w-36 !min-h-0 !py-1" onchange="refreshLoyaltyPreview('${kind}')"><option value="">System tier (no override)</option>${overridePercents.map(p => `<option value="${p}">${p}% discount</option>`).join('')}</select></label>`
      : '';
    panel.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
        <div><b class="text-slate-100">${loyEsc(profile.guest && profile.guest.name)}</b>
          <span class="ml-2 px-2 py-0.5 rounded-full border ${repeat ? 'border-emerald-500 text-emerald-300' : 'border-slate-600 text-slate-300'}">${repeat ? 'Repeat guest' : 'New guest'}</span>
        </div>
        ${state.candidates.length ? '' : `<button type="button" class="text-[11px] underline text-slate-400" onclick="dismissGuestRecognition('${kind}')">Not this guest — start new profile</button>`}
      </div>
      <div class="grid grid-cols-2 md:grid-cols-4 gap-2 mb-2 text-slate-300">
        <div><span class="text-slate-400">Completed stays</span><br><b class="text-slate-100">${Number(profile.completed_stays) || 0}</b></div>
        <div><span class="text-slate-400">Nights</span><br><b class="text-slate-100">${Number(profile.completed_nights) || 0}</b></div>
        <div><span class="text-slate-400">Loyalty tier</span><br><b class="text-slate-100">${tierText}</b></div>
        <div><span class="text-slate-400">Last checkout</span><br><b class="text-slate-100">${loyEsc(profile.last_checkout || '—')}</b></div>
      </div>
      ${history ? `<ul class="list-disc pl-4 mb-2 space-y-0.5 text-slate-300">${history}</ul>` : ''}
      <div class="flex flex-wrap items-center gap-3 text-slate-300">
        ${repeat ? `<label class="flex items-center gap-2"><input type="checkbox" id="${kind}-apply-loyalty" class="accent-indigo-500" ${applyChecked} ${settings.enabled ? '' : 'disabled'} onchange="refreshLoyaltyPreview('${kind}')"> Apply loyalty discount</label>` : ''}
        ${overrideBox}
        <span class="text-[11px] text-slate-400">${settings.enabled ? 'Discount applies to room rent only, not GST or add-ons.' : 'Loyalty pricing is off in Settings → Loyalty.'}</span>
      </div>
      <div id="${kind}-loyalty-preview" class="mt-2 text-[11px] text-slate-300"></div>`;
    panel.classList.remove('hidden');
    refreshLoyaltyPreview(kind);
    return;
  }
  const candidates = payload.candidates || [];
  if (!candidates.length) {
    panel.innerHTML = `<div class="flex items-center justify-between gap-2"><span class="text-slate-300">No saved guest profile matches. This booking will create a new guest profile.</span></div>`;
    panel.classList.remove('hidden');
    return;
  }
  const rows = candidates.slice(0, 5).map(c => `
    <div class="flex items-center justify-between gap-2 py-1 border-b border-slate-700 last:border-0">
      <div><b class="text-slate-100">${loyEsc(c.name)}</b> · ${loyEsc(c.phone || '')} ${c.email ? '· ' + loyEsc(c.email) : ''}
        <span class="ml-1 text-[10px] px-1.5 py-0.5 rounded border ${Number(c.completed_stays) > 0 ? 'border-emerald-500 text-emerald-300' : 'border-slate-600 text-slate-300'}">${Number(c.completed_stays) > 0 ? `${Number(c.completed_stays)} completed stay(s)${c.last_checkout ? ` · last ${loyEsc(String(c.last_checkout).slice(0, 10))}` : ''}` : 'No completed stay yet'}</span></div>
      <button type="button" class="btn-secondary !py-1 !px-2 text-[11px]" onclick="selectGuestForBooking('${kind}', '${loyEsc(c.guest_id)}', false)">Use this guest</button>
    </div>`).join('');
  panel.innerHTML = `<p class="text-slate-300 mb-1">${candidates.some(c => Number(c.completed_stays) > 0) ? 'Repeat guest found by phone/email or name. Check the name and use the right profile.' : 'Possible existing guest. Check the name and use the right profile.'} The system does not merge different people who share a phone or email.</p>${rows}<div class="mt-2"><button type="button" class="text-[11px] underline text-slate-400" onclick="dismissGuestRecognition('${kind}')">None of these — create new guest</button></div>`;
  panel.classList.remove('hidden');
}

function getGuestLoyaltyPayload(kind) {
  const state = guestRecognition[kind];
  if (!state || !state.guestId) return {};
  const payload = { guest_id: state.guestId, apply_loyalty: false };
  const apply = document.getElementById(`${kind}-apply-loyalty`);
  if (apply && apply.checked) payload.apply_loyalty = true;
  const override = document.getElementById(`${kind}-loyalty-override`);
  if (override && override.value !== '' && Number(override.value) > 0) {
    payload.loyalty_override_percent = Number(override.value);
    payload.loyalty_override_reason = 'Manual override by staff';
  }
  return payload;
}

// Shows the real selling rate after the system loyalty discount (or the chosen
// override), so the desk sees the final booking total before saving.
async function refreshLoyaltyPreview(kind) {
  const state = guestRecognition[kind];
  const box = document.getElementById(`${kind}-loyalty-preview`);
  if (!state || !state.guestId || !box) return;
  if (state.profile && !(state.profile.settings && state.profile.settings.enabled)) {
    box.textContent = '';
    return;
  }
  const payload = { guest_id: state.guestId };
  if (kind === 'walkin') {
    const select = document.getElementById('walkin-room-select');
    const opt = select && select.selectedOptions[0];
    payload.room_type_id = (opt && opt.dataset.type) || (document.getElementById('walkin-room-type') || {}).value || '';
    const nights = Math.max(1, Number((document.getElementById('walkin-nights') || {}).value || 1));
    const now = new Date();
    const toIso = d => d.toISOString().slice(0, 10);
    payload.check_in_date = toIso(now);
    payload.check_out_date = toIso(new Date(now.getTime() + nights * 86400000));
    payload.rooms = 1;
    payload.adults = Number((document.getElementById('walkin-adults') || {}).value || 1);
    payload.children = Number((document.getElementById('walkin-children') || {}).value || 0);
    payload.ac_preference = (document.getElementById('walkin-ac') || {}).value || null;
    payload.channel = 'walk_in';
  } else {
    const typeSelect = document.getElementById('res-room-type');
    payload.room_type_id = (typeSelect || {}).value || '';
    payload.check_in_date = (document.getElementById('res-check-in') || {}).value || '';
    payload.check_out_date = (document.getElementById('res-check-out') || {}).value || '';
    payload.rooms = Number((document.getElementById('res-room-count') || {}).value || 1);
    payload.adults = Number((document.getElementById('res-adults') || {}).value || 1);
    payload.children = Number((document.getElementById('res-children') || {}).value || 0);
    const ac = (document.getElementById('res-ac') || {}).value || 'any';
    payload.ac_preference = ac === 'any' ? null : ac;
    payload.channel = (document.getElementById('res-booking-source') || {}).value || 'direct';
  }
  if (!payload.room_type_id || !payload.check_in_date || !payload.check_out_date) {
    box.textContent = '';
    return;
  }
  const apply = document.getElementById(`${kind}-apply-loyalty`);
  payload.apply_loyalty = apply ? apply.checked : false;
  const override = document.getElementById(`${kind}-loyalty-override`);
  if (override && override.value !== '' && Number(override.value) > 0) {
    payload.loyalty_override_percent = Number(override.value);
  }
  try {
    const data = await api('/reservations/loyalty/quote', { method: 'POST', body: JSON.stringify(payload) });
    const b = data.breakdown || {};
    const q = b.quote || {};
    const discount = Number(b.loyalty_discount) || 0;
    const money = n => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
    let discountText = 'No discount';
    if (discount > 0) {
      discountText = `Discount: −${money(discount)}`;
    } else if (b.loyalty && b.loyalty.reason === 'no_tier') {
      discountText = 'No discount tier';
    } else if (apply && !apply.checked) {
      discountText = 'Discount not applied';
    } else if (b.loyalty && b.loyalty.reason && b.loyalty.reason !== 'eligible') {
      discountText = `Discount not applied (${loyEsc(String(b.loyalty.reason).replace(/_/g, ' '))})`;
    }
    const parts = [
      `Room rent ${money(q.room_total)}`,
      discountText,
      `GST ${money(b.gst)}`,
      `<b class="text-slate-100">Total ${money(b.total)}</b>`
    ];
    box.innerHTML = parts.join(' · ');
  } catch (err) {
    box.textContent = '';
  }
}

async function loadLoyaltySettings() {
  try {
    const data = await api('/settings/loyalty');
    const s = data.settings || {};
    const setCheck = (id, value) => { const el = document.getElementById(id); if (el) el.checked = Boolean(value); };
    const setVal = (id, value) => { const el = document.getElementById(id); if (el) el.value = value == null ? '' : value; };
    setCheck('loy-enabled', s.enabled);
    setCheck('loy-auto-recognize', s.auto_recognition !== false);
    setCheck('loy-allow-stacking', s.allow_stacking);
    setCheck('loy-allow-override', s.allow_manual_override);
    setVal('loy-min-nights', s.min_booking_nights || 1);
    setVal('loy-max-percent', s.max_discount_percent != null ? s.max_discount_percent : 100);
    setVal('loy-max-amount', s.max_discount_per_booking || 0);
    setVal('loy-min-room-price', s.min_room_price || 0);
    setVal('loy-offer-start', s.offer_start || '');
    setVal('loy-offer-end', s.offer_end || '');
    const channels = (s.channels || []).map(c => String(c).toLowerCase());
    document.querySelectorAll('.loy-channel').forEach(cb => { cb.checked = channels.includes(cb.value); });
    const days = (s.weekdays || []).map(Number);
    document.querySelectorAll('.loy-weekday').forEach(cb => { cb.checked = days.includes(Number(cb.value)); });
    loyaltySystemTiers = (Array.isArray(data.defaults) && data.defaults.length ? data.defaults : (data.tiers || [])).map(t => ({
      name: t.name, metric: t.metric || 'stays', min_value: Number(t.min_value) || 0,
      max_value: t.max_value === null || t.max_value === undefined || t.max_value === '' ? null : Number(t.max_value),
      discount_type: t.discount_type || 'percent', discount_value: Number(t.discount_value) || 0
    }));
    renderSystemTierRows();
  } catch (err) {
    console.warn('Loyalty settings load failed:', err.message);
  }
}

function renderSystemTierRows() {
  const tbody = document.getElementById('loy-tiers-body');
  if (!tbody) return;
  tbody.innerHTML = '';
  const tiers = loyaltySystemTiers.length ? loyaltySystemTiers : [
    { name: 'First stay', min_value: 0, max_value: 0, discount_type: 'percent', discount_value: 0 },
    { name: '2 stays', min_value: 2, max_value: 2, discount_type: 'percent', discount_value: 3 },
    { name: '3-5 stays', min_value: 3, max_value: 5, discount_type: 'percent', discount_value: 5 },
    { name: '6-10 stays', min_value: 6, max_value: 10, discount_type: 'percent', discount_value: 7 },
    { name: 'More than 10 stays', min_value: 11, max_value: null, discount_type: 'percent', discount_value: 10 }
  ];
  tiers.forEach(t => {
    const tr = document.createElement('tr');
    tr.className = 'border-t border-slate-700';
    const range = t.max_value === null || t.max_value === undefined
      ? `${Number(t.min_value) || 0}+ stays`
      : (Number(t.min_value) === 0 && Number(t.max_value) === 0
        ? 'First stay'
        : (Number(t.min_value) === Number(t.max_value) ? `${Number(t.min_value)} stays` : `${Number(t.min_value)}–${Number(t.max_value)} stays`));
    const discount = t.discount_type === 'fixed' ? `₹${Number(t.discount_value) || 0}` : `${Number(t.discount_value) || 0}%`;
    tr.innerHTML = `<td class="p-2 font-semibold text-slate-100">${loyEsc(t.name || range)}</td><td class="p-2 text-slate-300">${loyEsc(range)}</td><td class="p-2 text-slate-300">${loyEsc(discount)}</td>`;
    tbody.appendChild(tr);
  });
}

async function handleSaveLoyaltySettings(e) {
  e.preventDefault();
  const note = document.getElementById('loy-save-note');
  // The slabs are fixed system values: save the system list, never typed rows.
  const tiers = (loyaltySystemTiers.length ? loyaltySystemTiers : []).map((t, index) => ({
    name: t.name, metric: t.metric || 'stays', min_value: Number(t.min_value) || 0,
    max_value: t.max_value === null || t.max_value === undefined ? null : Number(t.max_value),
    discount_type: t.discount_type || 'percent', discount_value: Number(t.discount_value) || 0,
    is_active: true, sort_order: index + 1
  }));
  const settingsPayload = {
    enabled: document.getElementById('loy-enabled').checked,
    auto_recognition: document.getElementById('loy-auto-recognize').checked,
    allow_stacking: document.getElementById('loy-allow-stacking').checked,
    allow_manual_override: document.getElementById('loy-allow-override').checked,
    min_booking_nights: Number(document.getElementById('loy-min-nights').value || 1),
    max_discount_percent: Number(document.getElementById('loy-max-percent').value || 0),
    max_discount_per_booking: Number(document.getElementById('loy-max-amount').value || 0),
    min_room_price: Number(document.getElementById('loy-min-room-price').value || 0),
    offer_start: document.getElementById('loy-offer-start').value || null,
    offer_end: document.getElementById('loy-offer-end').value || null,
    channels: Array.from(document.querySelectorAll('.loy-channel')).filter(cb => cb.checked).map(cb => cb.value),
    weekdays: Array.from(document.querySelectorAll('.loy-weekday')).filter(cb => cb.checked).map(cb => Number(cb.value))
  };
  try {
    await api('/settings/loyalty', { method: 'PATCH', body: JSON.stringify(settingsPayload) });
    await api('/settings/loyalty/tiers', { method: 'PUT', body: JSON.stringify({ tiers }) });
    if (note) note.textContent = 'Saved.';
    await loadLoyaltySettings();
  } catch (err) {
    if (note) note.textContent = '';
    alert(err.message);
  }
}

async function loadLoyaltyReport() {
  const panel = document.getElementById('loyalty-report-panel');
  if (!panel) return;
  const from = document.getElementById('loyalty-report-from').value;
  const to = document.getElementById('loyalty-report-to').value;
  const query = new URLSearchParams();
  if (from) query.set('from', from);
  if (to) query.set('to', to);
  panel.textContent = 'Loading…';
  try {
    const data = await api('/reports/loyalty' + (query.toString() ? '?' + query.toString() : ''));
    const r = data.report || data;
    const cards = [
      ['Repeat guests', Number(r.total_repeat_guests) || 0],
      ['New guests', Number(r.total_new_guests) || 0],
      ['Repeat guest share', `${Number(r.repeat_guest_percentage) || 0}%`],
      ['Repeat booking revenue', `₹${Number(r.repeat_booking_revenue) || 0}`],
      ['Loyalty discounts given', `₹${Number(r.loyalty_discounts) || 0}`],
      ['Avg repeat booking value', `₹${Number(r.average_repeat_booking_value) || 0}`]
    ];
    const statHtml = cards.map(([label, value]) => `<div class="rounded-xl border border-slate-700 bg-slate-800/40 p-3"><div class="text-[11px] text-slate-400">${label}</div><div class="text-lg font-bold text-slate-100 mt-0.5">${value}</div></div>`).join('');
    const channelRows = (r.loyalty_by_channel || []).map(x => `<tr><td class="p-2">${loyEsc(x.channel)}</td><td class="p-2">${Number(x.uses) || 0}</td><td class="p-2">₹${Number(x.discount) || 0}</td></tr>`).join('');
    const tierRows = (r.loyalty_by_tier || []).map(x => `<tr><td class="p-2">${loyEsc(x.tier)}</td><td class="p-2">${Number(x.uses) || 0}</td><td class="p-2">₹${Number(x.discount) || 0}</td></tr>`).join('');
    const guestRows = (r.most_frequent_guests || []).map(g => `<tr><td class="p-2">${loyEsc(g.name)}</td><td class="p-2">${Number(g.completed_stays) || 0}</td><td class="p-2">${Number(g.completed_nights) || 0}</td><td class="p-2">₹${Number(g.lifetime_revenue) || 0}</td><td class="p-2">${loyEsc(g.loyalty_tier || '—')}</td></tr>`).join('');
    const table = (title, head, rows, empty) => `<div class="mt-4"><h4 class="font-bold text-slate-200 mb-1">${title}</h4><div class="overflow-x-auto rounded-xl border border-slate-700"><table class="w-full text-left text-xs"><thead class="bg-slate-800/60 text-slate-400"><tr>${head.map(h => `<th class="p-2">${h}</th>`).join('')}</tr></thead><tbody class="divide-y divide-slate-800">${rows || `<tr><td class="p-2 text-slate-400" colspan="${head.length}">${empty}</td></tr>`}</tbody></table></div></div>`;
    panel.innerHTML = `<div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2">${statHtml}</div>`
      + table('Discounts by channel', ['Channel', 'Uses', 'Discount'], channelRows, 'No loyalty discounts in this date range.')
      + table('Discounts by tier', ['Tier', 'Uses', 'Discount'], tierRows, 'No loyalty discounts in this date range.')
      + table('Most frequent guests', ['Guest', 'Stays', 'Nights', 'Revenue', 'Tier'], guestRows, 'No repeat guests found.');
  } catch (err) {
    panel.textContent = err.message || 'Could not load the loyalty report.';
  }
}
