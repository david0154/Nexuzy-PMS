// Management screens added after the core PMS UI.
// Kept in a separate file so the main application script stays maintainable.

const ROLE_LABELS = {
  admin: 'Administrator',
  general_manager: 'General Manager',
  front_desk: 'Front Desk',
  cashier: 'Cashier',
  captain: 'Restaurant Captain',
  waiter: 'Waiter',
  kitchen: 'Kitchen',
  housekeeping: 'Housekeeping',
  maintenance: 'Maintenance',
  inventory: 'Store / Inventory'
};

function adminEscape(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function adminMoney(value) {
  return `₹${(Number(value) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function roleOptions(selected) {
  return Object.entries(ROLE_LABELS).map(([value, label]) =>
    `<option value="${value}" ${value === selected ? 'selected' : ''}>${label}</option>`
  ).join('');
}

// =========================================================
// ROOM & ROOM-TYPE MANAGEMENT
// =========================================================
const roomManagerState = { types: [], rooms: [] };

async function openRoomManager() {
  openModal('modal-room-manager');
  await loadRoomManager();
}

async function loadRoomManager() {
  try {
    const [typesRes, roomsRes] = await Promise.all([api('/rooms/types'), api('/rooms')]);
    roomManagerState.types = typesRes.roomTypes || [];
    roomManagerState.rooms = roomsRes.rooms || [];
    renderRoomManager();
  } catch (err) {
    alert(err.message);
  }
}

function renderRoomManager() {
  const typeContainer = document.getElementById('room-types-table');
  const roomContainer = document.getElementById('rooms-table');
  const typeSelect = document.getElementById('room-type-select');
  if (!typeContainer || !roomContainer || !typeSelect) return;

  const selectedType = typeSelect.value;
  typeSelect.innerHTML = roomManagerState.types.length
    ? roomManagerState.types.map(t => `<option value="${t.id}">${adminEscape(t.name)} (${adminEscape(t.code)})</option>`).join('')
    : '<option value="">Create a room type first</option>';
  if (selectedType && roomManagerState.types.some(t => t.id === selectedType)) typeSelect.value = selectedType;

  typeContainer.innerHTML = roomManagerState.types.length ? roomManagerState.types.map(t => `
    <div class="flex items-center justify-between gap-2 p-2.5 bg-slate-800/50 border border-slate-700 rounded-lg">
      <div class="min-w-0">
        <div class="font-bold text-white truncate">${adminEscape(t.name)} <span class="text-[10px] font-mono text-slate-400">${adminEscape(t.code)}</span></div>
        <div class="text-[10px] text-slate-400">${Number(t.ac_pricing_enabled) ? `AC ${adminMoney(t.effective_ac_rate)} · Non-AC ${adminMoney(t.effective_non_ac_rate)}` : `Rate ${adminMoney(t.base_rate)}`} · ${t.max_occupancy} guests · GST ${t.tax_rate}%</div>
        <div class="text-[10px] text-slate-500">${t.ac_room_count || 0} AC · ${t.non_ac_room_count || 0} Non-AC · ${t.total_room_count || t.room_count || 0} total</div>
      </div>
      <div class="flex gap-1 shrink-0">
        <button onclick="editRoomType('${t.id}')" class="px-2 py-1 rounded bg-slate-700 hover:bg-slate-600 text-white text-[10px]">Edit</button>
        <button onclick="deleteRoomType('${t.id}')" class="px-2 py-1 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 text-[10px]">Delete</button>
      </div>
    </div>
  `).join('') : '<div class="text-slate-500 py-3">No room types yet.</div>';

  roomContainer.innerHTML = roomManagerState.rooms.length ? roomManagerState.rooms.map(r => `
    <div class="flex items-center justify-between gap-2 p-2.5 bg-slate-800/50 border border-slate-700 rounded-lg">
      <div class="min-w-0">
        <div class="font-bold text-white">Room ${adminEscape(r.room_number)} <span class="text-[10px] text-slate-400">${adminEscape(r.room_type_name)}</span></div>
        <div class="text-[10px] text-slate-400">${adminEscape(r.floor || 'Floor 1')} · ${adminEscape(r.building || 'Main Wing')} · ${adminEscape(roomCoolingLabel(r))} · ${adminEscape(String(r.operational_status || '').replace(/_/g, ' '))}</div>
      </div>
      <div class="flex gap-1 shrink-0">
        <button onclick="editRoom('${r.id}')" class="px-2 py-1 rounded bg-slate-700 hover:bg-slate-600 text-white text-[10px]">Edit</button>
        <button onclick="deleteRoom('${r.id}')" class="px-2 py-1 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 text-[10px]">Delete</button>
      </div>
    </div>
  `).join('') : '<div class="text-slate-500 py-3">No rooms yet. Create a room type, then add rooms.</div>';
}

function resetRoomTypeForm() {
  const form = document.getElementById('form-room-type');
  if (!form) return;
  form.reset();
  document.getElementById('room-type-id').value = '';
  document.getElementById('room-type-occupancy').value = 2;
  document.getElementById('room-type-extra').value = 500;
  document.getElementById('room-type-tax').value = 12;
  document.getElementById('room-type-variant-enabled').checked = false;
  document.getElementById('room-type-ac-mode').value = 'both';
  document.getElementById('room-type-ac-rate').value = '';
  document.getElementById('room-type-non-ac-rate').value = '';
  applyRoomTypeMode();
}

function applyRoomTypeMode() {
  const enabled = document.getElementById('room-type-variant-enabled').checked;
  const mode = document.getElementById('room-type-ac-mode').value || 'both';
  const acWrap = document.getElementById('room-type-ac-rate-wrap');
  const nonWrap = document.getElementById('room-type-non-ac-rate-wrap');
  if (acWrap) acWrap.classList.toggle('hidden', !enabled || mode === 'non_ac');
  if (nonWrap) nonWrap.classList.toggle('hidden', !enabled || mode === 'ac');
  updateRoomTypePreview();
}

function updateRoomTypePreview() {
  const box = document.getElementById('room-type-preview');
  if (!box) return;
  const id = document.getElementById('room-type-id').value;
  const type = roomManagerState.types.find(t => t.id === id);
  const rooms = roomManagerState.rooms.filter(r => !id || r.room_type_id === id);
  const bothCount = rooms.filter(r => String(r.cooling_capability || '') === 'both').length;
  const acCount = rooms.filter(r => String(r.cooling_capability || r.ac_type || 'ac') === 'ac').length;
  const nonAcCount = rooms.length - acCount - bothCount;
  const enabled = document.getElementById('room-type-variant-enabled').checked;
  const acRate = Number(document.getElementById('room-type-ac-rate').value) || 0;
  const nonAcRate = Number(document.getElementById('room-type-non-ac-rate').value) || 0;
  if (!enabled) {
    box.innerHTML = `${rooms.length} room(s) in this category · ${acCount} AC · ${nonAcCount} Non-AC · ${bothCount} Both. The single legacy rate applies until separate rates are enabled.`;
    return;
  }
  const diff = acRate - nonAcRate;
  const diffLabel = diff === 0 ? 'same price' : `${diff > 0 ? '+' : '-'}${adminMoney(Math.abs(diff))} AC difference`;
  box.innerHTML = `${rooms.length} room(s) · ${acCount} AC · ${nonAcCount} Non-AC · ${bothCount} Both<br>`
    + `AC ${adminMoney(acRate)} / night · Non-AC ${adminMoney(nonAcRate)} / night · ${diffLabel}`
    + (type ? '' : '<br>Save the category to apply these rates.');
}

function editRoomType(id) {
  const type = roomManagerState.types.find(t => t.id === id);
  if (!type) return;
  document.getElementById('room-type-id').value = type.id;
  document.getElementById('room-type-name').value = type.name || '';
  document.getElementById('room-type-code').value = type.code || '';
  document.getElementById('room-type-rate').value = type.base_rate || 0;
  document.getElementById('room-type-occupancy').value = type.max_occupancy || 2;
  document.getElementById('room-type-extra').value = type.extra_adult_rate || 0;
  document.getElementById('room-type-tax').value = type.tax_rate || 0;
  document.getElementById('room-type-amenities').value = type.amenities || '';
  document.getElementById('room-type-variant-enabled').checked = Boolean(Number(type.ac_pricing_enabled));
  document.getElementById('room-type-ac-mode').value = type.ac_sale_mode || 'both';
  document.getElementById('room-type-ac-rate').value = type.ac_base_rate ?? type.effective_ac_rate ?? '';
  document.getElementById('room-type-non-ac-rate').value = type.non_ac_base_rate ?? type.effective_non_ac_rate ?? '';
  applyRoomTypeMode();
}

async function handleRoomTypeSubmit(event) {
  event.preventDefault();
  const id = document.getElementById('room-type-id').value;
  const payload = {
    name: document.getElementById('room-type-name').value.trim(),
    code: document.getElementById('room-type-code').value.trim(),
    base_rate: Number(document.getElementById('room-type-rate').value),
    max_occupancy: Number(document.getElementById('room-type-occupancy').value),
    extra_adult_rate: Number(document.getElementById('room-type-extra').value),
    tax_rate: Number(document.getElementById('room-type-tax').value),
    amenities: document.getElementById('room-type-amenities').value.trim(),
    ac_pricing_enabled: document.getElementById('room-type-variant-enabled').checked ? 1 : 0,
    ac_sale_mode: document.getElementById('room-type-ac-mode').value || 'both',
    ac_base_rate: document.getElementById('room-type-ac-rate').value === '' ? null : Number(document.getElementById('room-type-ac-rate').value),
    non_ac_base_rate: document.getElementById('room-type-non-ac-rate').value === '' ? null : Number(document.getElementById('room-type-non-ac-rate').value)
  };
  try {
    await api(id ? `/rooms/types/${id}` : '/rooms/types', {
      method: id ? 'PATCH' : 'POST',
      body: JSON.stringify(payload)
    });
    resetRoomTypeForm();
    await loadRoomManager();
    if (typeof loadDashboardData === 'function') loadDashboardData();
  } catch (err) {
    alert(err.message);
  }
}

async function deleteRoomType(id) {
  if (!confirm('Delete this room type? It must not be used by any room or booking.')) return;
  try {
    await api(`/rooms/types/${id}`, { method: 'DELETE' });
    await loadRoomManager();
  } catch (err) {
    alert(err.message);
  }
}

function roomCoolingLabel(room) {
  const value = String(room && (room.cooling_capability || room.ac_type) || 'ac').toLowerCase();
  if (value === 'both') return 'Both (AC / Non-AC)';
  return value === 'non_ac' ? 'Non-AC only' : 'AC only';
}

// Shows the one-booking note only when the room is set to both.
function applyRoomCoolingNote() {
  const select = document.getElementById('room-ac-type');
  const note = document.getElementById('room-cooling-note');
  if (!select || !note) return;
  note.classList.toggle('hidden', select.value !== 'both');
}

function resetRoomForm() {
  const form = document.getElementById('form-room');
  if (!form) return;
  form.reset();
  document.getElementById('room-id').value = '';
  document.getElementById('room-building').value = 'Main Wing';
  document.getElementById('room-ac-type').value = 'ac';
  document.getElementById('room-accessible').checked = false;
  document.getElementById('room-smoking').checked = false;
  applyRoomCoolingNote();
}

function editRoom(id) {
  const room = roomManagerState.rooms.find(r => r.id === id);
  if (!room) return;
  document.getElementById('room-id').value = room.id;
  document.getElementById('room-number').value = room.room_number || '';
  document.getElementById('room-type-select').value = room.room_type_id;
  document.getElementById('room-floor').value = room.floor || '';
  document.getElementById('room-building').value = room.building || 'Main Wing';
  document.getElementById('room-features').value = room.features || '';
  document.getElementById('room-bed-type').value = room.bed_type || '';
  document.getElementById('room-ac-type').value = room.cooling_capability || room.ac_type || 'ac';
  applyRoomCoolingNote();
  document.getElementById('room-max-occupancy').value = room.max_occupancy || '';
  document.getElementById('room-view-type').value = room.view_type || '';
  document.getElementById('room-accessible').checked = Boolean(Number(room.accessible));
  document.getElementById('room-smoking').checked = Boolean(Number(room.smoking_allowed));
}

async function handleRoomSubmit(event) {
  event.preventDefault();
  const id = document.getElementById('room-id').value;
  const payload = {
    room_number: document.getElementById('room-number').value.trim(),
    room_type_id: document.getElementById('room-type-select').value,
    floor: document.getElementById('room-floor').value.trim(),
    building: document.getElementById('room-building').value.trim(),
    features: document.getElementById('room-features').value.trim(),
    bed_type: document.getElementById('room-bed-type').value || null,
    cooling_capability: document.getElementById('room-ac-type').value || 'ac',
    max_occupancy: Number(document.getElementById('room-max-occupancy').value || 0) || null,
    view_type: document.getElementById('room-view-type').value.trim() || null,
    accessible: document.getElementById('room-accessible').checked,
    smoking_allowed: document.getElementById('room-smoking').checked
  };
  if (!payload.room_type_id) return alert('Create a room type before adding rooms.');
  try {
    await api(id ? `/rooms/${id}` : '/rooms', {
      method: id ? 'PATCH' : 'POST',
      body: JSON.stringify(payload)
    });
    resetRoomForm();
    await loadRoomManager();
    if (typeof loadRoomsHousekeepingData === 'function') loadRoomsHousekeepingData();
    if (typeof loadDashboardData === 'function') loadDashboardData();
  } catch (err) {
    alert(err.message);
  }
}

async function deleteRoom(id) {
  if (!confirm('Delete this room? Rooms with bookings or history cannot be deleted.')) return;
  try {
    await api(`/rooms/${id}`, { method: 'DELETE' });
    await loadRoomManager();
    if (typeof loadRoomsHousekeepingData === 'function') loadRoomsHousekeepingData();
    if (typeof loadDashboardData === 'function') loadDashboardData();
  } catch (err) {
    alert(err.message);
  }
}

// =========================================================
// RESTAURANT MENU MANAGEMENT
// =========================================================
const menuManagerState = { categories: [], items: [] };

async function openMenuManager() {
  openModal('modal-menu-manager');
  await loadMenuManager();
}

async function loadMenuManager() {
  try {
    const data = await api('/restaurant/menu/manage');
    menuManagerState.categories = data.categories || [];
    menuManagerState.items = data.items || [];
    // The stock list fills the "takes stock from" select. A role without
    // inventory access simply gets an unlinked form, never an error.
    try {
      const stock = await api('/inventory/items');
      menuManagerState.stockItems = stock.items || [];
    } catch (stockErr) {
      menuManagerState.stockItems = [];
    }
    renderMenuManager();
  } catch (err) {
    alert(err.message);
  }
}

function menuStockOptions(selectedId) {
  const items = menuManagerState.stockItems || [];
  const options = items.map(item =>
    `<option value="${item.id}"${item.id === selectedId ? ' selected' : ''}>${adminEscape(item.code || '')} · ${adminEscape(item.name)} (${adminEscape(item.current_stock)} ${adminEscape(item.unit)} left)</option>`
  ).join('');
  return `<option value=""${selectedId ? '' : ' selected'}>No stock link (not tracked)</option>${options}`;
}

function renderMenuStockSelect(selectedId) {
  const select = document.getElementById('menu-item-stock');
  if (!select) return;
  select.innerHTML = menuStockOptions(selectedId);
  select.value = selectedId || '';
}

// Every station can take store stock: kitchen, bar and bakery. The link stays
// optional, so the block is always shown and "No stock link" is the default.
function toggleMenuStockBlock() {
  const block = document.getElementById('menu-stock-block');
  if (block) block.classList.remove('hidden');
}

function renderMenuManager() {
  const categoryList = document.getElementById('menu-categories-list');
  const itemList = document.getElementById('menu-items-list');
  const categorySelect = document.getElementById('menu-item-category');
  if (!categoryList || !itemList || !categorySelect) return;

  const selectedCategory = categorySelect.value;
  const activeCategories = menuManagerState.categories.filter(c => c.is_active);
  categorySelect.innerHTML = activeCategories.length
    ? activeCategories.map(c => `<option value="${c.id}">${adminEscape(c.name)}</option>`).join('')
    : '<option value="">Create a category first</option>';
  if (selectedCategory && activeCategories.some(c => c.id === selectedCategory)) categorySelect.value = selectedCategory;
  // Keep the chosen stock item while the list re-renders.
  const stockSelect = document.getElementById('menu-item-stock');
  renderMenuStockSelect(stockSelect ? stockSelect.value : '');

  categoryList.innerHTML = menuManagerState.categories.length ? menuManagerState.categories.map(c => `
    <div class="flex items-center justify-between gap-2 p-2 bg-slate-800/50 border border-slate-700 rounded-lg ${c.is_active ? '' : 'opacity-60'}">
      <div>
        <div class="font-bold text-white">${adminEscape(c.name)}</div>
        <div class="text-[10px] text-slate-400">${c.item_count} items${c.is_active ? '' : ' · archived'}</div>
      </div>
      <div class="flex gap-1">
        <button onclick="renameMenuCategory('${c.id}')" class="px-2 py-1 rounded bg-slate-700 hover:bg-slate-600 text-white text-[10px]">Rename</button>
        <button onclick="archiveMenuCategory('${c.id}')" class="px-2 py-1 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 text-[10px]">Archive</button>
      </div>
    </div>
  `).join('') : '<div class="text-slate-500">No categories yet.</div>';

  itemList.innerHTML = menuManagerState.items.length ? menuManagerState.items.map(i => `
    <div class="flex flex-wrap items-center justify-between gap-2 p-2.5 bg-slate-800/50 border border-slate-700 rounded-lg ${i.is_available ? '' : 'opacity-60'}">
      <div class="min-w-0">
        <div class="font-bold text-white">${adminEscape(i.name)}
          <span class="ml-1 text-[9px] px-1.5 py-0.5 rounded ${i.is_veg ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/20 text-rose-300'}">${i.is_veg ? 'VEG' : 'NON-VEG'}</span>
          ${i.is_available ? '' : '<span class="ml-1 text-[9px] px-1.5 py-0.5 rounded bg-slate-700 text-slate-300">UNAVAILABLE</span>'}
        </div>
        <div class="text-[10px] text-slate-400">${adminEscape(i.category_name)} · ${adminMoney(i.price)} · GST ${i.tax_rate}% · ${adminEscape(i.station)}</div>
        <div class="text-[10px] ${i.inventory_item_id ? 'text-emerald-300' : 'text-slate-500'}">${i.inventory_item_id
          ? `Stock ${adminEscape(i.inventory_code || '')} ${adminEscape(i.inventory_name || '')} · ${adminEscape(i.stock_per_unit)} ${adminEscape(i.inventory_unit || '')} per portion · ${adminEscape(i.inventory_stock)} left`
          : 'No stock link'}</div>
      </div>
      <div class="flex gap-1">
        <button onclick="toggleMenuItem('${i.id}', ${i.is_available ? 'false' : 'true'})" class="px-2 py-1 rounded bg-slate-700 hover:bg-slate-600 text-white text-[10px]">${i.is_available ? 'Mark unavailable' : 'Mark available'}</button>
        <button onclick="editMenuItem('${i.id}')" class="px-2 py-1 rounded bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-300 text-[10px]">Edit</button>
        <button onclick="archiveMenuItem('${i.id}')" class="px-2 py-1 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 text-[10px]">Archive</button>
      </div>
    </div>
  `).join('') : '<div class="text-slate-500">No menu items yet.</div>';
}

async function handleMenuCategorySubmit(event) {
  event.preventDefault();
  const name = document.getElementById('menu-category-name').value.trim();
  if (!name) return;
  try {
    await api('/restaurant/menu/categories', { method: 'POST', body: JSON.stringify({ name }) });
    document.getElementById('menu-category-name').value = '';
    await loadMenuManager();
    if (typeof loadRestaurantPosData === 'function') loadRestaurantPosData();
  } catch (err) {
    alert(err.message);
  }
}

async function renameMenuCategory(id) {
  const category = menuManagerState.categories.find(c => c.id === id);
  if (!category) return;
  const name = prompt('Category name:', category.name);
  if (!name || !name.trim()) return;
  try {
    await api(`/restaurant/menu/categories/${id}`, { method: 'PATCH', body: JSON.stringify({ name: name.trim() }) });
    await loadMenuManager();
    if (typeof loadRestaurantPosData === 'function') loadRestaurantPosData();
  } catch (err) {
    alert(err.message);
  }
}

async function archiveMenuCategory(id) {
  if (!confirm('Archive this category? Move its items to another category first.')) return;
  try {
    await api(`/restaurant/menu/categories/${id}`, { method: 'DELETE' });
    await loadMenuManager();
    if (typeof loadRestaurantPosData === 'function') loadRestaurantPosData();
  } catch (err) {
    alert(err.message);
  }
}

function resetMenuItemForm() {
  const form = document.getElementById('form-menu-item');
  if (!form) return;
  form.reset();
  document.getElementById('menu-item-id').value = '';
  document.getElementById('menu-item-tax').value = 5;
  document.getElementById('menu-item-veg').checked = true;
  document.getElementById('menu-item-available').checked = true;
  renderMenuStockSelect('');
  const stockQty = document.getElementById('menu-item-stock-qty');
  if (stockQty) stockQty.value = '';
  toggleMenuStockBlock();
}

function editMenuItem(id) {
  const item = menuManagerState.items.find(i => i.id === id);
  if (!item) return;
  document.getElementById('menu-item-id').value = item.id;
  document.getElementById('menu-item-name').value = item.name || '';
  document.getElementById('menu-item-category').value = item.category_id;
  document.getElementById('menu-item-price').value = item.price || 0;
  document.getElementById('menu-item-tax').value = item.tax_rate || 0;
  document.getElementById('menu-item-station').value = item.station || 'kitchen';
  document.getElementById('menu-item-veg').checked = Boolean(item.is_veg);
  document.getElementById('menu-item-available').checked = Boolean(item.is_available);
  document.getElementById('menu-item-description').value = item.description || '';
  renderMenuStockSelect(item.inventory_item_id || '');
  const stockQty = document.getElementById('menu-item-stock-qty');
  if (stockQty) stockQty.value = item.stock_per_unit || '';
  toggleMenuStockBlock();
}

async function handleMenuItemSubmit(event) {
  event.preventDefault();
  const id = document.getElementById('menu-item-id').value;
  const payload = {
    name: document.getElementById('menu-item-name').value.trim(),
    category_id: document.getElementById('menu-item-category').value,
    price: Number(document.getElementById('menu-item-price').value),
    tax_rate: Number(document.getElementById('menu-item-tax').value),
    station: document.getElementById('menu-item-station').value,
    is_veg: document.getElementById('menu-item-veg').checked,
    is_available: document.getElementById('menu-item-available').checked,
    description: document.getElementById('menu-item-description').value.trim()
  };
  // Send the stock link only when the form has the field, so an older screen
  // never clears a saved link.
  const stockSelect = document.getElementById('menu-item-stock');
  const stockBlock = document.getElementById('menu-stock-block');
  const stockShown = stockBlock && !stockBlock.classList.contains('hidden');
  if (stockSelect && stockShown) {
    const stockQty = document.getElementById('menu-item-stock-qty');
    payload.inventory_item_id = stockSelect.value || '';
    payload.stock_per_unit = stockSelect.value ? Number((stockQty && stockQty.value) || 1) : 0;
  }
  if (!payload.category_id) return alert('Create a menu category first.');
  try {
    await api(id ? `/restaurant/menu/items/${id}` : '/restaurant/menu/items', {
      method: id ? 'PATCH' : 'POST',
      body: JSON.stringify(payload)
    });
    resetMenuItemForm();
    await loadMenuManager();
    if (typeof loadRestaurantPosData === 'function') loadRestaurantPosData();
  } catch (err) {
    alert(err.message);
  }
}

async function toggleMenuItem(id, available) {
  try {
    await api(`/restaurant/menu/items/${id}`, { method: 'PATCH', body: JSON.stringify({ is_available: available }) });
    await loadMenuManager();
    if (typeof loadRestaurantPosData === 'function') loadRestaurantPosData();
  } catch (err) {
    alert(err.message);
  }
}

async function archiveMenuItem(id) {
  if (!confirm('Archive this item? It disappears from the POS but remains on past bills.')) return;
  try {
    await api(`/restaurant/menu/items/${id}`, { method: 'DELETE' });
    await loadMenuManager();
    if (typeof loadRestaurantPosData === 'function') loadRestaurantPosData();
  } catch (err) {
    alert(err.message);
  }
}

// =========================================================
// RESTAURANT TABLE MANAGEMENT
// =========================================================
let restaurantTableState = { tables: [], sections: [] };

async function openRestaurantTableManager() {
  openModal('modal-table-manager');
  resetRestaurantTableForm();
  await loadRestaurantTableManager();
}

async function loadRestaurantTableManager() {
  try {
    const data = await api('/restaurant/tables/manage');
    restaurantTableState = { tables: data.tables || [], sections: data.sections || [] };
    renderRestaurantTableManager();
  } catch (err) {
    alert(err.message);
  }
}

function renderRestaurantTableManager() {
  const list = document.getElementById('restaurant-tables-list');
  const datalist = document.getElementById('table-section-options');
  if (datalist) {
    datalist.innerHTML = restaurantTableState.sections.map(s => `<option value="${adminEscape(s)}"></option>`).join('');
  }

  const tables = restaurantTableState.tables;
  if (!tables.length) {
    list.innerHTML = '<div class="text-slate-500 p-3">No tables yet. Add the first table above.</div>';
    return;
  }

  list.innerHTML = tables.map(t => {
    const active = t.is_active === undefined || t.is_active === null ? true : Number(t.is_active) === 1;
    const orderBadge = t.current_order_id
      ? `<span class="ml-1 text-[9px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300">OPEN ${adminEscape(t.order_number || '')}</span>`
      : '';
    const archivedBadge = active ? '' : '<span class="ml-1 text-[9px] px-1.5 py-0.5 rounded bg-slate-700 text-slate-300">DELETED</span>';
    return `
    <div class="flex flex-wrap items-center justify-between gap-2 p-2.5 bg-slate-800/50 border border-slate-700 rounded-lg ${active ? '' : 'opacity-60'}">
      <div class="min-w-0">
        <div class="font-bold text-white">Table ${adminEscape(t.table_number)}${orderBadge}${archivedBadge}</div>
        <div class="text-[10px] text-slate-400">${adminEscape(t.section || 'Main Dining')} · ${t.capacity} seats · ${adminEscape(t.status || 'available')}${Number(t.order_count) ? ` · ${t.order_count} past order(s)` : ''}</div>
      </div>
      <div class="flex gap-1">
        ${t.current_order_id
          ? `<button onclick="cancelRestaurantOpenOrder('${t.id}')" class="px-2 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 text-[10px]">Clear order</button>`
          : ''}
        <button onclick="editRestaurantTable('${t.id}')" class="px-2 py-1 rounded bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-300 text-[10px]">Edit</button>
        ${active
          ? `<button onclick="deleteRestaurantTable('${t.id}')" class="px-2 py-1 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 text-[10px]">Delete</button>`
          : `<button onclick="restoreRestaurantTable('${t.id}')" class="px-2 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 text-[10px]">Restore</button>`}
      </div>
    </div>`;
  }).join('');
}

// An order left open on a table can be cleared here. No bill is made. A bar
// drink that was already served puts its stock back on the shelf.
async function cancelRestaurantOpenOrder(tableId) {
  const table = restaurantTableState.tables.find(t => t.id === tableId);
  if (!table || !table.current_order_id) return;
  const reason = prompt(
    `Clear open order ${table.order_number || ''} on table ${table.table_number}?\n` +
    'No bill will be made. Type a reason, or leave it empty.'
  );
  if (reason === null) return;
  try {
    const res = await api(`/restaurant/orders/${table.current_order_id}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason })
    });
    alert(res.message || 'The order is cancelled and the table is free.');
    await refreshRestaurantFloor();
  } catch (err) {
    alert(err.message);
  }
}

function resetRestaurantTableForm() {
  const form = document.getElementById('form-restaurant-table');
  if (!form) return;
  form.reset();
  document.getElementById('table-record-id').value = '';
  document.getElementById('table-capacity').value = '4';
  document.getElementById('table-section').value = 'Main Dining';
}

function editRestaurantTable(id) {
  const table = restaurantTableState.tables.find(t => t.id === id);
  if (!table) return;
  document.getElementById('table-record-id').value = table.id;
  document.getElementById('table-number').value = table.table_number || '';
  document.getElementById('table-capacity').value = table.capacity || 4;
  document.getElementById('table-section').value = table.section || 'Main Dining';
  const form = document.getElementById('form-restaurant-table');
  if (form && form.scrollIntoView) form.scrollIntoView({ block: 'nearest' });
}

async function refreshRestaurantFloor() {
  await loadRestaurantTableManager();
  if (typeof loadRestaurantPosData === 'function') loadRestaurantPosData();
  if (typeof loadRestaurantBookings === 'function') loadRestaurantBookings();
}

async function handleRestaurantTableSubmit(event) {
  event.preventDefault();
  const id = document.getElementById('table-record-id').value;
  const payload = {
    table_number: document.getElementById('table-number').value.trim(),
    capacity: Number(document.getElementById('table-capacity').value),
    section: document.getElementById('table-section').value.trim() || 'Main Dining'
  };
  if (!payload.table_number) return alert('Table number is required');
  try {
    const res = await api(id ? `/restaurant/tables/${id}` : '/restaurant/tables', {
      method: id ? 'PATCH' : 'POST',
      body: JSON.stringify(payload)
    });
    resetRestaurantTableForm();
    await refreshRestaurantFloor();
    if (!id) alert(res.message);
  } catch (err) {
    alert(err.message);
  }
}

async function deleteRestaurantTable(id) {
  const table = restaurantTableState.tables.find(t => t.id === id);
  if (!table) return;
  if (!confirm(`Remove table ${table.table_number} from the POS floor?`)) return;
  try {
    const res = await api(`/restaurant/tables/${id}`, { method: 'DELETE' });
    await refreshRestaurantFloor();
    alert(res.message);
  } catch (err) {
    alert(err.message);
  }
}

async function restoreRestaurantTable(id) {
  try {
    const res = await api(`/restaurant/tables/${id}`, { method: 'PATCH', body: JSON.stringify({ is_active: true }) });
    await refreshRestaurantFloor();
    alert(res.message);
  } catch (err) {
    alert(err.message);
  }
}

// =========================================================
// STAFF USER MANAGEMENT
// =========================================================
let staffUsersCache = [];

async function openUserManager() {
  openModal('modal-user-manager');
  await loadStaffUsers();
}

async function loadStaffUsers() {
  try {
    const data = await api('/auth/users');
    staffUsersCache = data.users || [];
    renderStaffUsers();
    renderStaffUserSummary();
  } catch (err) {
    console.error('Staff users:', err);
    const container = document.getElementById('staff-users-list');
    if (container) container.innerHTML = `<div class="text-rose-400">${adminEscape(err.message)}</div>`;
  }
}

function renderStaffUserSummary() {
  const container = document.getElementById('staff-user-summary');
  if (!container) return;
  const active = staffUsersCache.filter(u => u.is_active);
  if (!staffUsersCache.length) {
    container.innerHTML = '<div class="text-slate-500 text-xs">No staff users found.</div>';
    return;
  }
  container.innerHTML = staffUsersCache.slice(0, 6).map(u => `
    <div class="p-2.5 bg-slate-800/50 border border-slate-700 rounded-lg">
      <div class="text-xs font-bold text-white">${adminEscape(u.full_name)} ${u.is_active ? '' : '<span class="text-[9px] text-rose-300">INACTIVE</span>'}</div>
      <div class="text-[10px] text-slate-400">@${adminEscape(u.username)} · ${adminEscape(ROLE_LABELS[u.role] || u.role)}</div>
    </div>
  `).join('') + `<div class="p-2.5 text-[11px] text-slate-400">${active.length} active of ${staffUsersCache.length} staff logins</div>`;
}

function renderStaffUsers() {
  const container = document.getElementById('staff-users-list');
  if (!container) return;
  if (!staffUsersCache.length) {
    container.innerHTML = '<div class="text-slate-500">No staff users yet. Use the form above to add one.</div>';
    return;
  }
  container.innerHTML = staffUsersCache.map(u => {
    const isSelf = typeof currentUser !== 'undefined' && currentUser && currentUser.id === u.id;
    return `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-2 items-center p-2.5 bg-slate-800/50 border border-slate-700 rounded-lg">
        <div class="lg:col-span-4">
          <div class="font-bold text-white">${adminEscape(u.full_name)} ${isSelf ? '<span class="text-[9px] text-indigo-300">YOU</span>' : ''}</div>
          <div class="text-[10px] text-slate-400">@${adminEscape(u.username)} · ${adminEscape(u.email || 'no email')}</div>
        </div>
        <div class="lg:col-span-3">
          <select id="user-role-${u.id}" class="input-field text-xs py-1.5">${roleOptions(u.role)}</select>
        </div>
        <div class="lg:col-span-2">
          <label class="flex items-center gap-2 text-[11px] text-slate-300">
            <input type="checkbox" id="user-active-${u.id}" ${u.is_active ? 'checked' : ''} ${isSelf ? 'disabled' : ''} class="rounded bg-slate-800 border-slate-700"> Active
          </label>
        </div>
        <div class="lg:col-span-3 flex justify-end gap-1">
          <button onclick="saveStaffUser('${u.id}')" class="px-2 py-1 rounded bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-300 text-[10px]">Save</button>
          <button onclick="resetStaffPassword('${u.id}')" class="px-2 py-1 rounded bg-slate-700 hover:bg-slate-600 text-white text-[10px]">Reset password</button>
        </div>
      </div>
    `;
  }).join('');
}

async function handleCreateUser(event) {
  event.preventDefault();
  const payload = {
    username: document.getElementById('new-user-username').value.trim(),
    full_name: document.getElementById('new-user-fullname').value.trim(),
    email: document.getElementById('new-user-email').value.trim(),
    phone: document.getElementById('new-user-phone').value.trim(),
    role: document.getElementById('new-user-role').value,
    password: document.getElementById('new-user-password').value
  };
  try {
    const res = await api('/auth/users', { method: 'POST', body: JSON.stringify(payload) });
    document.getElementById('form-new-user').reset();
    document.getElementById('new-user-role').value = 'front_desk';
    await loadStaffUsers();
    alert(res.message || 'Staff user created');
  } catch (err) {
    alert(err.message);
  }
}

async function saveStaffUser(id) {
  const role = document.getElementById(`user-role-${id}`).value;
  const activeEl = document.getElementById(`user-active-${id}`);
  try {
    await api(`/auth/users/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ role, is_active: activeEl ? activeEl.checked : undefined })
    });
    await loadStaffUsers();
    alert('User access updated');
  } catch (err) {
    alert(err.message);
  }
}

async function resetStaffPassword(id) {
  const password = prompt('Enter a new password (minimum 8 characters). This signs the user out everywhere.');
  if (password === null) return;
  if (password.length < 8) return alert('Password must be at least 8 characters.');
  try {
    const res = await api(`/auth/users/${id}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ password })
    });
    alert(res.message || 'Password reset');
  } catch (err) {
    alert(err.message);
  }
}

// =========================================================
// PDF DOWNLOADS
// =========================================================
async function downloadAuthorizedFile(path, fallbackName) {
  const token = localStorage.getItem('nexuzy_token');
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {}
    });
    if (res.status === 401) {
      if (typeof handleLogout === 'function') handleLogout();
      throw new Error('Session expired. Please sign in again.');
    }
    if (!res.ok) {
      let message = 'Could not download the PDF';
      try {
        const data = await res.json();
        if (data.error) message = data.error;
      } catch (err) { /* response was not JSON */ }
      throw new Error(message);
    }
    const blob = await res.blob();
    const disposition = res.headers.get('Content-Disposition') || '';
    const match = disposition.match(/filename="([^"]+)"/i);
    const filename = match ? match[1] : fallbackName;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  } catch (err) {
    alert(err.message);
  }
}

// The .nxp export is authenticated. The server builds the package and returns a
// short-lived signed link, which downloads natively even where blob downloads
// are blocked; the authenticated stream stays as a fallback.
async function downloadNxpBackup() {
  const button = document.getElementById('nxp-export-btn');
  const original = button ? button.innerHTML : '';
  if (button) {
    button.disabled = true;
    button.textContent = 'Preparing backup...';
  }
  try {
    const res = await api('/backup/export-nxp/prepare', { method: 'POST', body: '{}' });
    const link = document.createElement('a');
    link.href = res.download_url;
    link.download = res.filename || 'nexuzy-backup.nxp';
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
    if (button) button.textContent = 'Backup downloaded';
    if (res.message) console.info(res.message);
  } catch (err) {
    await downloadAuthorizedFile('/backup/export-nxp', 'nexuzy-backup.nxp');
  } finally {
    setTimeout(() => {
      if (button) {
        button.disabled = false;
        button.innerHTML = original;
      }
    }, 4000);
  }
}

function downloadInvoicePdf() {
  if (!window.currentInvoicePdfPath) {
    return alert('This document is not a final tax invoice. Generate the final invoice first.');
  }
  downloadAuthorizedFile(window.currentInvoicePdfPath, 'tax-invoice.pdf');
}

// =========================================================
// RESTAURANT BILL VIEW + PDF
// =========================================================
let currentRestaurantBill = null;

async function showRestaurantBill(orderId) {
  try {
    const data = await api(`/restaurant/orders/${orderId}/bill`);
    currentRestaurantBill = data.bill;
    const bill = data.bill;
    const container = document.getElementById('restaurant-bill-content');
    container.innerHTML = `
      <div class="flex justify-between items-start pb-3 border-b border-slate-800">
        <div>
          <div class="text-base font-bold text-white">${adminEscape(bill.property.name)}</div>
          <div class="text-[10px] text-slate-400">${adminEscape([bill.property.address, bill.property.city, bill.property.state].filter(Boolean).join(', '))}</div>
          <div class="text-[10px] text-slate-400">GSTIN: ${adminEscape(bill.property.gstin || 'Unregistered')}</div>
        </div>
        <div class="text-right">
          <div class="text-[10px] uppercase tracking-wider text-indigo-300 font-bold">Restaurant Bill</div>
          <div class="font-mono text-white text-xs">${adminEscape(bill.bill_number)}</div>
          <div class="text-[10px] text-slate-400">${adminEscape(String(bill.settled_at || '').slice(0, 16))}</div>
        </div>
      </div>
      <div class="grid grid-cols-2 gap-2 py-3 text-[11px] text-slate-400">
        <div>Order: <span class="text-white font-mono">${adminEscape(bill.order_number)}</span></div>
        <div>Type: <span class="text-white">${adminEscape(String(bill.order_type || '').replace(/_/g, ' '))}</span></div>
        <div>Table: <span class="text-white">${adminEscape(bill.table_number || '—')}</span></div>
        <div>Room: <span class="text-white">${adminEscape(bill.room_number || '—')}</span></div>
      </div>
      <table class="w-full text-left text-xs border-t border-slate-800">
        <thead><tr class="text-[10px] uppercase text-slate-500"><th class="py-2">Item</th><th class="py-2 text-right">Qty</th><th class="py-2 text-right">Rate</th><th class="py-2 text-right">Tax</th><th class="py-2 text-right">Amount</th></tr></thead>
        <tbody class="divide-y divide-slate-800">
          ${(bill.items || []).map(item => `
            <tr>
              <td class="py-2 text-white">${adminEscape(item.item_name)}</td>
              <td class="py-2 text-right text-slate-300">${item.quantity}</td>
              <td class="py-2 text-right text-slate-300">${adminMoney(item.unit_price)}</td>
              <td class="py-2 text-right text-slate-300">${adminMoney(item.tax_amount)}</td>
              <td class="py-2 text-right text-white font-mono">${adminMoney(item.total_amount)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
      <div class="mt-3 ml-auto w-64 space-y-1 text-xs">
        <div class="flex justify-between text-slate-400"><span>Subtotal</span><span class="text-white">${adminMoney(bill.subtotal)}</span></div>
        <div class="flex justify-between text-slate-400"><span>GST</span><span class="text-white">${adminMoney(bill.tax_amount)}</span></div>
        <div class="flex justify-between border-t border-slate-800 pt-1 font-bold text-white"><span>Total</span><span>${adminMoney(bill.total_amount)}</span></div>
        <div class="flex justify-between text-slate-400"><span>Payment</span><span class="text-white uppercase">${adminEscape(bill.payment_method || '')}</span></div>
      </div>
      <div class="pt-3 mt-3 border-t border-slate-800 text-center text-[10px] text-slate-500">
        Generated by Nexuzy PMS
      </div>
      <div class="flex flex-wrap justify-end gap-2 pt-4">
        <button onclick="downloadRestaurantBillPdf()" class="btn-primary text-xs">⬇️ Download PDF Bill</button>
        <button onclick="whatsappRestaurantBill()" class="btn-secondary text-xs">💬 WhatsApp Bill</button>
        <button onclick="closeModal('modal-restaurant-bill')" class="btn-secondary text-xs">Close</button>
      </div>
    `;
    openModal('modal-restaurant-bill');
  } catch (err) {
    alert(err.message);
  }
}

function downloadRestaurantBillPdf() {
  if (!currentRestaurantBill) return alert('No restaurant bill loaded.');
  downloadAuthorizedFile(`/restaurant/orders/${currentRestaurantBill.id}/bill/pdf`, `${currentRestaurantBill.bill_number}.pdf`);
}

// =========================================================
// LAN DIAGNOSTICS
// =========================================================
async function runLanDiagnostics() {
  const container = document.getElementById('lan-diagnostics');
  if (!container) return;
  container.innerHTML = '<div class="text-slate-500">Running connection checks...</div>';
  try {
    const data = await api('/network/diagnostics');
    container.innerHTML = (data.checks || []).map(check => {
      const icon = check.ok === null || check.ok === undefined ? 'ℹ️' : (check.ok ? '✅' : '❌');
      const color = check.ok === null ? 'text-slate-400' : (check.ok ? 'text-emerald-300' : 'text-rose-300');
      return `<div class="${color}">${icon} <strong>${adminEscape(check.label)}</strong> — ${adminEscape(check.detail)}</div>`;
    }).join('') + renderLanNetworkTable(data) + (data.firewall && data.firewall.supported && !(data.firewall.present && data.firewall.enabled)
      ? '<div class="mt-2 p-2 bg-amber-500/10 border border-amber-500/30 rounded text-amber-200">Windows Firewall is likely blocking other devices. On the hotel computer, double-click <strong>enable-lan-firewall.bat</strong> and approve the Administrator prompt, then try the LAN URL again.</div>'
      : '') + ((data.network_profiles || []).some(p => /public/i.test(p.category))
      ? `<div class="mt-2 p-2 bg-sky-500/10 border border-sky-500/30 rounded text-sky-200">Windows labels ${adminEscape((data.network_profiles || []).filter(p => /public/i.test(p.category)).map(p => p.name).join(', '))} as a Public network. The firewall helper opens only the Node process, and the PMS still rejects public IP clients. If phones still fail, use the URL for the interface they share.</div>`
      : '');
  } catch (err) {
    container.innerHTML = `<div class="text-rose-300">${adminEscape(err.message)}</div>`;
  }
}

// One row per detected network. Each row keeps the proven facts apart from the
// one fact that only a guest phone can prove: reachability from that network.
function renderLanNetworkTable(data) {
  const rows = data.networks || [];
  if (!rows.length) return '';
  const yes = value => value === null ? '—' : (value ? 'Yes' : 'No');
  return `<div class="mt-3 overflow-x-auto rounded-lg border border-slate-700">
    <table class="w-full text-[10px]">
      <thead class="bg-slate-800 text-slate-300"><tr>
        <th class="p-1.5 text-left">Network</th>
        <th class="p-1.5 text-left">Subnet</th>
        <th class="p-1.5 text-left">Gateway</th>
        <th class="p-1.5 text-left">Guest URL</th>
        <th class="p-1.5 text-left">Listener</th>
        <th class="p-1.5 text-left">Firewall</th>
        <th class="p-1.5 text-left">QR</th>
        <th class="p-1.5 text-left">Guest phone</th>
      </tr></thead>
      <tbody>${rows.map(row => `<tr class="border-t border-slate-800 align-top">
        <td class="p-1.5"><strong class="text-white">${adminEscape(row.interface)}</strong><br><span class="font-mono text-slate-400">${adminEscape(row.address)}</span><br><span class="text-slate-500">${adminEscape(row.status)}</span></td>
        <td class="p-1.5 font-mono text-slate-300">${adminEscape(row.subnet)}</td>
        <td class="p-1.5 ${row.has_gateway ? 'text-emerald-300' : 'text-amber-300'}">${row.has_gateway ? 'Present' : 'Not detected'}</td>
        <td class="p-1.5 font-mono text-amber-300 break-all">${adminEscape(row.guest_url)}</td>
        <td class="p-1.5 ${row.guest_listener ? 'text-emerald-300' : 'text-rose-300'}">${yes(row.guest_listener)}</td>
        <td class="p-1.5 ${row.firewall_configured === false ? 'text-amber-300' : 'text-slate-300'}">${yes(row.firewall_configured)}</td>
        <td class="p-1.5 ${row.qr_available ? 'text-emerald-300' : 'text-amber-300'}">${yes(row.qr_available)}<br><span class="text-slate-500">${adminEscape(row.explanation)}</span></td>
        <td class="p-1.5 text-slate-400">Not verified<br><span class="text-slate-500">Open the guest URL from a phone on this network. ${adminEscape(row.routing)}</span></td>
      </tr>`).join('')}</tbody>
    </table>
    <div class="p-1.5 text-[10px] text-slate-500 border-t border-slate-800">${adminEscape(data.guest_verification_note || '')}</div>
  </div>`;
}
