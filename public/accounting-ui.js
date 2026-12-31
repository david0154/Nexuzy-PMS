// Accounting screens: chart of accounts, vouchers, ledgers and reports.
// Uses the same api() helper, theme classes and tables as the rest of the PMS.

let accountingView = 'dashboard';
let accountingAccounts = [];
let accountingGroups = [];
let accFrom = '';
let accTo = '';

const ACC_VIEWS = [
  ['dashboard', 'Dashboard'],
  ['accounts', 'Chart of Accounts'],
  ['vouchers', 'Vouchers'],
  ['ledger', 'General Ledger'],
  ['trial', 'Trial Balance'],
  ['pnl', 'Profit & Loss'],
  ['balance', 'Balance Sheet'],
  ['daybook', 'Day Book'],
  ['trail', 'Audit Trail'],
  ['gst', 'GST Reports'],
  ['receivables', 'Receivables'],
  ['payables', 'Payables'],
  ['bank', 'Bank Reconciliation'],
  ['analytics', 'Analytics']
];

function accMoney(value) {
  const n = Number(value || 0);
  return `${currentProperty && currentProperty.currency_symbol ? currentProperty.currency_symbol : '₹'}${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function accEsc(value) {
  // Escape every HTML-significant character, including single quotes, so a
  // value can never break out of text or an attribute when placed in markup.
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function accDates() {
  if (!accFrom) {
    const now = new Date();
    accFrom = `${now.toISOString().slice(0, 7)}-01`;
  }
  if (!accTo) accTo = new Date().toISOString().slice(0, 10);
  return `from=${accFrom}&to=${accTo}`;
}

function accCard(label, value, tone = 'text-white') {
  return `<div class="bg-slate-800/60 border border-slate-700 rounded-xl p-4">
    <div class="text-[11px] uppercase tracking-wide text-slate-400">${label}</div>
    <div class="text-xl font-bold mt-1 ${tone}">${value}</div>
  </div>`;
}

function accTable(headers, rows, empty = 'No records for these dates') {
  if (!rows.length) {
    return `<div class="p-6 text-center text-sm text-slate-400 border border-dashed border-slate-700 rounded-xl">${empty}</div>`;
  }
  return `<div class="overflow-x-auto border border-slate-700 rounded-xl">
    <table class="w-full text-sm">
      <thead class="bg-slate-800/70 text-slate-300">
        <tr>${headers.map(h => `<th class="px-3 py-2 text-left font-semibold${h.right ? ' text-right' : ''}">${h.label}</th>`).join('')}</tr>
      </thead>
      <tbody class="divide-y divide-slate-800">${rows.join('')}</tbody>
    </table>
  </div>`;
}

function loadAccountingPage() {
  const host = document.getElementById('accounting-body');
  if (!host) return;
  accDates();
  const fromInput = document.getElementById('acc-from');
  const toInput = document.getElementById('acc-to');
  if (fromInput && !fromInput.value) fromInput.value = accFrom;
  if (toInput && !toInput.value) toInput.value = accTo;
  renderAccountingNav();
  showAccountingView(accountingView);
}

function renderAccountingNav() {
  const nav = document.getElementById('accounting-subnav');
  if (!nav) return;
  nav.innerHTML = ACC_VIEWS.map(([key, label]) => `
    <button type="button" onclick="showAccountingView('${key}')"
      class="px-3 py-1.5 rounded-lg text-xs font-semibold border ${key === accountingView
        ? 'bg-indigo-600 border-indigo-500 text-white'
        : 'bg-slate-800 border-slate-700 text-slate-300 hover:text-white'}">${label}</button>`).join('');
}

function showAccountingView(view) {
  accountingView = view;
  renderAccountingNav();
  const host = document.getElementById('accounting-body');
  if (!host) return;
  host.innerHTML = '<div class="p-6 text-sm text-slate-400">Loading…</div>';
  if (view === 'accounts') return renderAccountsView();
  if (view === 'vouchers') return renderVouchersView();
  if (view === 'ledger') return renderLedgerView();
  if (view === 'trial') return renderTrialBalance();
  if (view === 'pnl') return renderProfitLoss();
  if (view === 'balance') return renderBalanceSheet();
  if (view === 'daybook') return renderDayBook();
  if (view === 'trail') return renderAuditTrail();
  if (view === 'gst') return renderGstReports();
  if (view === 'receivables') return renderReceivables();
  if (view === 'payables') return renderPayables();
  if (view === 'bank') return renderBankView();
  if (view === 'analytics') return renderAnalyticsView();
  return renderAccountingDashboard();
}

// ------------------------------------------------------------- dashboard

async function renderAccountingDashboard() {
  const host = document.getElementById('accounting-body');
  try {
    const data = await api(`/accounting/dashboard?${accDates()}`);
    host.innerHTML = `
      <div class="grid grid-cols-2 md:grid-cols-4 gap-3">
        ${accCard('Income', accMoney(data.revenue), 'text-emerald-400')}
        ${accCard('Expenses', accMoney(data.expenses), 'text-rose-400')}
        ${accCard('Net profit', accMoney(data.net_profit), Number(data.net_profit) < 0 ? 'text-rose-400' : 'text-emerald-400')}
        ${accCard('Trial balance', data.trial_balanced ? 'Balanced' : 'Check entries', data.trial_balanced ? 'text-emerald-400' : 'text-amber-400')}
        ${accCard('Guest receivables', accMoney(data.receivables))}
        ${accCard('Supplier payables', accMoney(data.payables))}
      </div>
      <h3 class="mt-6 mb-2 text-sm font-bold text-white">Recent vouchers</h3>
      ${accTable([
        { label: 'Voucher' }, { label: 'Date' }, { label: 'Type' }, { label: 'Narration' }, { label: 'Amount', right: true }
      ], data.recent_entries.map(entry => `
        <tr>
          <td class="px-3 py-2 font-mono text-indigo-300">${accEsc(entry.voucher_number)}</td>
          <td class="px-3 py-2 text-slate-300">${accEsc(entry.transaction_date)}</td>
          <td class="px-3 py-2 text-slate-400">${accEsc((entry.voucher_type || '').replace(/_/g, ' '))}</td>
          <td class="px-3 py-2 text-slate-300">${accEsc(entry.narration || entry.reference || '')}</td>
          <td class="px-3 py-2 text-right">${accMoney(entry.total)}</td>
        </tr>`), 'No vouchers yet. Post a bill or record an expense.')}
    `;
  } catch (err) {
    host.innerHTML = `<div class="p-4 rounded-xl bg-rose-500/10 border border-rose-500/40 text-rose-200 text-sm">${accEsc(err.message)}</div>`;
  }
}

// ------------------------------------------------------ chart of accounts

async function loadAccountingAccounts() {
  const [accountsRes, groupsRes] = await Promise.all([
    api('/accounting/accounts?include_inactive=true'),
    api('/accounting/groups')
  ]);
  accountingAccounts = accountsRes.accounts;
  accountingGroups = groupsRes.groups;
}

async function renderAccountsView() {
  const host = document.getElementById('accounting-body');
  try {
    await loadAccountingAccounts();
    const canEdit = ['admin', 'accountant'].includes(currentUser.role);
    const grouped = new Map();
    for (const account of accountingAccounts) {
      const key = account.group_name;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(account);
    }
    const groupsHtml = [...grouped.entries()].map(([name, rows]) => `
      <div class="mt-4">
        <h4 class="text-xs font-bold uppercase tracking-wide text-slate-400 mb-2">${accEsc(name)}</h4>
        ${accTable([
          { label: 'Code' }, { label: 'Account' }, { label: 'Type' }, { label: 'Opening', right: true }, { label: 'Status' }, { label: '' }
        ], rows.map(account => `
          <tr class="${Number(account.is_active) ? '' : 'opacity-50'}">
            <td class="px-3 py-2 font-mono text-slate-300">${accEsc(account.account_code)}</td>
            <td class="px-3 py-2 text-white">${accEsc(account.account_name)}${Number(account.is_system_account) ? ' <span class="text-[10px] text-slate-500">system</span>' : ''}</td>
            <td class="px-3 py-2 text-slate-400">${accEsc(account.category)}</td>
            <td class="px-3 py-2 text-right">${accMoney(account.opening_balance)} ${accEsc(account.opening_balance_type)}</td>
            <td class="px-3 py-2 text-slate-400">${Number(account.is_active) ? 'Active' : 'Inactive'}</td>
            <td class="px-3 py-2 text-right">${canEdit ? `<button type="button" class="text-xs text-indigo-300 hover:text-white" onclick="toggleAccountingAccount('${account.id}', ${Number(account.is_active) ? 0 : 1})">${Number(account.is_active) ? 'Deactivate' : 'Activate'}</button>` : ''}</td>
          </tr>`))}
      </div>`).join('');

    host.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div class="text-xs text-slate-400">Accounts with transactions cannot be deleted. Deactivate them instead.</div>
        ${canEdit ? `<button type="button" class="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold" onclick="document.getElementById('acc-new-account').classList.toggle('hidden')">Add account</button>` : ''}
      </div>
      ${canEdit ? `<div id="acc-new-account" class="hidden mb-4 p-4 bg-slate-800/60 border border-slate-700 rounded-xl">
        <div class="grid grid-cols-1 md:grid-cols-4 gap-3">
          <input id="acc-code" class="input-field" placeholder="Code (e.g. 4060)">
          <input id="acc-name" class="input-field" placeholder="Account name">
          <select id="acc-group" class="input-field">
            ${accountingGroups.map(group => `<option value="${group.id}">${accEsc(group.name)}</option>`).join('')}
          </select>
          <input id="acc-opening" type="number" step="0.01" min="0" class="input-field" placeholder="Opening balance">
        </div>
        <div class="mt-3 flex gap-2">
          <select id="acc-opening-type" class="input-field max-w-[140px]"><option value="debit">Debit</option><option value="credit">Credit</option></select>
          <button type="button" class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold" onclick="createAccountingAccount()">Save account</button>
        </div>
      </div>` : ''}
      ${groupsHtml}
    `;
  } catch (err) {
    host.innerHTML = `<div class="p-4 rounded-xl bg-rose-500/10 border border-rose-500/40 text-rose-200 text-sm">${accEsc(err.message)}</div>`;
  }
}

async function createAccountingAccount() {
  const payload = {
    account_code: document.getElementById('acc-code').value.trim(),
    account_name: document.getElementById('acc-name').value.trim(),
    group_id: document.getElementById('acc-group').value,
    opening_balance: Number(document.getElementById('acc-opening').value) || 0,
    opening_balance_type: document.getElementById('acc-opening-type').value
  };
  try {
    await api('/accounting/accounts', { method: 'POST', body: JSON.stringify(payload) });
    renderAccountsView();
  } catch (err) {
    alert(err.message);
  }
}

async function toggleAccountingAccount(id, active) {
  try {
    await api(`/accounting/accounts/${id}`, { method: 'PATCH', body: JSON.stringify({ is_active: Boolean(active) }) });
    renderAccountsView();
  } catch (err) {
    alert(err.message);
  }
}

// ------------------------------------------------------------- vouchers

async function renderVouchersView() {
  const host = document.getElementById('accounting-body');
  try {
    if (!accountingAccounts.length) await loadAccountingAccounts();
    const data = await api(`/accounting/journals?${accDates()}&limit=100`);
    const canEdit = ['admin', 'accountant'].includes(currentUser.role);
    const options = accountingAccounts.filter(a => Number(a.is_active))
      .map(a => `<option value="${a.id}">${accEsc(a.account_code)} · ${accEsc(a.account_name)}</option>`).join('');

    host.innerHTML = `
      ${canEdit ? `<div class="mb-4 p-4 bg-slate-800/60 border border-slate-700 rounded-xl">
        <h4 class="text-sm font-bold text-white mb-3">New voucher</h4>
        <div class="grid grid-cols-1 md:grid-cols-4 gap-3">
          <select id="vch-type" class="input-field">
            <option value="journal">Journal Voucher</option>
            <option value="receipt_voucher">Receipt Voucher</option>
            <option value="payment_voucher">Payment Voucher</option>
            <option value="contra">Contra Voucher</option>
            <option value="credit_note">Credit Note</option>
            <option value="debit_note">Debit Note</option>
          </select>
          <input id="vch-date" type="date" class="input-field" value="${new Date().toISOString().slice(0, 10)}">
          <input id="vch-reference" class="input-field" placeholder="Reference">
          <input id="vch-narration" class="input-field" placeholder="Narration">
        </div>
        <div id="vch-lines" class="mt-3 space-y-2"></div>
        <div class="mt-3 flex flex-wrap gap-2">
          <button type="button" class="px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-white text-xs font-semibold" onclick="addVoucherLine()">Add line</button>
          <button type="button" class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold" onclick="postVoucher()">Post voucher</button>
          <span id="vch-total" class="text-xs text-slate-400 self-center"></span>
        </div>
      </div>` : ''}
      ${accTable([
        { label: 'Voucher' }, { label: 'Date' }, { label: 'Type' }, { label: 'Narration' }, { label: 'Status' }, { label: 'Amount', right: true }, { label: '' }
      ], data.entries.map(entry => `
        <tr>
          <td class="px-3 py-2 font-mono text-indigo-300">${accEsc(entry.voucher_number)}</td>
          <td class="px-3 py-2 text-slate-300">${accEsc(entry.transaction_date)}</td>
          <td class="px-3 py-2 text-slate-400">${accEsc((entry.voucher_type || '').replace(/_/g, ' '))}</td>
          <td class="px-3 py-2 text-slate-300">${accEsc(entry.narration || entry.reference || '')}
            <div class="text-[10px] text-slate-500">${entry.source_type ? `Source: ${accEsc(String(entry.source_type).replace(/_/g, ' '))}` : `Source: ${accEsc(entry.source_module || 'manual')}`}${entry.line_count ? ` · ${entry.line_count} line(s)` : ''}</div>
          </td>
          <td class="px-3 py-2"><span class="text-[11px] px-2 py-0.5 rounded ${entry.status === 'posted' ? 'bg-emerald-500/15 text-emerald-300' : entry.status === 'reversed' ? 'bg-amber-500/15 text-amber-300' : 'bg-slate-600/40 text-slate-300'}">${accEsc(entry.status)}</span></td>
          <td class="px-3 py-2 text-right">${accMoney(entry.total)}</td>
          <td class="px-3 py-2 text-right">${entry.status === 'posted' && canEdit
            ? `<button type="button" class="text-xs text-amber-300 hover:text-white" onclick="reverseVoucher('${entry.id}')">Reverse</button>` : ''}</td>
        </tr>`))}
    `;
    accountingLineOptions = options;
    addVoucherLine();
    addVoucherLine();
  } catch (err) {
    host.innerHTML = `<div class="p-4 rounded-xl bg-rose-500/10 border border-rose-500/40 text-rose-200 text-sm">${accEsc(err.message)}</div>`;
  }
}

let accountingLineOptions = '';

function addVoucherLine() {
  const host = document.getElementById('vch-lines');
  if (!host) return;
  const row = document.createElement('div');
  row.className = 'grid grid-cols-1 md:grid-cols-4 gap-2';
  row.innerHTML = `
    <select class="input-field vch-account">${accountingLineOptions}</select>
    <input class="input-field vch-debit" type="number" min="0" step="0.01" placeholder="Debit">
    <input class="input-field vch-credit" type="number" min="0" step="0.01" placeholder="Credit">
    <input class="input-field vch-description" placeholder="Line description">
  `;
  host.appendChild(row);
}

async function postVoucher() {
  const rows = [...document.querySelectorAll('#vch-lines .grid')];
  const lines = rows.map(row => ({
    account_id: row.querySelector('.vch-account').value,
    debit: Number(row.querySelector('.vch-debit').value) || 0,
    credit: Number(row.querySelector('.vch-credit').value) || 0,
    description: row.querySelector('.vch-description').value.trim() || null
  })).filter(line => line.debit || line.credit);
  try {
    await api('/accounting/journals', {
      method: 'POST',
      body: JSON.stringify({
        voucher_type: document.getElementById('vch-type').value,
        date: document.getElementById('vch-date').value,
        reference: document.getElementById('vch-reference').value.trim() || null,
        narration: document.getElementById('vch-narration').value.trim() || null,
        lines
      })
    });
    renderVouchersView();
  } catch (err) {
    alert(err.message);
  }
}

async function reverseVoucher(id) {
  const reason = prompt('Reason for the reversal');
  if (reason === null) return;
  try {
    await api(`/accounting/journals/${id}/reverse`, { method: 'POST', body: JSON.stringify({ narration: reason || null }) });
    renderVouchersView();
  } catch (err) {
    alert(err.message);
  }
}

// ---------------------------------------------------------------- ledger

async function renderLedgerView() {
  const host = document.getElementById('accounting-body');
  try {
    if (!accountingAccounts.length) await loadAccountingAccounts();
    const selected = document.getElementById('acc-ledger-account') ? document.getElementById('acc-ledger-account').value : '';
    const options = accountingAccounts.map(a => `<option value="${a.id}"${a.id === selected ? ' selected' : ''}>${accEsc(a.account_code)} · ${accEsc(a.account_name)}</option>`).join('');
    const accountId = selected || (accountingAccounts[0] && accountingAccounts[0].id);
    let rows = [];
    let opening = 0;
    let closing = 0;
    let accountName = '';
    if (accountId) {
      const data = await api(`/accounting/ledger?account_id=${accountId}&${accDates()}&limit=500`);
      rows = data.lines;
      opening = data.opening_balance;
      closing = data.closing_balance;
      accountName = `${data.account.account_code} · ${data.account.account_name}`;
    }
    host.innerHTML = `
      <div class="mb-3 flex flex-wrap items-end gap-2">
        <select id="acc-ledger-account" class="input-field max-w-xs" onchange="renderLedgerView()">${options}</select>
        <span class="text-xs text-slate-400">Opening ${accMoney(opening)} · Closing ${accMoney(closing)}</span>
      </div>
      ${accTable([
        { label: 'Date' }, { label: 'Voucher' }, { label: 'Description' }, { label: 'Debit', right: true }, { label: 'Credit', right: true }, { label: 'Balance', right: true }
      ], rows.map(line => `
        <tr>
          <td class="px-3 py-2 text-slate-300">${accEsc(line.transaction_date)}</td>
          <td class="px-3 py-2 font-mono text-indigo-300">${accEsc(line.voucher_number)}</td>
          <td class="px-3 py-2 text-slate-300">${accEsc(line.description || line.narration || '')}</td>
          <td class="px-3 py-2 text-right">${Number(line.debit) ? accMoney(line.debit) : ''}</td>
          <td class="px-3 py-2 text-right">${Number(line.credit) ? accMoney(line.credit) : ''}</td>
          <td class="px-3 py-2 text-right text-white">${accMoney(line.balance)}</td>
        </tr>`), `No entries for ${accEsc(accountName)} in these dates`)}
    `;
  } catch (err) {
    host.innerHTML = `<div class="p-4 rounded-xl bg-rose-500/10 border border-rose-500/40 text-rose-200 text-sm">${accEsc(err.message)}</div>`;
  }
}

// --------------------------------------------------------------- reports

async function renderTrialBalance() {
  const host = document.getElementById('accounting-body');
  try {
    const data = await api(`/accounting/trial-balance?${accDates()}`);
    const rows = data.rows.filter(row => row.opening_debit || row.opening_credit || row.period_debit || row.period_credit || row.closing_debit || row.closing_credit);
    host.innerHTML = `
      <div class="mb-3 text-xs ${data.balanced ? 'text-emerald-300' : 'text-rose-300'}">
        ${data.balanced ? 'Debit equals credit.' : `Difference ${accMoney(data.totals.difference)}`}
      </div>
      ${accTable([
        { label: 'Code' }, { label: 'Account' }, { label: 'Opening Dr', right: true }, { label: 'Opening Cr', right: true },
        { label: 'Debit', right: true }, { label: 'Credit', right: true }, { label: 'Closing Dr', right: true }, { label: 'Closing Cr', right: true }
      ], rows.map(row => `
        <tr>
          <td class="px-3 py-2 font-mono text-slate-300">${accEsc(row.account_code)}</td>
          <td class="px-3 py-2 text-white">${accEsc(row.account_name)}</td>
          <td class="px-3 py-2 text-right">${row.opening_debit ? accMoney(row.opening_debit) : ''}</td>
          <td class="px-3 py-2 text-right">${row.opening_credit ? accMoney(row.opening_credit) : ''}</td>
          <td class="px-3 py-2 text-right">${row.period_debit ? accMoney(row.period_debit) : ''}</td>
          <td class="px-3 py-2 text-right">${row.period_credit ? accMoney(row.period_credit) : ''}</td>
          <td class="px-3 py-2 text-right">${row.closing_debit ? accMoney(row.closing_debit) : ''}</td>
          <td class="px-3 py-2 text-right">${row.closing_credit ? accMoney(row.closing_credit) : ''}</td>
        </tr>`))}
      <div class="mt-3 text-sm text-right text-slate-300">
        Total debit ${accMoney(data.totals.closing_debit)} · Total credit ${accMoney(data.totals.closing_credit)}
      </div>
    `;
  } catch (err) {
    host.innerHTML = `<div class="p-4 rounded-xl bg-rose-500/10 border border-rose-500/40 text-rose-200 text-sm">${accEsc(err.message)}</div>`;
  }
}

async function renderProfitLoss() {
  const host = document.getElementById('accounting-body');
  try {
    const data = await api(`/accounting/profit-loss?${accDates()}`);
    const section = (title, rows, total, tone) => `
      <h4 class="mt-4 mb-2 text-sm font-bold text-white">${title}</h4>
      ${accTable([{ label: 'Account' }, { label: 'Amount', right: true }],
        rows.map(row => `<tr><td class="px-3 py-2 text-slate-300">${accEsc(row.account_name)}</td><td class="px-3 py-2 text-right ${tone}">${accMoney(row.amount)}</td></tr>`),
        `No ${title.toLowerCase()} for these dates`)}
      <div class="mt-2 text-right text-sm font-semibold ${tone}">Total ${accMoney(total)}</div>`;
    host.innerHTML = `
      ${section('Income', data.income, data.total_income, 'text-emerald-400')}
      ${section('Expenses', data.expenses, data.total_expenses, 'text-rose-400')}
      <div class="mt-5 p-4 rounded-xl bg-slate-800/70 border border-slate-700 flex justify-between items-center">
        <span class="text-sm text-slate-300">Net ${Number(data.net_profit) < 0 ? 'loss' : 'profit'}</span>
        <span class="text-xl font-bold ${Number(data.net_profit) < 0 ? 'text-rose-400' : 'text-emerald-400'}">${accMoney(Math.abs(data.net_profit))}</span>
      </div>
    `;
  } catch (err) {
    host.innerHTML = `<div class="p-4 rounded-xl bg-rose-500/10 border border-rose-500/40 text-rose-200 text-sm">${accEsc(err.message)}</div>`;
  }
}

async function renderBalanceSheet() {
  const host = document.getElementById('accounting-body');
  try {
    const data = await api(`/accounting/balance-sheet?as_of=${accTo || new Date().toISOString().slice(0, 10)}`);
    const list = (rows) => accTable([{ label: 'Account' }, { label: 'Amount', right: true }],
      rows.map(row => `<tr><td class="px-3 py-2 text-slate-300">${accEsc(row.account_name)}</td><td class="px-3 py-2 text-right text-white">${accMoney(row.amount)}</td></tr>`),
      'No balance');
    host.innerHTML = `
      <h4 class="mb-2 text-sm font-bold text-white">Assets</h4>${list(data.assets)}
      <div class="mt-2 text-right text-sm text-slate-300">Total assets ${accMoney(data.total_assets)}</div>
      <h4 class="mt-5 mb-2 text-sm font-bold text-white">Liabilities</h4>${list(data.liabilities)}
      <div class="mt-2 text-right text-sm text-slate-300">Total liabilities ${accMoney(data.total_liabilities)}</div>
      <h4 class="mt-5 mb-2 text-sm font-bold text-white">Equity</h4>${list(data.equity)}
      <div class="mt-2 text-right text-sm text-slate-300">Current period result ${accMoney(data.current_period_result)}</div>
      <div class="mt-4 p-4 rounded-xl ${data.balanced ? 'bg-emerald-500/10 border border-emerald-500/40' : 'bg-rose-500/10 border border-rose-500/40'} flex justify-between text-sm">
        <span>Assets ${accMoney(data.total_assets)}</span>
        <span>Liabilities + equity ${accMoney(data.total_liabilities + data.total_equity)}</span>
      </div>
    `;
  } catch (err) {
    host.innerHTML = `<div class="p-4 rounded-xl bg-rose-500/10 border border-rose-500/40 text-rose-200 text-sm">${accEsc(err.message)}</div>`;
  }
}

async function renderDayBook() {
  const host = document.getElementById('accounting-body');
  try {
    const data = await api(`/accounting/day-book?${accDates()}&limit=200`);
    const blocks = data.entries.map(entry => `
      <div class="mb-3 border border-slate-700 rounded-xl overflow-hidden">
        <div class="px-3 py-2 bg-slate-800/70 flex flex-wrap justify-between gap-2 text-xs">
          <span class="font-mono text-indigo-300">${accEsc(entry.voucher_number)}</span>
          <span class="text-slate-300">${accEsc(entry.transaction_date)} · ${accEsc(entry.narration || entry.reference || '')}</span>
          <span class="text-slate-400">${accEsc(entry.created_by_name || '')}</span>
        </div>
        <table class="w-full text-xs">
          <tbody class="divide-y divide-slate-800">
            ${entry.lines.map(line => `<tr>
              <td class="px-3 py-1.5 text-slate-300">${accEsc(line.account_code)} · ${accEsc(line.account_name)}</td>
              <td class="px-3 py-1.5 text-right text-slate-300">${Number(line.debit) ? accMoney(line.debit) : ''}</td>
              <td class="px-3 py-1.5 text-right text-slate-300">${Number(line.credit) ? accMoney(line.credit) : ''}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>`).join('');
    host.innerHTML = blocks || '<div class="p-6 text-center text-sm text-slate-400 border border-dashed border-slate-700 rounded-xl">No vouchers in these dates</div>';
  } catch (err) {
    host.innerHTML = `<div class="p-4 rounded-xl bg-rose-500/10 border border-rose-500/40 text-rose-200 text-sm">${accEsc(err.message)}</div>`;
  }
}

async function renderReceivables() {
  const host = document.getElementById('accounting-body');
  try {
    const data = await api('/accounting/receivables');
    const b = data.buckets;
    host.innerHTML = `
      <div class="grid grid-cols-2 md:grid-cols-5 gap-3 mb-4">
        ${accCard('Not due', accMoney(b.not_due))}
        ${accCard('1–30 days', accMoney(b.days_1_30))}
        ${accCard('31–60 days', accMoney(b.days_31_60))}
        ${accCard('61–90 days', accMoney(b.days_61_90))}
        ${accCard('Above 90 days', accMoney(b.days_90_plus), 'text-amber-400')}
      </div>
      ${accTable([
        { label: 'Invoice' }, { label: 'Date' }, { label: 'Guest' }, { label: 'Age', right: true }, { label: 'Balance', right: true }
      ], data.invoices.map(row => `
        <tr>
          <td class="px-3 py-2 font-mono text-indigo-300">${accEsc(row.invoice_number)}</td>
          <td class="px-3 py-2 text-slate-300">${accEsc(row.invoice_date)}</td>
          <td class="px-3 py-2 text-white">${accEsc(row.guest_name)}</td>
          <td class="px-3 py-2 text-right text-slate-400">${row.age_days} d</td>
          <td class="px-3 py-2 text-right text-white">${accMoney(row.balance_due)}</td>
        </tr>`), 'No guest balance is pending')}
      <div class="mt-3 text-right text-sm text-slate-300">Total receivable ${accMoney(data.total)}</div>
    `;
  } catch (err) {
    host.innerHTML = `<div class="p-4 rounded-xl bg-rose-500/10 border border-rose-500/40 text-rose-200 text-sm">${accEsc(err.message)}</div>`;
  }
}

async function renderPayables() {
  const host = document.getElementById('accounting-body');
  try {
    const data = await api('/accounting/payables');
    host.innerHTML = `
      ${accTable([
        { label: 'Supplier' }, { label: 'Phone' }, { label: 'Terms' }, { label: 'Payable', right: true }
      ], data.suppliers.map(row => `
        <tr>
          <td class="px-3 py-2 text-white">${accEsc(row.name)}${row.company ? `<div class="text-[11px] text-slate-400">${accEsc(row.company)}</div>` : ''}</td>
          <td class="px-3 py-2 text-slate-300">${accEsc(row.phone || '')}</td>
          <td class="px-3 py-2 text-slate-400">${accEsc(row.payment_terms || '')}</td>
          <td class="px-3 py-2 text-right text-white">${accMoney(row.payable)}</td>
        </tr>`), 'No supplier balance')}
      <div class="mt-3 text-right text-sm text-slate-300">Total payable ${accMoney(data.total)}</div>
      <h4 class="mt-5 mb-2 text-sm font-bold text-white">Purchase orders</h4>
      ${accTable([
        { label: 'PO' }, { label: 'Supplier' }, { label: 'Date' }, { label: 'Status' }, { label: 'Amount', right: true }
      ], data.orders.map(row => `
        <tr>
          <td class="px-3 py-2 font-mono text-indigo-300">${accEsc(row.po_number)}</td>
          <td class="px-3 py-2 text-slate-300">${accEsc(row.supplier_name)}</td>
          <td class="px-3 py-2 text-slate-400">${accEsc(row.order_date)}</td>
          <td class="px-3 py-2 text-slate-400">${accEsc(row.status)}</td>
          <td class="px-3 py-2 text-right">${accMoney(row.total_amount)}</td>
        </tr>`), 'No purchase orders')}
      <h4 class="mt-5 mb-2 text-sm font-bold text-white">Payments to suppliers</h4>
      ${accTable([
        { label: 'Time' }, { label: 'Supplier' }, { label: 'PO' }, { label: 'Method' }, { label: 'Reference' }, { label: 'Amount', right: true }
      ], (data.payments || []).map(row => `
        <tr>
          <td class="px-3 py-2 text-slate-300 whitespace-nowrap">${accEsc(formatNexuzyDateTime(row.created_at))}</td>
          <td class="px-3 py-2 text-white">${accEsc(row.supplier_name || '')}</td>
          <td class="px-3 py-2 font-mono text-indigo-300">${accEsc(row.po_number || '—')}</td>
          <td class="px-3 py-2 text-slate-400">${accEsc(String(row.payment_method || '').replace(/_/g, ' '))}</td>
          <td class="px-3 py-2 text-slate-400">${accEsc(row.reference || row.notes || '—')}</td>
          <td class="px-3 py-2 text-right text-white">${accMoney(row.amount)}</td>
        </tr>`), 'No supplier payments yet')}
      <p class="mt-2 text-[11px] text-slate-500">A supplier payment clears the payable and reduces cash or bank. Goods received are the purchase cost; paying the bill later is not a second expense.</p>
    `;
  } catch (err) {
    host.innerHTML = `<div class="p-4 rounded-xl bg-rose-500/10 border border-rose-500/40 text-rose-200 text-sm">${accEsc(err.message)}</div>`;
  }
}

// Downloads a report with the signed-in token, so the server still checks the
// role and the hotel before it sends the file.
async function accDownload(path, filename) {
  try {
    const res = await fetch(`/api/v1${path}`, {
      headers: { Authorization: `Bearer ${localStorage.getItem('nexuzy_token') || ''}` }
    });
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Keep the blob alive briefly so the browser does not cancel the file.
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  } catch (err) {
    alert(err.message);
  }
}

async function renderAuditTrail() {
  const host = document.getElementById('accounting-body');
  try {
    const data = await api(`/accounting/audit-trail?${accDates()}&limit=300`);
    const detailText = (row) => {
      const details = row.details && typeof row.details === 'object' ? row.details : {};
      const keys = ['invoice_number', 'receipt_number', 'expense_number', 'voucher_number', 'total', 'amount', 'reason', 'narration'];
      const parts = keys.filter(key => details[key] !== undefined && details[key] !== null && details[key] !== '')
        .map(key => `${key.replace(/_/g, ' ')}: ${details[key]}`);
      return parts.length ? parts.join(' · ') : (row.entity_id ? `Record ${row.entity_id}` : '');
    };
    host.innerHTML = `
      <div class="grid grid-cols-2 md:grid-cols-3 gap-3 mb-4">
        ${accCard('Activities', data.entries.length)}
        ${accCard('Posted vouchers', data.posted_vouchers)}
        ${accCard('Posted value', accMoney(data.posted_total))}
      </div>
      <p class="mb-3 text-xs text-slate-400">Every bill, payment, expense and manual voucher is shown in the order it happened. Open Vouchers to see both sides of a posted entry.</p>
      ${accTable([
        { label: 'Time' }, { label: 'User' }, { label: 'Action' }, { label: 'Record' }, { label: 'Voucher' }, { label: 'Details' }
      ], data.entries.map(row => `
        <tr>
          <td class="px-3 py-2 text-slate-300 whitespace-nowrap">${accEsc(formatNexuzyDateTime(row.created_at))}</td>
          <td class="px-3 py-2 text-slate-300">${accEsc(row.user_name || 'System')}<div class="text-[10px] text-slate-500">${accEsc(row.user_role || '')}</div></td>
          <td class="px-3 py-2"><span class="text-[11px] px-2 py-0.5 rounded bg-slate-700/70 text-slate-200">${accEsc(String(row.action || '').replace(/_/g, ' '))}</span></td>
          <td class="px-3 py-2 text-slate-300">${accEsc(String(row.entity_type || '').replace(/_/g, ' '))}</td>
          <td class="px-3 py-2 font-mono text-indigo-300">${accEsc(row.voucher_number || '')}${row.voucher_type ? `<div class="text-[10px] text-slate-500">${accEsc(String(row.voucher_type).replace(/_/g, ' '))}</div>` : ''}</td>
          <td class="px-3 py-2 text-slate-400">${accEsc(detailText(row))}</td>
        </tr>`), 'No accounting activity in these dates')}
    `;
  } catch (err) {
    host.innerHTML = `<div class="p-4 rounded-xl bg-rose-500/10 border border-rose-500/40 text-rose-200 text-sm">${accEsc(err.message)}</div>`;
  }
}

function gstNode(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function gstCard(label, value, valueClass) {
  const card = gstNode('div', 'p-4 rounded-xl bg-slate-800/50 border border-slate-700');
  card.appendChild(gstNode('div', 'text-[10px] uppercase font-bold text-slate-500', label));
  card.appendChild(gstNode('div', `text-lg font-bold mt-1 ${valueClass || 'text-white'}`, value));
  return card;
}

function gstTable(headers, rows, emptyText, cellClass) {
  if (!rows.length) return gstNode('div', 'text-xs text-slate-500 p-3', emptyText);
  const wrap = gstNode('div', 'overflow-x-auto rounded-xl border border-slate-800');
  const table = gstNode('table', 'w-full text-left text-xs');
  const head = gstNode('thead', 'bg-slate-800/60 text-slate-400 uppercase text-[10px]');
  const headRow = gstNode('tr');
  for (const header of headers) {
    const th = gstNode('th', `px-3 py-2${header.right ? ' text-right' : ''}`, header.label);
    headRow.appendChild(th);
  }
  head.appendChild(headRow);
  const body = gstNode('tbody', 'divide-y divide-slate-800');
  for (const row of rows) {
    const tr = gstNode('tr');
    row.forEach((cell, index) => {
      const isRight = headers[index] && headers[index].right;
      tr.appendChild(gstNode('td', `px-3 py-2${isRight ? ' text-right' : ''} ${cellClass ? cellClass(index) : 'text-slate-300'}`, cell));
    });
    body.appendChild(tr);
  }
  table.appendChild(head);
  table.appendChild(body);
  wrap.appendChild(table);
  return wrap;
}

async function renderGstReports() {
  const host = document.getElementById('accounting-body');
  try {
    const [summary, hsn, purchases] = await Promise.all([
      api(`/gst/summary?${accDates()}`),
      api(`/gst/hsn-summary?${accDates()}`),
      api(`/gst/purchase-register?${accDates()}`)
    ]);
    // Built with DOM nodes and textContent, never with HTML strings.
    host.replaceChildren();
    host.appendChild(gstNode('div', 'mb-3 text-xs text-amber-300', summary.note));
    const cards = gstNode('div', 'grid grid-cols-2 md:grid-cols-4 gap-3 mb-4');
    cards.appendChild(gstCard('Output tax', accMoney(summary.output.total_tax)));
    cards.appendChild(gstCard('Input tax', accMoney(summary.input.total_tax)));
    cards.appendChild(gstCard('Net payable', accMoney(summary.net_payable), Number(summary.net_payable) > 0 ? 'text-amber-400' : 'text-emerald-400'));
    cards.appendChild(gstCard('Invoices', summary.invoice_count));
    host.appendChild(cards);
    const notInGst = Number(summary.not_in_gst_invoice_count ?? summary.without_gst_invoice_count ?? 0);
    if (notInGst > 0) {
      const notInGstValue = summary.not_in_gst_turnover ?? summary.without_gst_turnover ?? 0;
      host.appendChild(gstNode('div', 'mb-3 text-xs text-slate-300',
        `Not in GST returns: ${notInGst} bill(s), ${accMoney(notInGstValue)} (Without GST bills and 0% GST sales). They stay in general accounting only. A Without GST bill stays visible for 20 minutes after checkout when auto-delete is on, then it is removed from Reservations, Folios and GST reports.`));
    }

    const actions = gstNode('div', 'flex flex-wrap gap-2 mb-4');
    const btn1 = gstNode('button', 'px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-white text-xs font-semibold', 'Download GSTR-1 working paper');
    btn1.type = 'button';
    btn1.addEventListener('click', () => accDownload(`/gst/gstr1-export?${accDates()}`, 'GSTR1-working-paper.csv'));
    const btn2 = gstNode('button', 'px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-white text-xs font-semibold', 'Download GSTR-2B working paper');
    btn2.type = 'button';
    btn2.addEventListener('click', () => accDownload(`/gst/gstr2b-export?${accDates()}`, 'GSTR2B-working-paper.csv'));
    const btn3 = gstNode('button', 'px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-white text-xs font-semibold', 'Download GSTR-3B working paper');
    btn3.type = 'button';
    btn3.addEventListener('click', () => accDownload(`/gst/gstr3b-export?${accDates()}`, 'GSTR3B-working-paper.csv'));
    actions.appendChild(btn1);
    actions.appendChild(btn2);
    actions.appendChild(btn3);
    host.appendChild(actions);

    host.appendChild(gstNode('h4', 'mb-2 text-sm font-bold text-white', 'Tax by rate'));
    host.appendChild(gstTable(
      [{ label: 'SAC' }, { label: 'Rate %', right: true }, { label: 'Taxable value', right: true }, { label: 'CGST', right: true }, { label: 'SGST', right: true }, { label: 'Total tax', right: true }],
      (hsn.rows || []).map(row => [
        row.sac, `${row.tax_rate}%`, accMoney(row.taxable_value), accMoney(row.cgst), accMoney(row.sgst), accMoney(row.total_tax)
      ]),
      'No sales tax for these dates'
    ));

    host.appendChild(gstNode('h4', 'mt-5 mb-2 text-sm font-bold text-white', 'GSTR-2B input tax credit (purchases with GST)'));
    host.appendChild(gstTable(
      [{ label: 'Date' }, { label: 'Supplier' }, { label: 'Description' }, { label: 'Taxable', right: true }, { label: 'Tax', right: true }],
      (purchases.purchases || []).map(row => [
        row.purchase_date, row.supplier, row.description, accMoney(row.taxable_value), accMoney(row.total_tax)
      ]),
      'No purchases for these dates',
      index => (index === 1 ? 'text-white' : 'text-slate-300')
    ));
  } catch (err) {
    host.replaceChildren();
    const box = gstNode('div', 'p-4 rounded-xl bg-rose-500/10 border border-rose-500/40 text-rose-200 text-sm', err.message);
    host.appendChild(box);
  }
}

// --------------------------------------------------- bank reconciliation

let accBankAccounts = [];
let accBankAccountId = '';

async function renderBankView() {
  const host = document.getElementById('accounting-body');
  try {
    if (!accountingAccounts.length) await loadAccountingAccounts().catch(() => {});
    const data = await api('/accounting/bank/accounts');
    accBankAccounts = data.accounts;
    const canEdit = ['admin', 'accountant'].includes(currentUser.role);
    if (!accBankAccountId || !accBankAccounts.some(a => a.id === accBankAccountId)) {
      accBankAccountId = accBankAccounts.length ? accBankAccounts[0].id : '';
    }
    const selected = accBankAccounts.find(a => a.id === accBankAccountId);
    let statementHtml = '';
    if (selected) {
      const tx = await api(`/accounting/bank/accounts/${selected.id}/transactions?${accDates()}`);
      statementHtml = `
        <div class="flex flex-wrap items-center gap-2 mb-3">
          <span class="text-xs text-slate-400">${tx.totals.total} lines · ${tx.totals.matched} matched · ${tx.totals.unmatched} open</span>
          ${canEdit ? `
            <button type="button" class="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold" onclick="autoMatchBank()">Match automatically</button>
            <label class="px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-white text-xs font-semibold cursor-pointer">
              Import statement CSV
              <input type="file" accept=".csv,text/csv" class="hidden" onchange="importBankStatement(this.files[0])">
            </label>
            <button type="button" class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold" onclick="confirmBankReconciliation()">Confirm reconciliation</button>` : ''}
        </div>
        ${accTable([
          { label: 'Date' }, { label: 'Description' }, { label: 'Reference' }, { label: 'Debit', right: true },
          { label: 'Credit', right: true }, { label: 'Voucher' }, { label: 'Status' }, { label: '' }
        ], tx.transactions.map(row => `
          <tr>
            <td class="px-3 py-2 text-slate-300">${accEsc(row.transaction_date)}</td>
            <td class="px-3 py-2 text-slate-300">${accEsc(row.description || '')}</td>
            <td class="px-3 py-2 font-mono text-slate-400">${accEsc(row.reference_number || '')}</td>
            <td class="px-3 py-2 text-right">${Number(row.debit) ? accMoney(row.debit) : ''}</td>
            <td class="px-3 py-2 text-right">${Number(row.credit) ? accMoney(row.credit) : ''}</td>
            <td class="px-3 py-2 font-mono text-indigo-300">${accEsc(row.voucher_number || '')}</td>
            <td class="px-3 py-2"><span class="text-[11px] px-2 py-0.5 rounded ${row.reconciliation_status === 'matched' || row.reconciliation_status === 'reconciled' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'}">${accEsc(row.reconciliation_status)}</span></td>
            <td class="px-3 py-2 text-right">${canEdit && row.reconciliation_status === 'matched'
              ? `<button type="button" class="text-xs text-amber-300 hover:text-white" onclick="unmatchBankLine('${row.id}')">Unmatch</button>` : ''}</td>
          </tr>`), 'No bank lines yet. Import the CSV from your bank portal.')}
      `;
    }

    host.innerHTML = `
      <div class="mb-3 flex flex-wrap items-end gap-2">
        <select class="input-field max-w-xs" onchange="accBankAccountId = this.value; renderBankView()">
          ${accBankAccounts.map(a => `<option value="${a.id}"${a.id === accBankAccountId ? ' selected' : ''}>${accEsc(a.bank_name)}${a.account_last4 ? ` · XXXX${accEsc(a.account_last4)}` : ''}</option>`).join('')}
          ${accBankAccounts.length ? '' : '<option value="">No bank account yet</option>'}
        </select>
        ${selected ? `<span class="text-xs text-slate-400">Ledger ${accEsc(selected.ledger_account_code || '1010')} · Balance ${accMoney(selected.ledger_balance)}</span>` : ''}
        ${canEdit ? `<button type="button" class="px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-white text-xs font-semibold" onclick="document.getElementById('acc-bank-form').classList.toggle('hidden')">Add bank account</button>` : ''}
      </div>
      ${canEdit ? `<div id="acc-bank-form" class="hidden mb-4 p-4 bg-slate-800/60 border border-slate-700 rounded-xl">
        <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
          <input id="acc-bank-name" class="input-field" placeholder="Bank name">
          <input id="acc-bank-account-name" class="input-field" placeholder="Account name">
          <input id="acc-bank-last4" class="input-field" placeholder="Account last 4 digits">
          <input id="acc-bank-ifsc" class="input-field" placeholder="IFSC">
          <input id="acc-bank-branch" class="input-field" placeholder="Branch">
          <select id="acc-bank-ledger" class="input-field">
            <option value="">Ledger account 1010</option>
            ${(accountingAccounts.length ? accountingAccounts : []).filter(a => a.account_code === '1010').map(a => `<option value="${a.id}">${accEsc(a.account_code)} · ${accEsc(a.account_name)}</option>`).join('')}
          </select>
        </div>
        <div class="mt-3">
          <button type="button" class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold" onclick="createBankAccount()">Save bank account</button>
        </div>
      </div>` : ''}
      ${statementHtml || '<div class="p-6 text-center text-sm text-slate-400 border border-dashed border-slate-700 rounded-xl">Add a bank account to import a statement.</div>'}
    `;
  } catch (err) {
    host.innerHTML = `<div class="p-4 rounded-xl bg-rose-500/10 border border-rose-500/40 text-rose-200 text-sm">${accEsc(err.message)}</div>`;
  }
}

async function createBankAccount() {
  try {
    await api('/accounting/bank/accounts', {
      method: 'POST',
      body: JSON.stringify({
        bank_name: document.getElementById('acc-bank-name').value.trim(),
        account_name: document.getElementById('acc-bank-account-name').value.trim() || null,
        account_last4: document.getElementById('acc-bank-last4').value.trim() || null,
        ifsc: document.getElementById('acc-bank-ifsc').value.trim() || null,
        branch: document.getElementById('acc-bank-branch').value.trim() || null,
        ledger_account_id: document.getElementById('acc-bank-ledger').value || null
      })
    });
    renderBankView();
  } catch (err) {
    alert(err.message);
  }
}

function importBankStatement(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      await api('/accounting/bank/imports', {
        method: 'POST',
        body: JSON.stringify({
          bank_account_id: accBankAccountId,
          filename: file.name,
          csv: String(reader.result || '')
        })
      });
      renderBankView();
    } catch (err) {
      alert(err.message);
    }
  };
  reader.readAsText(file);
}

async function autoMatchBank() {
  try {
    const result = await api(`/accounting/bank/accounts/${accBankAccountId}/match?${accDates()}`, { method: 'POST' });
    alert(result.message || 'Matching done.');
    renderBankView();
  } catch (err) {
    alert(err.message);
  }
}

async function unmatchBankLine(id) {
  try {
    await api(`/accounting/bank/transactions/${id}/unmatch`, { method: 'POST' });
    renderBankView();
  } catch (err) {
    alert(err.message);
  }
}

async function confirmBankReconciliation() {
  const closing = prompt('Closing balance on the bank statement', '0');
  if (closing === null) return;
  try {
    const result = await api('/accounting/bank/reconciliations', {
      method: 'POST',
      body: JSON.stringify({
        bank_account_id: accBankAccountId,
        date: accTo || new Date().toISOString().slice(0, 10),
        closing_balance: Number(closing) || 0
      })
    });
    alert(result.message || 'Reconciliation confirmed.');
    renderBankView();
  } catch (err) {
    alert(err.message);
  }
}

// ------------------------------------------------------------ analytics

async function renderAnalyticsView() {
  const host = document.getElementById('accounting-body');
  try {
    const data = await api(`/reports/analytics?${accDates()}`);
    const s = data.summary;
    host.innerHTML = `
      <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        ${accCard('Occupancy', `${s.occupancy_percentage}%`, 'text-indigo-400')}
        ${accCard('ADR', accMoney(s.adr), 'text-emerald-400')}
        ${accCard('RevPAR', accMoney(s.revpar), 'text-sky-400')}
        ${accCard('Net revenue', accMoney(s.total_revenue))}
        ${accCard('Sold room nights', s.sold_room_nights)}
        ${accCard('Available room nights', s.available_room_nights)}
        ${accCard('Restaurant revenue', accMoney(s.restaurant_revenue))}
        ${accCard('Other revenue', accMoney(s.other_revenue))}
      </div>
      <h4 class="mb-2 text-sm font-bold text-white">Revenue mix</h4>
      ${accTable([
        { label: 'Department' }, { label: 'Revenue', right: true }, { label: 'Share', right: true }
      ], data.revenue_mix.map(row => `<tr>
        <td class="px-3 py-2 text-slate-300">${accEsc(row.label)}</td>
        <td class="px-3 py-2 text-right text-white">${accMoney(row.amount)}</td>
        <td class="px-3 py-2 text-right text-slate-400">${row.share_percentage}%</td>
      </tr>`), 'No revenue for these dates')}
      <h4 class="mt-5 mb-2 text-sm font-bold text-white">Bookings by source</h4>
      ${accTable([
        { label: 'Source' }, { label: 'Bookings', right: true }, { label: 'Value', right: true }
      ], data.booking_sources.map(row => `<tr>
        <td class="px-3 py-2 text-slate-300">${accEsc(row.source)}</td>
        <td class="px-3 py-2 text-right">${row.bookings}</td>
        <td class="px-3 py-2 text-right text-white">${accMoney(row.value)}</td>
      </tr>`), 'No bookings created in these dates')}
      <h4 class="mt-5 mb-2 text-sm font-bold text-white">Daily trend</h4>
      ${accTable([
        { label: 'Date' }, { label: 'Sold rooms', right: true }, { label: 'Occupancy', right: true },
        { label: 'ADR', right: true }, { label: 'RevPAR', right: true }, { label: 'Revenue', right: true }
      ], data.daily.slice().reverse().map(row => `<tr>
        <td class="px-3 py-2 text-slate-300">${accEsc(row.date)}</td>
        <td class="px-3 py-2 text-right">${row.sold_rooms} / ${row.total_rooms}</td>
        <td class="px-3 py-2 text-right">${row.occupancy_percentage}%</td>
        <td class="px-3 py-2 text-right">${accMoney(row.adr)}</td>
        <td class="px-3 py-2 text-right">${accMoney(row.revpar)}</td>
        <td class="px-3 py-2 text-right text-white">${accMoney(row.total_revenue)}</td>
      </tr>`), 'No days in these dates')}
    `;
  } catch (err) {
    host.innerHTML = `<div class="p-4 rounded-xl bg-rose-500/10 border border-rose-500/40 text-rose-200 text-sm">${accEsc(err.message)}</div>`;
  }
}

function setAccountingDates(from, to) {
  accFrom = from;
  accTo = to;
  showAccountingView(accountingView);
}
