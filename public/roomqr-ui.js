// Nexuzy PMS — Room QR management, printable posters and tax/guest settings.
// Loaded after app.js.

let roomQrState = { rooms: [], selected: new Set(), data: null, posterRoom: null, address: '', busy: false };

// A disabled feature must be refused in the screen as well as on the server,
// with a reason instead of a generic error.
function roomQrFeatureOff() {
  if (roomQrState.data && roomQrState.data.room_qr_enabled === false) {
    alert('Room QR is disabled by the hotel administrator. Enable it under Settings → Guest Portal and Room QR before printing or managing QR codes.');
    return true;
  }
  return false;
}

async function runRoomQrDiagnostics() {
  const host = document.getElementById('roomqr-diagnostics');
  if (!host) return;
  host.innerHTML = 'Running checks…';
  try {
    const data = await api('/room-qr/diagnostics');
    const checks = data.checks || [];
    const tone = (ok) => ok === true ? 'text-emerald-300' : (ok === false ? 'text-rose-300' : 'text-slate-400');
    const badge = (ok) => ok === true ? 'OK' : (ok === false ? 'Fix' : 'Info');
    host.innerHTML = `
      <div class="mb-2 text-[11px] text-slate-400">Guest URL: <span class="font-mono text-indigo-300">${qrEscape(data.guest_url || 'not available')}</span></div>
      <div class="overflow-x-auto"><table class="w-full text-left">
        <thead><tr class="text-[10px] uppercase text-slate-500"><th class="py-1 pr-3">Check</th><th class="py-1 pr-3">Result</th><th class="py-1">Detail</th></tr></thead>
        <tbody>${checks.map(check => `
          <tr class="border-t border-slate-800/70">
            <td class="py-1.5 pr-3 text-slate-300">${qrEscape(check.label)}</td>
            <td class="py-1.5 pr-3 font-bold ${tone(check.ok)}">${badge(check.ok)}</td>
            <td class="py-1.5 text-slate-400">${qrEscape(check.detail)}</td>
          </tr>`).join('')}</tbody>
      </table></div>`;
  } catch (err) {
    host.innerHTML = `<span class="text-rose-400">${qrEscape(err.message)}</span>`;
  }
}

function qrAddressQuery(prefix = '?') {
  return roomQrState.address ? `${prefix}address=${encodeURIComponent(roomQrState.address)}` : '';
}

function setRoomQrAddress(value) {
  roomQrState.address = String(value || '');
  loadRoomQrManagement();
}

function qrMoney(value) {
  return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function qrEscape(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

async function qrAuthFetch(path, options = {}) {
  const token = localStorage.getItem('nexuzy_token');
  const response = await fetch(`/api/v1${path}`, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {})
    }
  });
  if (response.status === 401) {
    handleLogout();
    throw new Error('Session expired. Please log in again.');
  }
  if (!response.ok) {
    let message = 'Request failed';
    try { message = (await response.json()).error || message; } catch (err) { /* binary error */ }
    throw new Error(message);
  }
  return response;
}

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function openBlobForPrint(blob) {
  const url = URL.createObjectURL(blob);
  const win = window.open(url, '_blank');
  if (!win) {
    alert('Allow pop-ups for Nexuzy PMS to open the printable poster, then print from the PDF viewer.');
  }
  setTimeout(() => URL.revokeObjectURL(url), 120000);
}

async function suggestGuestLanUrl() {
  const input = document.getElementById('guest-lan-url');
  const hint = document.getElementById('guest-lan-hint');
  if (!input) return;
  try {
    const status = await api('/network/status');
    const detected = status.guest_lan_url || status.lan_url;
    if (!detected) {
      if (hint) hint.textContent = 'No private LAN address detected. Connect this computer to the hotel Wi-Fi or Ethernet, then try again.';
      return;
    }
    input.value = detected;
    if (hint) hint.textContent = `Detected ${detected}. Save the configuration, then regenerate or reprint room QR posters.`;
  } catch (err) {
    if (hint) hint.textContent = err.message;
  }
}

function updateLocalTaxPreview() {
  const preview = document.getElementById('tax-local-preview');
  if (!preview) return;
  const amountEl = document.getElementById('tax-local-amount');
  const amount = Number((amountEl || {}).value || 0);
  const cap = Number((document.getElementById('tax-local-max-guests') || {}).value || 0);
  const type = (document.getElementById('tax-local-calculation-type') || {}).value || 'per_person_per_night';
  const labelEl = document.getElementById('tax-local-amount-label');
  if (labelEl) labelEl.textContent = type === 'percent_of_room_tariff' ? 'Tax percentage (%)' : 'Tax amount (₹)';
  if (amountEl) amountEl.max = type === 'percent_of_room_tariff' ? 100 : 100000;

  // Example: 2 rooms, 4 guests staying (2 eligible per room), 3 nights and a
  // taxable room tariff of ₹10,000.
  const rooms = 2;
  const actualGuests = 4;
  const nights = 3;
  const eligible = cap > 0 ? Math.min(actualGuests, cap * rooms) : actualGuests;
  const tariff = 10000;
  let total = 0;
  if (type === 'fixed_per_room_per_day' || type === 'fixed_per_room_per_night') total = amount * rooms * nights;
  else if (type === 'fixed_per_person_per_stay') total = amount * eligible;
  else if (type === 'per_person_per_night') total = amount * eligible * nights;
  else if (type === 'percent_of_room_tariff') total = (tariff * amount) / 100;
  else total = amount;

  const rounding = (document.getElementById('tax-local-rounding-mode') || {}).value;
  const rounded = rounding === 'round_individual' ? Math.round(total) : Math.round(total * 100) / 100;
  preview.textContent = amount > 0
    ? `Example (2 rooms, ${eligible} eligible guest(s), 3 nights, ₹${tariff.toLocaleString('en-IN')} tariff): ₹${rounded.toLocaleString('en-IN')}`
    : 'Enter a tax amount to see the calculation.';
}

document.addEventListener('DOMContentLoaded', () => {
  ['tax-local-amount', 'tax-local-max-guests'].forEach(id => {
    const field = document.getElementById(id);
    if (field) field.addEventListener('input', updateLocalTaxPreview);
  });
  ['tax-local-calculation-type', 'tax-local-rounding-mode'].forEach(id => {
    const field = document.getElementById(id);
    if (field) field.addEventListener('change', updateLocalTaxPreview);
  });
  updateLocalTaxPreview();
});

async function loadRoomQrManagement() {
  const tbody = document.getElementById('tbody-room-qr');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="6" class="px-4 py-6 text-center text-slate-500 text-xs">Loading room QR codes…</td></tr>';
  try {
    const data = await api(`/room-qr${qrAddressQuery()}`);
    roomQrState.data = data;
    roomQrState.rooms = data.rooms || [];
    roomQrState.selected = new Set();

    const summary = document.getElementById('roomqr-summary');
    if (summary) {
      const s = data.summary || {};
      const card = (label, value, tone = 'text-white') => `<div class="p-3 bg-slate-800/60 rounded-xl border border-slate-700"><div class="text-[10px] uppercase text-slate-500 font-bold">${label}</div><div class="text-lg font-black ${tone} mt-1 truncate" title="${qrEscape(String(value))}">${qrEscape(String(value))}</div></div>`;
      const portalOn = data.room_qr_enabled !== false && data.guest_portal_enabled !== false;
      const networkLabel = roomQrState.address || data.primary_address || 'Auto';
      summary.innerHTML = [
        card('Rooms', s.total || 0),
        card('Active QR', s.active || 0, 'text-emerald-400'),
        card('Disabled', s.disabled || 0, 'text-amber-400'),
        card('Not generated', s.not_generated || 0, 'text-slate-300'),
        card('Guest portal', portalOn ? 'Enabled' : 'Disabled', portalOn ? 'text-emerald-400' : 'text-rose-400'),
        card('Guest network', networkLabel, 'text-indigo-300')
      ].join('');
    }

    const warning = document.getElementById('roomqr-warning');
    if (warning) {
      if (data.room_qr_enabled === false) {
        warning.classList.remove('hidden');
        warning.textContent = 'Room QR is disabled by the hotel administrator. Existing room tokens are kept, but preview, printing and generation are paused until it is enabled again.';
      } else if (data.guest_portal_enabled === false) {
        warning.classList.remove('hidden');
        warning.textContent = 'Guest Portal is disabled, so a printed QR cannot open a guest session. Enable it in Settings before printing.';
      } else if (data.lan_enabled === false) {
        warning.classList.remove('hidden');
        warning.textContent = 'Local Network access is disabled. Guest phones cannot reach this computer, so QR codes are not generated until it is enabled.';
      } else if (!data.portal_base_url) {
        warning.classList.remove('hidden');
        warning.textContent = data.portal_warning || 'No private LAN guest address is configured. Connect this computer to the hotel Wi-Fi/Ethernet before generating QR codes. Guest URLs never use localhost.';
      } else if (data.portal_warning) {
        warning.classList.remove('hidden');
        warning.textContent = data.portal_warning;
      } else {
        warning.classList.add('hidden');
      }
    }
    const baseLabel = document.getElementById('roomqr-base-url');
    if (baseLabel) baseLabel.textContent = data.portal_base_url || 'Not configured';
    if (data.portal_base_url) {
      const portMatch = String(data.portal_base_url).match(/:([0-9]{2,5})$/);
      if (portMatch) baseLabel.textContent += ` · port ${portMatch[1]}`;
    }

    const addressSelect = document.getElementById('roomqr-address');
    if (addressSelect) {
      // One option per private network this computer is attached to. A hotel
      // with several routers or switches can print or preview the QR for the
      // network each phone uses, while posters carry every other network too.
      const networks = Array.isArray(data.addresses) ? data.addresses : [];
      const selectedAddress = roomQrState.address || data.primary_address || '';
      if (networks.length) {
        addressSelect.innerHTML = networks.map(item => {
          const value = item.address || '';
          const primary = value === data.primary_address;
          const suffix = primary ? ' (main network)' : (item.has_gateway === false ? ' (second router)' : ' (other network)');
          const label = `${item.interface || 'Network'} · ${item.guest_url || value}${suffix}`;
          return `<option value="${qrEscape(value)}" ${value === selectedAddress ? 'selected' : ''}>${qrEscape(label)}</option>`;
        }).join('');
      } else {
        addressSelect.innerHTML = data.portal_base_url
          ? `<option value="" selected>${qrEscape(data.portal_base_url)}</option>`
          : '<option value="">No private hotel network found</option>';
      }
    }

    const floorSelect = document.getElementById('roomqr-floor-filter');
    const buildingSelect = document.getElementById('roomqr-building-filter');
    if (floorSelect && floorSelect.options.length <= 1) {
      [...new Set(roomQrState.rooms.map(r => r.floor).filter(Boolean))].sort().forEach(floor => {
        floorSelect.insertAdjacentHTML('beforeend', `<option value="${qrEscape(floor)}">${qrEscape(floor)}</option>`);
      });
    }
    if (buildingSelect && buildingSelect.options.length <= 1) {
      [...new Set(roomQrState.rooms.map(r => r.building).filter(Boolean))].sort().forEach(building => {
        buildingSelect.insertAdjacentHTML('beforeend', `<option value="${qrEscape(building)}">${qrEscape(building)}</option>`);
      });
    }

    renderRoomQrTable();
    loadGuestRequestInbox();
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="6" class="px-4 py-6 text-center text-rose-400 text-xs">${qrEscape(err.message)}</td></tr>`;
  }
}

function qrStatusBadge(status) {
  if (status === 'active') return '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">Active</span>';
  if (status === 'disabled') return '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">Disabled</span>';
  return '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-700 text-slate-300">Not Generated</span>';
}

function renderRoomQrTable() {
  const tbody = document.getElementById('tbody-room-qr');
  if (!tbody) return;
  const search = (document.getElementById('roomqr-search')?.value || '').toLowerCase().trim();
  const floor = document.getElementById('roomqr-floor-filter')?.value || '';
  const building = document.getElementById('roomqr-building-filter')?.value || '';

  const rows = roomQrState.rooms.filter(room => {
    if (search && !String(room.room_number).toLowerCase().includes(search)) return false;
    if (floor && room.floor !== floor) return false;
    if (building && room.building !== building) return false;
    return true;
  });

  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="px-4 py-6 text-center text-slate-500 text-xs">No rooms match the current filters.</td></tr>';
    return;
  }

  const qrOff = roomQrState.data && roomQrState.data.room_qr_enabled === false;
  const offAttr = qrOff ? 'disabled title="Room QR is disabled by the administrator"' : '';
  tbody.innerHTML = rows.map(room => `
    <tr class="hover:bg-slate-800/40">
      <td class="px-4 py-3">
        <input type="checkbox" data-qr-select="${room.room_id}" ${roomQrState.selected.has(room.room_id) ? 'checked' : ''} class="h-3.5 w-3.5 accent-indigo-500">
      </td>
      <td class="px-4 py-3 font-bold text-white">Room ${qrEscape(room.room_number)}</td>
      <td class="px-4 py-3 text-slate-400">${qrEscape(room.floor || '—')}</td>
      <td class="px-4 py-3 text-slate-400">${qrEscape(room.building || '—')}</td>
      <td class="px-4 py-3">${qrStatusBadge(room.qr_status)}<div class="text-[10px] text-slate-500 mt-1">${room.generated_at ? qrEscape(String(room.generated_at).slice(0, 10)) : '—'}</div></td>
      <td class="px-4 py-3">
        <div class="flex flex-wrap justify-end gap-1.5">
          ${room.qr_status === 'not_generated'
            ? `<button ${offAttr} onclick="generateRoomQr('${room.room_id}')" class="px-2 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white text-[10px] font-bold disabled:opacity-40">Generate</button>`
            : `
              <button ${offAttr} onclick="previewRoomQr('${room.room_id}')" class="px-2 py-1 rounded bg-slate-700 hover:bg-slate-600 text-white text-[10px] font-bold disabled:opacity-40">View</button>
              <button ${offAttr} onclick="downloadRoomQr('${room.room_id}','pdf')" class="px-2 py-1 rounded bg-slate-700 hover:bg-slate-600 text-white text-[10px] font-bold disabled:opacity-40">Print</button>
              <button ${offAttr} onclick="downloadRoomQr('${room.room_id}','png')" class="px-2 py-1 rounded bg-slate-700 hover:bg-slate-600 text-white text-[10px] font-bold disabled:opacity-40">PNG</button>
              <button ${offAttr} onclick="toggleRoomQr('${room.room_id}', ${room.qr_status === 'active' ? 'false' : 'true'})" class="px-2 py-1 rounded ${room.qr_status === 'active' ? 'bg-amber-600/80 hover:bg-amber-500' : 'bg-emerald-600 hover:bg-emerald-500'} text-white text-[10px] font-bold disabled:opacity-40">${room.qr_status === 'active' ? 'Disable' : 'Enable'}</button>
              <button ${offAttr} onclick="regenerateRoomQr('${room.room_id}', '${qrEscape(room.room_number)}')" class="px-2 py-1 rounded bg-rose-700/80 hover:bg-rose-600 text-white text-[10px] font-bold disabled:opacity-40">Rotate</button>`
          }
        </div>
      </td>
    </tr>`).join('');

  tbody.querySelectorAll('[data-qr-select]').forEach(input => {
    input.addEventListener('change', () => {
      if (input.checked) roomQrState.selected.add(input.dataset.qrSelect);
      else roomQrState.selected.delete(input.dataset.qrSelect);
    });
  });
}

async function generateRoomQr(roomId) {
  if (roomQrFeatureOff() || roomQrState.busy) return;
  roomQrState.busy = true;
  try {
    const res = await api('/room-qr/generate', { method: 'POST', body: JSON.stringify({ room_ids: [roomId] }) });
    alert(res.message);
    await loadRoomQrManagement();
  } catch (err) { alert(err.message); } finally { roomQrState.busy = false; }
}

async function generateAllRoomQr() {
  if (roomQrFeatureOff() || roomQrState.busy) return;
  if (!confirm('Generate permanent QR codes for every room that does not have one yet?')) return;
  roomQrState.busy = true;
  try {
    const res = await api('/room-qr/generate-all', { method: 'POST', body: JSON.stringify({}) });
    alert(res.message);
    await loadRoomQrManagement();
  } catch (err) { alert(err.message); } finally { roomQrState.busy = false; }
}

async function generateSelectedRoomQr() {
  const ids = [...roomQrState.selected];
  if (!ids.length) return alert('Select at least one room first.');
  if (roomQrFeatureOff() || roomQrState.busy) return;
  roomQrState.busy = true;
  try {
    const res = await api('/room-qr/generate', { method: 'POST', body: JSON.stringify({ room_ids: ids }) });
    alert(res.message);
    await loadRoomQrManagement();
  } catch (err) { alert(err.message); } finally { roomQrState.busy = false; }
}

async function toggleRoomQr(roomId, enable) {
  if (roomQrFeatureOff() || roomQrState.busy) return;
  roomQrState.busy = true;
  try {
    const res = await api(`/room-qr/${roomId}`, { method: 'PATCH', body: JSON.stringify({ is_active: enable }) });
    alert(res.message);
    await loadRoomQrManagement();
  } catch (err) { alert(err.message); } finally { roomQrState.busy = false; }
}

async function disableSelectedRoomQr() {
  const ids = [...roomQrState.selected];
  if (!ids.length) return alert('Select at least one room first.');
  if (roomQrFeatureOff() || roomQrState.busy) return;
  if (!confirm(`Disable guest QR access for ${ids.length} room(s)? Printed posters for these rooms will stop working.`)) return;
  roomQrState.busy = true;
  try {
    for (const id of ids) {
      await api(`/room-qr/${id}`, { method: 'PATCH', body: JSON.stringify({ is_active: false }) });
    }
    alert('Selected room QR access disabled.');
    await loadRoomQrManagement();
  } catch (err) { alert(err.message); } finally { roomQrState.busy = false; }
}

async function regenerateRoomQr(roomId, roomNumber) {
  if (roomQrFeatureOff() || roomQrState.busy) return;
  if (!confirm(`Rotate the QR for Room ${roomNumber}? The old printed poster will stop working and must be replaced.`)) return;
  roomQrState.busy = true;
  try {
    const res = await api(`/room-qr/${roomId}/regenerate`, { method: 'POST', body: JSON.stringify({}) });
    alert(res.message);
    await loadRoomQrManagement();
  } catch (err) { alert(err.message); } finally { roomQrState.busy = false; }
}

async function downloadRoomQr(roomId, format) {
  if (roomQrFeatureOff()) return;
  try {
    const response = await qrAuthFetch(`/room-qr/${roomId}/poster?format=${format}${qrAddressQuery('&')}`);
    const blob = await response.blob();
    const room = roomQrState.rooms.find(r => r.room_id === roomId);
    const name = `room-${room ? room.room_number : roomId}-qr.${format === 'png' ? 'png' : 'pdf'}`;
    saveBlob(blob, name);
  } catch (err) { alert(err.message); }
}

function posterRoomIds() {
  return roomQrState.selected.size
    ? [...roomQrState.selected]
    : roomQrState.rooms.filter(r => r.qr_token || r.qr_status !== 'not_generated').map(r => r.room_id);
}

async function fetchPosterPdf(ids, networks) {
  const response = await qrAuthFetch('/room-qr/posters/pdf', {
    method: 'POST',
    body: JSON.stringify({
      room_ids: ids,
      address: roomQrState.address || null,
      networks
    })
  });
  return response.blob();
}

async function downloadSelectedRoomQr() {
  const ids = posterRoomIds();
  if (!ids.length) return alert('No generated QR codes to print.');
  if (roomQrFeatureOff() || roomQrState.busy) return;
  roomQrState.busy = true;
  try {
    saveBlob(await fetchPosterPdf(ids, 'single'), 'nexuzy-room-qr-posters.pdf');
  } catch (err) { alert(err.message); } finally { roomQrState.busy = false; }
}

async function printSelectedRoomQr() {
  const ids = posterRoomIds();
  if (!ids.length) return alert('No generated QR codes to print.');
  if (roomQrFeatureOff() || roomQrState.busy) return;
  roomQrState.busy = true;
  try {
    openBlobForPrint(await fetchPosterPdf(ids, 'single'));
  } catch (err) { alert(err.message); } finally { roomQrState.busy = false; }
}

// Multi-network package: every selected room, with the chosen network as the
// large code and one small labelled code for each other detected network.
async function printAllNetworkPosters() {
  const ids = posterRoomIds();
  if (!ids.length) return alert('No generated QR codes to print.');
  if (roomQrFeatureOff() || roomQrState.busy) return;
  if (!confirm('Print posters that also carry a QR code for every other hotel network? Use this when floors or buildings use different routers.')) return;
  roomQrState.busy = true;
  try {
    openBlobForPrint(await fetchPosterPdf(ids, 'all'));
  } catch (err) { alert(err.message); } finally { roomQrState.busy = false; }
}

async function downloadAllNetworkPosters() {
  const ids = posterRoomIds();
  if (!ids.length) return alert('No generated QR codes to print.');
  if (roomQrFeatureOff() || roomQrState.busy) return;
  roomQrState.busy = true;
  try {
    saveBlob(await fetchPosterPdf(ids, 'all'), 'nexuzy-room-qr-posters-all-networks.pdf');
  } catch (err) { alert(err.message); } finally { roomQrState.busy = false; }
}

async function previewRoomQr(roomId) {
  if (roomQrFeatureOff()) return;
  try {
    roomQrState.posterRoom = roomQrState.rooms.find(r => r.room_id === roomId) || null;
    const info = await api(`/room-qr/${roomId}`);
    const qr = info.qr || {};
    const img = document.getElementById('qr-poster-img');
    const link = document.getElementById('qr-portal-link');
    const meta = document.getElementById('qr-poster-meta');
    const response = await qrAuthFetch(`/room-qr/${roomId}/poster?format=png${qrAddressQuery('&')}`);
    const blob = await response.blob();
    if (img) img.src = URL.createObjectURL(blob);
    if (link) {
      link.textContent = qr.portal_url || 'Guest portal address not configured';
      link.href = qr.portal_url || '#';
      link.target = '_blank';
      link.rel = 'noopener';
    }
    if (meta) meta.textContent = `Room ${qr.room_number || ''} · ${qr.operational_status || ''} · ${qr.qr_status || ''}`;
    openModal('modal-qr-poster');
  } catch (err) { alert(err.message); }
}

function printCurrentRoomQr() {
  if (!roomQrState.posterRoom) return;
  downloadRoomQr(roomQrState.posterRoom.room_id, 'pdf');
}

function selectAllRoomQr(checked) {
  const visibleIds = roomQrState.rooms
    .filter(room => {
      const search = (document.getElementById('roomqr-search')?.value || '').toLowerCase().trim();
      const floor = document.getElementById('roomqr-floor-filter')?.value || '';
      const building = document.getElementById('roomqr-building-filter')?.value || '';
      if (search && !String(room.room_number).toLowerCase().includes(search)) return false;
      if (floor && room.floor !== floor) return false;
      if (building && room.building !== building) return false;
      return true;
    })
    .map(room => room.room_id);
  roomQrState.selected = new Set(checked ? visibleIds : []);
  renderRoomQrTable();
}

// ------------------------------------------------------------------
// Tax, QR and guest portal settings
// ------------------------------------------------------------------
function setChecked(id, value) {
  const el = document.getElementById(id);
  if (el) el.checked = Boolean(Number(value));
}

function populateTaxSettings(property) {
  const p = property || {};
  const setValue = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.value = value === undefined || value === null ? '' : value;
  };
  setValue('tax-room-gst', p.default_room_tax_rate ?? 12);
  setValue('tax-restaurant-gst', p.default_restaurant_tax_rate ?? 5);
  setChecked('tax-restaurant-enabled', p.restaurant_tax_enabled);
  setChecked('tax-local-enabled', p.local_tax_enabled);
  setValue('tax-local-name', p.local_tax_name || 'Local Tax');
  setValue('tax-local-amount', p.local_tax_amount ?? 0);
  setValue('tax-local-max-guests', p.local_tax_max_guests ?? 0);
  setValue('tax-local-calculation-type', p.local_tax_calculation_type || 'per_person_per_night');
  setValue('tax-local-rounding-mode', p.local_tax_rounding_mode
    || (Number(p.rounding_enabled) === 1 ? 'round_final' : 'none'));
  updateLocalTaxPreview();
  setChecked('guest-room-qr-enabled', p.room_qr_enabled);
  setChecked('guest-portal-enabled', p.guest_portal_enabled);
  setChecked('guest-order-enabled', p.guest_order_enabled);
  setChecked('guest-bill-enabled', p.guest_bill_enabled);
  setChecked('guest-service-enabled', p.guest_service_enabled);
  setChecked('guest-help-enabled', p.guest_help_enabled);
  setChecked('review-qr-enabled', p.review_qr_enabled === undefined || p.review_qr_enabled === null ? 1 : p.review_qr_enabled);
  setChecked('tax-without-gst-enabled', p.without_gst_billing_enabled === undefined || p.without_gst_billing_enabled === null ? 1 : p.without_gst_billing_enabled);
  setChecked('tax-without-gst-auto-delete-enabled', p.without_gst_auto_delete_enabled === undefined || p.without_gst_auto_delete_enabled === null ? 0 : p.without_gst_auto_delete_enabled);
  setValue('guest-lan-url', p.lan_guest_url || '');
  setValue('guest-wifi-instructions', p.wifi_instructions || '');
  setValue('guest-wifi-name', p.wifi_name || '');
  setValue('guest-wifi-password', p.wifi_password || '');
  setValue('guest-reception-contact', p.reception_contact || '');
  setValue('guest-emergency-contact', p.emergency_contact || '');
  refreshGuestLanHint();
}

async function refreshGuestLanHint() {
  const input = document.getElementById('guest-lan-url');
  const hint = document.getElementById('guest-lan-hint');
  if (!input || !hint) return;
  try {
    const status = await api('/network/status');
    const reachable = status.guest_lan_url || status.lan_url;
    const saved = String(input.value || '').trim();
    if (reachable && (!saved || /^(https?:\/\/)?(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(saved))) {
      hint.textContent = `This computer's reachable guest URL is ${reachable}. Click “Use this computer's detected Wi-Fi address” to fill it in.`;
    } else if (saved) {
      hint.textContent = `Saved guest URL: ${saved}. A guest phone must be on the same private network.`;
    } else {
      hint.textContent = 'Leave blank to use the detected address automatically.';
    }
  } catch (err) { /* Non-blocking hint only. */ }
}

function toggleWifiPasswordVisibility() {
  const input = document.getElementById('guest-wifi-password');
  const button = input && input.parentElement && input.parentElement.querySelector('button');
  if (!input) return;
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  if (button) button.textContent = show ? 'Hide' : 'Show';
}

async function handleSaveTaxConfig(event) {
  event.preventDefault();
  const value = (id) => document.getElementById(id)?.value;
  const checked = (id) => Boolean(document.getElementById(id)?.checked);
  let lanGuestUrl = value('guest-lan-url') || null;
  const hint = document.getElementById('guest-lan-hint');

  // A guest phone can never open 127.0.0.1/localhost: that means "this phone".
  // Replace a loopback or stale address with the host's real Wi-Fi/LAN URL so
  // saved QR codes always contain a reachable address and the current port.
  if (lanGuestUrl && /^(https?:\/\/)?(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(lanGuestUrl)) {
    try {
      const status = await api('/network/status');
      if (status.guest_lan_url) {
        lanGuestUrl = status.guest_lan_url;
        const input = document.getElementById('guest-lan-url');
        if (input) input.value = lanGuestUrl;
        if (hint) hint.textContent = `localhost was replaced with the reachable Wi-Fi address ${lanGuestUrl}.`;
        alert(`localhost cannot be used by a guest phone. The detected Wi-Fi address was used instead:\n${lanGuestUrl}`);
      } else {
        lanGuestUrl = null;
        if (hint) hint.textContent = 'No private LAN address was detected. Connect this computer to Wi-Fi/Ethernet; QR codes will stay unset until then.';
      }
    } catch (err) {
      if (hint) hint.textContent = err.message;
      alert(`Could not verify the guest LAN address: ${err.message}`);
      return;
    }
  }

  const payload = {
    default_room_tax_rate: Number(value('tax-room-gst')),
    default_restaurant_tax_rate: Number(value('tax-restaurant-gst')),
    restaurant_tax_enabled: checked('tax-restaurant-enabled'),
    local_tax_enabled: checked('tax-local-enabled'),
    local_tax_name: value('tax-local-name'),
    local_tax_amount: Number(value('tax-local-amount') || 0),
    local_tax_max_guests: Number(value('tax-local-max-guests') || 0),
    local_tax_calculation_type: value('tax-local-calculation-type'),
    local_tax_rounding_mode: value('tax-local-rounding-mode'),
    room_qr_enabled: checked('guest-room-qr-enabled'),
    guest_portal_enabled: checked('guest-portal-enabled'),
    guest_order_enabled: checked('guest-order-enabled'),
    guest_bill_enabled: checked('guest-bill-enabled'),
    guest_service_enabled: checked('guest-service-enabled'),
    guest_help_enabled: checked('guest-help-enabled'),
    review_qr_enabled: checked('review-qr-enabled'),
    without_gst_billing_enabled: checked('tax-without-gst-enabled'),
    without_gst_auto_delete_enabled: checked('tax-without-gst-auto-delete-enabled'),
    lan_guest_url: lanGuestUrl,
    wifi_instructions: value('guest-wifi-instructions'),
    wifi_name: value('guest-wifi-name'),
    wifi_password: value('guest-wifi-password'),
    reception_contact: value('guest-reception-contact'),
    emergency_contact: value('guest-emergency-contact')
  };

  try {
    const res = await api('/settings/property', { method: 'PATCH', body: JSON.stringify(payload) });
    currentProperty = res.property;
    updatePropertyUI();
    if (typeof loadRoomQrManagement === 'function') await loadRoomQrManagement();
    if (typeof loadReviewQr === 'function') loadReviewQr().catch(() => null);
    alert('Tax, Wi-Fi, Guest Review QR and guest portal configuration saved. Regenerate or reprint QR posters to show the latest Wi-Fi details.');
  } catch (err) {
    alert(err.message);
  }
}

// ---------- Guest service request inbox ----------
async function loadGuestRequestInbox() {
  const tbody = document.getElementById('tbody-guest-requests');
  if (!tbody) return;
  try {
    const data = await api('/guest-requests');
    const requests = (data.requests || []).filter(r => !['completed', 'rejected'].includes(r.status));
    if (!requests.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="text-center py-4 text-slate-500">No open guest requests</td></tr>';
      return;
    }
    const tone = s => s === 'pending' ? 'bg-amber-500/20 text-amber-300'
      : s === 'accepted' ? 'bg-sky-500/20 text-sky-300'
      : 'bg-indigo-500/20 text-indigo-300';
    tbody.innerHTML = requests.map(r => `
      <tr class="hover:bg-slate-800/40">
        <td class="px-4 py-2 font-bold text-white">${qrEscape(r.room_number || '—')}</td>
        <td class="px-4 py-2 uppercase text-[10px] font-bold text-slate-400">${qrEscape(String(r.category || '').replace(/_/g, ' '))}</td>
        <td class="px-4 py-2 text-slate-300">${qrEscape(r.description || r.notes || '—')}<div class="text-[9px] text-slate-500">${qrEscape(String(r.created_at || '').slice(0, 16))}</div></td>
        <td class="px-4 py-2"><span class="px-2 py-0.5 rounded text-[9px] font-bold uppercase ${tone(r.status)}">${qrEscape(String(r.status).replace(/_/g, ' '))}</span></td>
        <td class="px-4 py-2 text-right whitespace-nowrap">
          ${r.status === 'pending' ? `<button onclick="updateGuestRequestStatus('${qrEscape(r.id)}','accepted')" class="text-[10px] font-bold text-sky-300 mr-2">Accept</button>` : ''}
          <button onclick="updateGuestRequestStatus('${qrEscape(r.id)}','completed')" class="text-[10px] font-bold text-emerald-300">Complete</button>
        </td>
      </tr>`).join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" class="text-center py-4 text-rose-400">${qrEscape(err.message)}</td></tr>`;
  }
}

async function updateGuestRequestStatus(id, status) {
  try {
    await api(`/guest-requests/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) });
    await loadGuestRequestInbox();
  } catch (err) {
    alert(err.message);
  }
}
