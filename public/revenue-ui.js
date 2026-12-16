// Revenue Management screen: demand-based pricing settings, demand dashboard,
// low-demand offers and a price preview.
//
// The server owns every price. This file only displays numbers and sends the
// hotel's policy choices back to the server.

let revenueState = {
  settings: null,
  analytics: null,
  recommendations: [],
  previewTypes: [],
  from: '',
  to: '',
  roomTypeId: '',
  view: 'dashboard'
};

function revMoney(value) {
  const symbol = (currentProperty && currentProperty.currency_symbol) || '₹';
  return `${symbol}${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function revEsc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function revNum(id) {
  const el = document.getElementById(id);
  const value = el ? Number(el.value) : 0;
  return Number.isFinite(value) ? value : 0;
}

function revToday(offset = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
}

function revDates() {
  if (!revenueState.from) revenueState.from = revToday(0);
  if (!revenueState.to) revenueState.to = revToday(29);
  return `from=${revenueState.from}&to=${revenueState.to}${revenueState.roomTypeId ? `&room_type_id=${encodeURIComponent(revenueState.roomTypeId)}` : ''}`;
}

async function loadRevenuePage() {
  const host = document.getElementById('revenue-body');
  if (!host) return;
  if (revenueState.view === 'settings') {
    if (!canManageRevenue()) { revenueState.view = 'dashboard'; return loadRevenueDashboard(); }
    return renderRevenueSettings();
  }
  if (revenueState.view === 'offers') return loadRevenueOffers();
  if (revenueState.view === 'calendar') return loadRevenueCalendar();
  return loadRevenueDashboard();
}

// Only Admin and General Manager can change the pricing policy. Anyone with
// report access can read the demand figures.
function canManageRevenue() {
  return !currentUser || ['admin', 'general_manager'].includes(currentUser.role);
}

function renderRevenueNav() {
  const nav = document.getElementById('revenue-subnav');
  if (!nav) return;
  const views = [['dashboard', 'Demand & Pricing'], ['calendar', 'Calendar']];
  if (canManageRevenue()) views.push(['settings', 'Dynamic Pricing Settings']);
  views.push(['offers', 'Low-Demand Offers']);
  nav.innerHTML = views.map(([key, label]) => `
    <button type="button" onclick="setRevenueView('${key}')"
      class="px-3 py-1.5 rounded-lg text-xs font-semibold ${revenueState.view === key
        ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/40'
        : 'bg-slate-800/60 text-slate-300 border border-slate-700 hover:bg-slate-700/60'}">${label}</button>
  `).join('');
}

function setRevenueView(view) {
  if (view === 'settings' && !canManageRevenue()) {
    alert('Only an Admin or General Manager can change the pricing policy.');
    return;
  }
  revenueState.view = view;
  renderRevenueNav();
  loadRevenuePage();
}

function revKpi(label, value, hint = '') {
  return `<div class="bg-slate-800/60 border border-slate-700 rounded-xl p-4">
    <div class="text-[11px] uppercase tracking-wide text-slate-400">${label}</div>
    <div class="text-xl font-bold mt-1 text-white">${value}</div>
    ${hint ? `<div class="text-[10px] text-slate-500 mt-1">${hint}</div>` : ''}
  </div>`;
}

function revBarChart(rows, valueOf, labelOf, tone = 'bg-indigo-500') {
  if (!rows.length) return '<div class="text-slate-500 text-xs">No data for these dates.</div>';
  const max = Math.max(...rows.map(valueOf), 1);
  return `<div class="space-y-1">${rows.map(row => {
    const value = valueOf(row);
    const width = Math.max(2, Math.round((value / max) * 100));
    return `<div class="flex items-center gap-2 text-[11px]">
      <div class="w-24 shrink-0 text-slate-400">${revEsc(labelOf(row))}</div>
      <div class="flex-1 bg-slate-800 rounded h-3 overflow-hidden">
        <div class="${tone} h-3" style="width:${width}%"></div>
      </div>
      <div class="w-16 text-right text-slate-300">${value}</div>
    </div>`;
  }).join('')}</div>`;
}

// Month calendar: each date shows occupancy, average selling rate and the
// demand colour, so the manager can see the whole month at a glance.
function revMonthDays(month) {
  const [year, mon] = String(month || '').split('-').map(Number);
  const first = new Date(Date.UTC(year, mon - 1, 1));
  const last = new Date(Date.UTC(year, mon, 0));
  const pad = first.getUTCDay();
  const cells = [];
  for (let i = 0; i < pad; i += 1) cells.push(null);
  for (let d = 1; d <= last.getUTCDate(); d += 1) {
    cells.push(`${year}-${String(mon).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  }
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

function revMoveMonth(delta) {
  const [year, mon] = String(revenueState.month || revToday(0).slice(0, 7)).split('-').map(Number);
  const d = new Date(Date.UTC(year, mon - 1 + delta, 1));
  revenueState.month = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  loadRevenueCalendar();
}

async function loadRevenueCalendar() {
  const host = document.getElementById('revenue-body');
  if (!host) return;
  renderRevenueNav();
  const month = revenueState.month || revToday(0).slice(0, 7);
  revenueState.month = month;
  const [year, mon] = month.split('-').map(Number);
  const from = `${month}-01`;
  const lastDay = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  const to = `${month}-${String(lastDay).padStart(2, '0')}`;
  host.innerHTML = '<div class="text-slate-500 text-sm">Loading calendar...</div>';
  try {
    const data = await api(`/revenue/analytics?from=${from}&to=${to}`);
    revenueState.analytics = data;
    const byDate = new Map((data.daily || []).map(row => [row.date, row]));
    const cells = revMonthDays(month);
    const monthLabel = new Date(Date.UTC(year, mon - 1, 1))
      .toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const cellHtml = cells.map(date => {
      if (!date) return '<div class="h-24 rounded-lg bg-slate-900/40 border border-slate-800/60"></div>';
      const row = byDate.get(date) || { occupancy_percent: 0, average_selling_rate: 0, total_sellable_rooms: 0, demand_level: 'normal' };
      const tone = row.total_sellable_rooms === 0
        ? 'border-slate-800 bg-slate-900 text-slate-600'
        : row.demand_level === 'high'
          ? 'border-rose-600/60 bg-rose-500/10 text-rose-200'
          : row.demand_level === 'low'
            ? 'border-amber-600/60 bg-amber-500/10 text-amber-200'
            : 'border-emerald-700/50 bg-emerald-500/10 text-emerald-200';
      const isToday = date === revToday(0) ? ' ring-2 ring-indigo-500/60' : '';
      return `<div class="h-24 rounded-lg border ${tone}${isToday} p-2 flex flex-col justify-between">
        <div class="flex items-center justify-between text-[11px] font-bold">
          <span>${Number(date.slice(8, 10))}</span>
          <span class="uppercase text-[9px] opacity-80">${row.total_sellable_rooms === 0 ? '—' : revEsc(row.demand_level)}</span>
        </div>
        <div class="text-[10px] space-y-0.5">
          <div>${row.occupancy_percent}% full</div>
          <div>${row.total_sellable_rooms ? `${Math.max(0, row.total_sellable_rooms - row.booked_rooms)} free` : ''}</div>
          <div class="font-semibold">${Number(row.average_selling_rate) ? revMoney(row.average_selling_rate) : ''}</div>
        </div>
      </div>`;
    }).join('');
    host.innerHTML = `
      <div class="bg-slate-900 border border-slate-800 rounded-2xl p-4">
        <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div class="font-bold text-white text-sm">Demand calendar · ${revEsc(monthLabel)}</div>
          <div class="flex items-center gap-2">
            <button type="button" onclick="revMoveMonth(-1)" class="btn-secondary text-xs">← Previous</button>
            <button type="button" onclick="revMoveMonth(1)" class="btn-secondary text-xs">Next →</button>
          </div>
        </div>
        <div class="grid grid-cols-7 gap-1 mb-1 text-[10px] font-bold uppercase text-slate-500">
          ${dayNames.map(day => `<div class="text-center py-1">${day}</div>`).join('')}
        </div>
        <div class="grid grid-cols-7 gap-1">${cellHtml}</div>
        <div class="flex flex-wrap gap-3 mt-3 text-[10px] text-slate-400">
          <span class="flex items-center gap-1"><span class="w-3 h-3 rounded border border-rose-600/60 bg-rose-500/20"></span> High demand</span>
          <span class="flex items-center gap-1"><span class="w-3 h-3 rounded border border-emerald-700/50 bg-emerald-500/20"></span> Normal</span>
          <span class="flex items-center gap-1"><span class="w-3 h-3 rounded border border-amber-600/60 bg-amber-500/20"></span> Low demand offer</span>
          <span>Each cell shows occupancy, free rooms and the average selling rate.</span>
        </div>
      </div>`;
  } catch (err) {
    host.innerHTML = `<div class="p-4 rounded-xl border border-rose-700/60 bg-rose-900/20 text-rose-200 text-sm">${revEsc(err.message)}</div>`;
  }
}

async function loadRevenueDashboard() {
  const host = document.getElementById('revenue-body');
  if (!host) return;
  renderRevenueNav();
  host.innerHTML = '<div class="text-slate-500 text-sm">Loading demand figures...</div>';
  const fromInput = document.getElementById('revenue-from');
  const toInput = document.getElementById('revenue-to');
  if (fromInput && !fromInput.value) fromInput.value = revenueState.from || revToday(0);
  if (toInput && !toInput.value) toInput.value = revenueState.to || revToday(29);
  try {
    const [data, offers] = await Promise.all([
      api(`/revenue/analytics?${revDates()}`),
      api('/revenue/recommendations?status=pending')
    ]);
    revenueState.analytics = data;
    revenueState.settings = data.settings;
    revenueState.recommendations = data.recommendations || [];
    const pending = offers.recommendations || [];
    const kpi = data.kpi;
    const categories = data.categories || [];
    const trend = data.trend || [];
    // The category filter always lists every category, also when one category
    // is selected, so the desk can switch back to All categories.
    const filterTypes = (revenueState.previewTypes && revenueState.previewTypes.length)
      ? revenueState.previewTypes
      : [...new Map(categories.map(c => [c.room_type_id, { id: c.room_type_id, name: c.room_type_name }])).values()];
    const typeSelect = document.getElementById('revenue-room-type');
    if (typeSelect) typeSelect.innerHTML = revenueCategoryOptions(filterTypes, revenueState.roomTypeId);

    host.innerHTML = `
      <div class="space-y-5">
        <div class="bg-slate-900 border ${Number(data.settings.is_enabled) ? 'border-emerald-700/60' : 'border-amber-700/60'} rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div class="font-bold text-white text-sm">${Number(data.settings.is_enabled) ? 'Dynamic pricing is ON' : 'Dynamic pricing is OFF'}</div>
            <div class="text-[11px] text-slate-400">${Number(data.settings.is_enabled)
              ? 'New quotations follow the demand level. Confirmed bookings and bills do not change.'
              : 'All rooms keep their normal rate. Turn it on in Dynamic Pricing Settings.'}</div>
          </div>
          <div class="flex flex-wrap items-center gap-3">
            <div class="text-[11px] text-slate-400 text-right">
              High demand: ${data.settings.high_demand_threshold}% · Normal: ${data.settings.normal_demand_threshold}% · Low: ${data.settings.low_demand_threshold}%<br>
              ${data.settings.high_adjustment_type === 'fixed' ? revMoney(data.settings.high_adjustment_value) : `${data.settings.high_adjustment_value}%`} increase · max ${data.settings.max_increase_percent}%
            </div>
            ${canManageRevenue() ? '<button type="button" onclick="runRevenueEvaluation()" class="btn-secondary text-xs">Recalculate demand</button>' : ''}
          </div>
        </div>

        <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
          ${revKpi('Total sellable rooms', kpi.total_sellable_rooms)}
          ${revKpi('Occupied / reserved today', kpi.occupied_or_reserved_rooms, `${kpi.occupancy_percent}% occupancy`)}
          ${revKpi('Average selling rate', revMoney(kpi.average_selling_rate))}
          ${revKpi('Potential revenue gain', revMoney(kpi.potential_revenue_improvement), 'Versus base rate, these dates')}
        </div>
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
          ${revKpi('High-demand categories', kpi.high_demand_categories)}
          ${revKpi('Normal categories', kpi.normal_demand_categories)}
          ${revKpi('Low-demand categories', kpi.low_demand_categories)}
          ${revKpi('Pending offers', kpi.pending_recommendations, 'Review in Low-Demand Offers')}
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div class="bg-slate-900 border border-slate-800 rounded-2xl p-4">
            <div class="font-bold text-white text-sm mb-3">Daily occupancy trend</div>
            ${revBarChart(trend, r => r.occupancy_percent, r => r.date.slice(5))}
          </div>
          <div class="bg-slate-900 border border-slate-800 rounded-2xl p-4">
            <div class="font-bold text-white text-sm mb-3">Room demand by category</div>
            ${revBarChart(categories, c => c.occupancy_percent, c => `${c.room_type_name} ${c.ac_label}`, 'bg-emerald-500')}
          </div>
          <div class="bg-slate-900 border border-slate-800 rounded-2xl p-4">
            <div class="font-bold text-white text-sm mb-3">AC vs Non-AC demand</div>
            ${revBarChart(data.ac_split || [], a => a.booked, a => a.label, 'bg-amber-500')}
          </div>
          <div class="bg-slate-900 border border-slate-800 rounded-2xl p-4">
            <div class="font-bold text-white text-sm mb-3">Base rate vs selling rate</div>
            ${revBarChart(categories, c => c.average_selling_rate, c => `${c.room_type_name} ${c.ac_label}`, 'bg-sky-500')}
          </div>
        </div>

        <div class="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div class="font-bold text-white text-sm">Category demand</div>
            <button type="button" onclick="setRevenueView('offers')" class="btn-secondary text-xs">Review offers (${pending.length})</button>
          </div>
          <div class="overflow-x-auto border border-slate-700 rounded-xl">
            <table class="w-full text-xs">
              <thead class="bg-slate-800/70 text-slate-300"><tr>
                <th class="px-3 py-2 text-left">Category</th><th class="px-3 py-2 text-left">Type</th>
                <th class="px-3 py-2 text-right">Sellable</th><th class="px-3 py-2 text-right">Booked</th>
                <th class="px-3 py-2 text-right">Occupancy</th><th class="px-3 py-2 text-left">Demand</th>
                <th class="px-3 py-2 text-right">Base rate</th><th class="px-3 py-2 text-right">Selling rate</th>
              </tr></thead>
              <tbody class="divide-y divide-slate-800">${categories.length ? categories.map(c => {
                const tone = c.demand_level === 'high' ? 'text-rose-300' : (c.demand_level === 'low' ? 'text-amber-300' : 'text-emerald-300');
                return `<tr>
                  <td class="px-3 py-2 text-white">${revEsc(c.room_type_name)}</td>
                  <td class="px-3 py-2 text-slate-300">${revEsc(c.ac_label)}</td>
                  <td class="px-3 py-2 text-right text-slate-300">${c.total_sellable_rooms}</td>
                  <td class="px-3 py-2 text-right text-slate-300">${c.booked_rooms}</td>
                  <td class="px-3 py-2 text-right text-slate-300">${c.occupancy_percent}%</td>
                  <td class="px-3 py-2 ${tone}">${revEsc(String(c.demand_level).toUpperCase())}</td>
                  <td class="px-3 py-2 text-right text-slate-300">${revMoney(c.base_rate)}</td>
                  <td class="px-3 py-2 text-right text-white">${revMoney(c.average_selling_rate)}</td>
                </tr>`;
              }).join('') : '<tr><td colspan="8" class="px-3 py-6 text-center text-slate-500">No rooms or bookings for these dates.</td></tr>'}</tbody>
            </table>
          </div>
        </div>
      </div>`;
  } catch (err) {
    host.innerHTML = `<div class="p-4 rounded-xl border border-rose-700/60 bg-rose-900/20 text-rose-200 text-sm">${revEsc(err.message)}</div>`;
  }
}

function revenueSettingsForm(settings) {
  const flag = (key, label, hint) => `<label class="flex items-start gap-2 text-xs text-slate-300 py-1">
    <input type="checkbox" id="rev-${key}" ${Number(settings[key]) ? 'checked' : ''} class="mt-0.5 rounded bg-slate-800 border-slate-700">
    <span><span class="font-semibold text-white">${label}</span>${hint ? `<br><span class="text-[10px] text-slate-500">${hint}</span>` : ''}</span>
  </label>`;
  const num = (key, label, step = '1', min = '0', max = '100') => `<div>
    <label class="input-label">${label}</label>
    <input type="number" id="rev-${key}" value="${settings[key]}" step="${step}" min="${min}" max="${max}" class="input-field">
  </div>`;
  const select = (key, label, options) => `<div>
    <label class="input-label">${label}</label>
    <select id="rev-${key}" class="input-field">${options.map(([value, text]) =>
      `<option value="${value}" ${settings[key] === value ? 'selected' : ''}>${text}</option>`).join('')}</select>
  </div>`;
  return `
    <div class="space-y-4">
      ${flag('is_enabled', 'Enable dynamic pricing', 'Off by default. New quotations only. Confirmed bookings and bills never change.')}
      <div class="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
        <div class="font-bold text-white text-sm">High demand pricing</div>
        ${flag('high_demand_enabled', 'Increase prices when demand is high')}
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
          ${num('high_demand_threshold', 'High-demand total hotel occupancy %')}
          ${select('high_adjustment_type', 'Increase type', [['percent', 'Percentage (%)'], ['fixed', 'Fixed amount (₹)']])}
          ${num('high_adjustment_value', 'Increase value', '0.01', '0', '1000000')}
          ${num('max_increase_percent', 'Maximum increase %')}
          ${num('normal_demand_threshold', 'Normal-demand threshold % (restore)')}
          ${num('max_daily_change_percent', 'Maximum daily change %')}
        </div>
        <p class="text-[10px] text-slate-500">When today's total hotel booking occupancy crosses this limit, the increase applies to every room category, not one category. Low-demand offers still work per category. The increase is always calculated from the original base rate after seasonal and weekend rules and never compounds.</p>
      </div>

      <div class="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
        <div class="font-bold text-white text-sm">Low demand offers</div>
        ${flag('low_demand_enabled', 'Generate low-demand recommendations', 'The hotel still approves each offer.')}
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
          ${num('low_demand_threshold', 'Low-demand occupancy %')}
          ${select('low_adjustment_type', 'Discount type', [['percent', 'Percentage (%)'], ['fixed', 'Fixed amount (₹)']])}
          ${num('low_adjustment_value', 'Discount value', '0.01', '0', '1000000')}
          ${num('max_discount_percent', 'Maximum discount %')}
        </div>
        ${flag('automatic_low_discount', 'Apply approved low-demand rates automatically', 'Off by default. When off, approved offers are guidance for the front desk only.')}
      </div>

      <div class="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
        <div class="font-bold text-white text-sm">Price protection</div>
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
          ${num('min_room_price', 'Minimum selling price (₹)', '0.01', '0', '10000000')}
          ${num('max_room_price', 'Maximum selling price (₹)', '0.01', '0', '10000000')}
          ${num('minimum_available_rooms', 'Minimum available rooms to raise price', '1', '0', '10000')}
          ${num('evaluation_interval_minutes', 'Evaluation interval (minutes)', '1', '1', '1440')}
        </div>
      </div>

      <div class="flex flex-wrap justify-end gap-2">
        <button type="button" onclick="saveRevenueSettings()" class="btn-primary text-xs">Save settings</button>
      </div>
      <div id="revenue-save-note" class="text-xs text-slate-400"></div>
    </div>`;
}

async function renderRevenueSettings() {
  const host = document.getElementById('revenue-body');
  if (!host) return;
  renderRevenueNav();
  host.innerHTML = '<div class="text-slate-500 text-sm">Loading settings...</div>';
  try {
    const data = await api('/revenue/settings');
    revenueState.settings = data.settings;
    host.innerHTML = revenueSettingsForm(data.settings);
  } catch (err) {
    host.innerHTML = `<div class="p-4 rounded-xl border border-rose-700/60 bg-rose-900/20 text-rose-200 text-sm">${revEsc(err.message)}</div>`;
  }
}

async function saveRevenueSettings() {
  const note = document.getElementById('revenue-save-note');
  const payload = {
    is_enabled: document.getElementById('rev-is_enabled').checked,
    high_demand_enabled: document.getElementById('rev-high_demand_enabled').checked,
    low_demand_enabled: document.getElementById('rev-low_demand_enabled').checked,
    automatic_low_discount: document.getElementById('rev-automatic_low_discount').checked,
    high_adjustment_type: document.getElementById('rev-high_adjustment_type').value,
    low_adjustment_type: document.getElementById('rev-low_adjustment_type').value
  };
  for (const key of ['high_demand_threshold', 'high_adjustment_value', 'max_increase_percent',
    'normal_demand_threshold', 'max_daily_change_percent', 'low_demand_threshold',
    'low_adjustment_value', 'max_discount_percent', 'min_room_price', 'max_room_price',
    'minimum_available_rooms', 'evaluation_interval_minutes']) {
    payload[key] = revNum(`rev-${key}`);
  }
  try {
    if (note) note.textContent = 'Saving...';
    const res = await api('/revenue/settings', { method: 'PUT', body: JSON.stringify(payload) });
    if (note) note.textContent = res.message || 'Saved.';
    revenueState.settings = res.settings;
    // Turning pricing on must show the new demand rates at once, not after the
    // next scheduled run.
    if (Number(res.settings.is_enabled)) {
      const evalRes = await api('/revenue/evaluate', { method: 'POST', body: JSON.stringify({ days: 30 }) }).catch(() => null);
      if (note && evalRes && evalRes.message) note.textContent = `${res.message || 'Saved.'} ${evalRes.message}`;
    }
  } catch (err) {
    if (note) note.textContent = err.message;
  }
}

// Runs the demand calculation now for the next 30 days and refreshes the screen.
async function runRevenueEvaluation() {
  try {
    const res = await api('/revenue/evaluate', { method: 'POST', body: JSON.stringify({ days: 30 }) });
    alert(res.message || 'Demand recalculated.');
    loadRevenuePage();
  } catch (err) {
    alert(err.message);
  }
}

async function loadRevenueOffers() {
  const host = document.getElementById('revenue-body');
  if (!host) return;
  renderRevenueNav();
  host.innerHTML = '<div class="text-slate-500 text-sm">Loading offers...</div>';
  try {
    const data = await api('/revenue/recommendations');
    const rows = data.recommendations || [];
    host.innerHTML = `
      <div class="bg-slate-900 border border-slate-800 rounded-2xl p-4">
        <div class="font-bold text-white text-sm mb-1">Low-demand offers</div>
        <p class="text-[11px] text-slate-400 mb-3">Approve, reject or edit each suggested rate. Nothing is applied to a new quotation unless automatic low-demand pricing is on.</p>
        <div class="overflow-x-auto border border-slate-700 rounded-xl">
          <table class="w-full text-xs">
            <thead class="bg-slate-800/70 text-slate-300"><tr>
              <th class="px-3 py-2 text-left">Date</th><th class="px-3 py-2 text-left">Category</th>
              <th class="px-3 py-2 text-left">Type</th><th class="px-3 py-2 text-right">Original</th>
              <th class="px-3 py-2 text-right">Suggested</th><th class="px-3 py-2 text-right">Discount</th>
              <th class="px-3 py-2 text-left">Reason</th><th class="px-3 py-2 text-left">Status</th>
              <th class="px-3 py-2 text-left">Action</th>
            </tr></thead>
            <tbody class="divide-y divide-slate-800">${rows.length ? rows.map(r => `
              <tr>
                <td class="px-3 py-2 text-white">${revEsc(r.start_date)}</td>
                <td class="px-3 py-2 text-slate-300">${revEsc(r.room_type_name)}</td>
                <td class="px-3 py-2 text-slate-300">${r.ac_type === 'non_ac' ? 'Non-AC' : 'AC'}</td>
                <td class="px-3 py-2 text-right text-slate-300">${revMoney(r.original_rate)}</td>
                <td class="px-3 py-2 text-right text-white">${revMoney(r.suggested_rate)}</td>
                <td class="px-3 py-2 text-right text-slate-300">${Number(r.discount_percent).toFixed(1)}%</td>
                <td class="px-3 py-2 text-slate-400">${revEsc(r.reason || '')}</td>
                <td class="px-3 py-2 ${r.status === 'approved' ? 'text-emerald-300' : (r.status === 'rejected' ? 'text-rose-300' : 'text-amber-300')}">${revEsc(r.status)}</td>
                <td class="px-3 py-2">${r.status === 'pending' ? `
                  <div class="flex flex-wrap gap-1">
                    <button type="button" onclick="approveRevenueOffer('${r.id}', ${Number(r.suggested_rate)})" class="px-2 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 text-[10px]">Approve</button>
                    <button type="button" onclick="editRevenueOffer('${r.id}', ${Number(r.original_rate)}, ${Number(r.suggested_rate)})" class="px-2 py-1 rounded bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-200 text-[10px]">Edit rate</button>
                    <button type="button" onclick="rejectRevenueOffer('${r.id}')" class="px-2 py-1 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 text-[10px]">Reject</button>
                  </div>` : '<span class="text-slate-500">-</span>'}</td>
              </tr>`).join('') : '<tr><td colspan="9" class="px-3 py-6 text-center text-slate-500">No offers yet. They appear when a date falls below the low-demand threshold.</td></tr>'}</tbody>
          </table>
        </div>
        <div id="revenue-offer-note" class="text-xs text-slate-400 mt-3"></div>
      </div>`;
  } catch (err) {
    host.innerHTML = `<div class="p-4 rounded-xl border border-rose-700/60 bg-rose-900/20 text-rose-200 text-sm">${revEsc(err.message)}</div>`;
  }
}

async function approveRevenueOffer(id, suggestedRate) {
  try {
    const res = await api(`/revenue/recommendations/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify({ suggested_rate: suggestedRate })
    });
    const note = document.getElementById('revenue-offer-note');
    if (note) note.textContent = res.message;
    loadRevenueOffers();
  } catch (err) {
    alert(err.message);
  }
}

async function editRevenueOffer(id, originalRate, suggestedRate) {
  const answer = prompt(`New suggested rate for this date (original ${revMoney(originalRate)}):`, suggestedRate);
  if (answer === null) return;
  const rate = Number(answer);
  if (!Number.isFinite(rate) || rate <= 0 || rate > originalRate) {
    alert(`Enter a rate above 0 and not more than ${revMoney(originalRate)}.`);
    return;
  }
  approveRevenueOffer(id, rate);
}

async function rejectRevenueOffer(id) {
  const reason = prompt('Reason for rejecting this offer (optional):') || '';
  try {
    const res = await api(`/revenue/recommendations/${id}/reject`, {
      method: 'POST', body: JSON.stringify({ reason })
    });
    const note = document.getElementById('revenue-offer-note');
    if (note) note.textContent = res.message;
    loadRevenueOffers();
  } catch (err) {
    alert(err.message);
  }
}

async function applyRevenueFilters() {
  const fromInput = document.getElementById('revenue-from');
  const toInput = document.getElementById('revenue-to');
  const typeInput = document.getElementById('revenue-room-type');
  revenueState.from = fromInput ? fromInput.value : revenueState.from;
  revenueState.to = toInput ? toInput.value : revenueState.to;
  revenueState.roomTypeId = typeInput ? typeInput.value : '';
  if (revenueState.view !== 'dashboard') revenueState.view = 'dashboard';
  loadRevenuePage();
}

async function previewDemandPrice() {
  const note = document.getElementById('revenue-preview-note');
  const roomTypeId = document.getElementById('rev-preview-type') ? document.getElementById('rev-preview-type').value : '';
  const checkIn = document.getElementById('rev-preview-in') ? document.getElementById('rev-preview-in').value : '';
  const checkOut = document.getElementById('rev-preview-out') ? document.getElementById('rev-preview-out').value : '';
  if (!roomTypeId || !checkIn || !checkOut) {
    if (note) note.textContent = 'Choose a category and both dates.';
    return;
  }
  try {
    if (note) note.textContent = 'Calculating...';
    const res = await api('/revenue/preview', {
      method: 'POST',
      body: JSON.stringify({
        roomTypeId,
        checkIn,
        checkOut,
        acType: document.getElementById('rev-preview-ac') ? document.getElementById('rev-preview-ac').value || null : null
      })
    });
    const p = res.preview;
    if (note) {
      note.innerHTML = `<div class="space-y-1">
        <div><span class="text-slate-400">Base rate:</span> <span class="text-white">${revMoney(p.base_nightly_rate)}</span></div>
        <div><span class="text-slate-400">After seasonal / weekend rules:</span> <span class="text-white">${revMoney(p.pre_demand_rate)}</span></div>
        <div><span class="text-slate-400">Demand level:</span> <span class="text-white">${revEsc(p.demand_level)}</span> ${p.occupancy_percent !== null ? `(${p.occupancy_percent}% occupancy)` : ''}</div>
        <div><span class="text-slate-400">Demand adjustment:</span> <span class="${p.demand_adjustment < 0 ? 'text-rose-300' : 'text-emerald-300'}">${revMoney(p.demand_adjustment)}</span></div>
        <div><span class="text-slate-400">Final nightly rate:</span> <span class="text-white font-bold">${revMoney(p.final_nightly_rate)}</span></div>
        <div><span class="text-slate-400">Room total:</span> <span class="text-white">${revMoney(p.room_total)}</span> · GST ${revMoney(p.gst)} · Total <span class="text-white">${revMoney(p.total)}</span></div>
      </div>`;
    }
  } catch (err) {
    if (note) note.textContent = err.message;
  }
}

function revenueCategoryOptions(types, selectedId) {
  return ['<option value="">All categories</option>']
    .concat((types || []).map(t => `<option value="${t.id}" ${selectedId === t.id ? 'selected' : ''}>${revEsc(t.name)}</option>`))
    .join('');
}

// The AC choice follows the chosen category: a category sold as AC only offers
// AC, Non-AC only offers Non-AC, and a mixed category offers both.
function onRevenuePreviewTypeChange() {
  const typeSelect = document.getElementById('rev-preview-type');
  const acSelect = document.getElementById('rev-preview-ac');
  if (!typeSelect || !acSelect) return;
  const type = (revenueState.previewTypes || []).find(t => t.id === typeSelect.value);
  const options = (type && Array.isArray(type.ac_options) && type.ac_options.length)
    ? type.ac_options
    : ['ac', 'non_ac'];
  acSelect.innerHTML = `<option value="">Category default</option>${options.map(value =>
    `<option value="${value}">${value === 'non_ac' ? 'Non-AC' : 'AC'}</option>`).join('')}`;
  const note = document.getElementById('revenue-preview-note');
  if (note && type) {
    const acRate = Number(type.effective_ac_rate ?? type.base_rate) || 0;
    const nonAcRate = Number(type.effective_non_ac_rate ?? type.base_rate) || 0;
    note.textContent = `${type.name}: AC ${revMoney(acRate)} · Non-AC ${revMoney(nonAcRate)} per night before rules and demand.`;
  }
}

async function loadRevenuePreviewOptions() {
  const select = document.getElementById('rev-preview-type');
  if (!select) return;
  try {
    const data = await api('/rooms/types');
    const types = data.roomTypes || data.room_types || data.types || [];
    revenueState.previewTypes = types;
    select.innerHTML = types.length
      ? types.map(t => `<option value="${t.id}">${revEsc(t.name)}</option>`).join('')
      : '<option value="">No categories</option>';
    const filterSelect = document.getElementById('revenue-room-type');
    if (filterSelect && types.length) filterSelect.innerHTML = revenueCategoryOptions(types, revenueState.roomTypeId);
    // One night from today, so Calculate works without typing dates first.
    const inInput = document.getElementById('rev-preview-in');
    const outInput = document.getElementById('rev-preview-out');
    if (inInput && !inInput.value) inInput.value = revToday(0);
    if (outInput && !outInput.value) outInput.value = revToday(1);
    onRevenuePreviewTypeChange();
  } catch (err) {
    select.innerHTML = '<option value="">Could not load categories</option>';
  }
}
