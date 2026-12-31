// Nexuzy PMS — P0 operational UI extensions.
// Loaded after app.js. Booking management, checkout bill confirmation,
// LAN/device panel, system health and update checks.

let managedReservationId = '';
let managedReservationData = null;
let checkoutPreviewState = null;
let lanStatusCache = null;

function money(value) {
  return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function escapeRef(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ---------- Booking management ----------
async function openReservationManage(reservationId) {
  managedReservationId = reservationId;
  const container = document.getElementById('reservation-manage-content');
  container.innerHTML = '<div class="text-slate-500 text-xs">Loading booking...</div>';
  openModal('modal-reservation-manage');
  try {
    const data = await api(`/reservations/${reservationId}`);
    managedReservationData = data;
    renderReservationManage(data);
    loadReservationBilling(reservationId);
  } catch (err) {
    container.innerHTML = `<div class="text-rose-400 text-xs">${err.message}</div>`;
  }
}

async function loadReservationBilling(reservationId) {
  try {
    const res = await api(`/reservations/${reservationId}/billing`);
    const b = res.billing || {};
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v || ''; };
    set('resmgr-gstin', b.gstin);
    const note = document.getElementById('resmgr-gst-note');
    if (note && res.invoice) note.textContent = `Invoice ${res.invoice.invoice_number} · Amount ₹${Number(res.invoice.grand_total || 0).toFixed(2)}${res.invoice.amendment_number ? ' · Amended by ' + res.invoice.amendment_number : ''}`;
  } catch (err) { /* optional section: never block booking view */ }
}
async function saveReservationGst() {
  if (!managedReservationId) return;
  const val = id => { const el = document.getElementById(id); return el ? el.value.trim() : ''; };
  const btn = document.getElementById('resmgr-save-gst');
  if (btn) { btn.disabled = true; btn.textContent = 'Saving...'; }
  try {
    const res = await api(`/reservations/${managedReservationId}/billing`, {
      method: 'PATCH',
      body: JSON.stringify({
        gstin: val('resmgr-gstin'),
        reason: 'Updated from reservation details'
      })
    });
    alert(res.message || 'GST information saved.');
    await loadReservationBilling(managedReservationId);
    if (typeof openReservationManage === 'function') openReservationManage(managedReservationId);
  } catch (err) {
    alert(err.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Save / Update GST Information'; }
  }
}

function renderReservationManage(data) {
  const r = data.reservation;
  const t = data.totals;
  const docs = data.documents || [];
  const payments = data.payments || [];
  const refunds = data.refunds || [];
  const canEdit = !['checked_out', 'cancelled', 'no_show', 'checked_in'].includes(r.status);
  const inv = data.final_invoice;
  let taxSnap = {};
  try { taxSnap = JSON.parse(r.tax_snapshot || '{}') || {}; } catch (err) { taxSnap = {}; }
  const snapLoyalty = Number(taxSnap.loyalty_discount || 0);
  const snapOther = Number(taxSnap.promotion_discount || 0) || Math.max(0, Number(taxSnap.discount || 0) - snapLoyalty);
  const settledBalance = inv ? Number(inv.balance_due || 0) : null;
  const paymentBadge = inv
    ? (settledBalance <= 0.004 ? 'paid in full' : 'partially paid')
    : String(r.payment_status || 'unpaid').replace(/_/g, ' ');
  const container = document.getElementById('reservation-manage-content');

  container.innerHTML = `
    <div class="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-slate-800">
      <div>
        <div class="flex flex-wrap items-center gap-2">
          <h4 class="text-lg font-black text-white">${r.guest_name || 'Guest'}</h4>
          <span class="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-indigo-300 font-mono text-[11px]">${r.booking_reference}</span>
          <span class="px-2 py-0.5 rounded text-[10px] font-bold uppercase ${getReservationStatusBadge(r.status)}">${String(r.status).replace(/_/g, ' ')}</span>
          <span class="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px] uppercase">${paymentBadge}</span>
        </div>
        <p class="text-xs text-slate-400 mt-1">
          ${r.guest_phone || ''} ${r.guest_email ? '· ' + r.guest_email : ''} · ${r.room_type_name}
          ${(r.room_numbers || r.room_number) ? '· Room ' + (r.room_numbers || r.room_number) : '· Room unassigned'}
        </p>
        ${r.booking_source === 'website' || r.website_reference ? `
        <div class="mt-2 flex flex-wrap items-center gap-2 text-[10px]">
          ${r.website_integration_name ? `<span class="px-2 py-1 rounded bg-sky-500/15 border border-sky-500/30 text-sky-200 font-bold">Website: ${escapeRef(r.website_integration_name)}</span>` : ''}
          <span class="px-2 py-1 rounded bg-sky-500/10 border border-sky-500/30 text-sky-300 font-mono" title="Identifier on the hotel website">Ref: ${escapeRef(r.website_reference || r.website_booking_id || '—')}</span>
          <span class="px-2 py-1 rounded bg-slate-800 border border-slate-700 text-slate-300 font-mono" title="Identifier inside Nexuzy PMS">PMS: ${escapeRef(r.booking_reference)}</span>
          ${(r.room_numbers || r.room_number)
            ? `<span class="px-2 py-1 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-300">Room ${escapeRef(r.room_numbers || r.room_number)}</span>`
            : '<span class="px-2 py-1 rounded bg-amber-500/10 border border-amber-500/30 text-amber-300">Room unassigned</span>'}
          <span class="px-2 py-1 rounded bg-slate-800 border border-slate-700 text-slate-400">Both references point to this one booking</span>
        </div>` : ''}
      </div>
      <div class="text-right">
        <div class="text-[10px] text-slate-500 uppercase font-bold">${inv ? 'Invoice total' : 'Booking total'}</div>
        <div class="text-xl font-mono font-black text-white">${money(inv ? inv.grand_total : t.total_amount)}</div>
        <div class="text-[11px] text-slate-400">${inv
          ? `${inv.invoice_number} · Paid ${money(inv.paid_amount)} · Balance ${money(inv.balance_due)}`
          : `Advance ${money(t.net_advance)} · Balance ${money(t.balance_due)}`}</div>
      </div>
    </div>

    <div class="mt-4 p-3 bg-slate-800/40 border border-slate-700 rounded-xl">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="text-[10px] font-bold uppercase tracking-wider text-indigo-300">Guest GST Information (optional)</div>
        <div class="flex flex-wrap gap-2">
          ${inv ? `<button onclick="downloadAuthorizedFile('/reservations/${r.id}/bill/pdf', '${inv.invoice_number}.pdf')" class="btn-secondary text-[11px] py-1">Reprint Final Invoice PDF</button>` : `<button onclick="downloadAuthorizedFile('/reservations/${r.id}/bill/pdf', 'booking-${r.booking_reference}.pdf')" class="btn-secondary text-[11px] py-1">Download Bill PDF</button>`}
        </div>
      </div>
      <div class="flex flex-wrap items-end gap-2 mt-2">
        <div class="min-w-[220px] max-w-xs flex-1"><label class="input-label">Guest GSTIN</label><input id="resmgr-gstin" maxlength="20" class="input-field text-xs py-1.5 font-mono" placeholder="Optional GSTIN, e.g. 27AAPFU0939F1ZV"></div>
        <button id="resmgr-save-gst" onclick="saveReservationGst()" class="btn-primary text-xs">Save / Update GSTIN</button>
      </div>
      <div class="text-[10px] text-slate-500 mt-1">Only GSTIN is needed. Billing name, address and place of supply come from existing booking and hotel details. Updating GSTIN never changes invoice number, amount, payments or booking status.</div>
      <div id="resmgr-gst-note" class="text-[11px] text-slate-400 mt-1"></div>
    </div>

    <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 my-4 text-xs">
      <div class="p-3 bg-slate-800/60 rounded-xl border border-slate-700"><div class="text-slate-500">Check-in</div><div class="text-white font-mono mt-1">${r.check_in_date}</div></div>
      <div class="p-3 bg-slate-800/60 rounded-xl border border-slate-700"><div class="text-slate-500">Check-out</div><div class="text-white font-mono mt-1">${r.check_out_date}</div></div>
      <div class="p-3 bg-slate-800/60 rounded-xl border border-slate-700"><div class="text-slate-500">Nights × rate</div><div class="text-white font-mono mt-1">${data.nights} × ${money(r.rate_per_night)}</div></div>
      <div class="p-3 bg-slate-800/60 rounded-xl border border-slate-700"><div class="text-slate-500">Advance required</div><div class="text-white font-mono mt-1">${money(r.advance_required)}${r.advance_due_date ? `<div class="text-[10px] text-amber-400">due ${r.advance_due_date}</div>` : ''}</div></div>
    </div>

    ${(snapLoyalty > 0 || snapOther > 0 || Number(taxSnap.additional_charges || 0) > 0) ? `
    <div class="mb-4 p-3 bg-slate-800/40 border border-slate-700 rounded-xl text-xs text-slate-300 flex flex-wrap gap-x-5 gap-y-1">
      <span>Room rent: <b class="text-slate-100 font-mono">${money(taxSnap.room_total || (Number(r.rate_per_night) * Number(data.nights || 1) * Number(r.room_count || 1)))}</b></span>
      ${(snapLoyalty + snapOther) > 0 ? `<span>Discount: <b class="text-emerald-300 font-mono">−${money(snapLoyalty + snapOther)}</b></span>` : ''}
      <span>GST: <b class="text-slate-100 font-mono">${money(taxSnap.gst_amount || 0)}</b></span>
      ${Number(taxSnap.additional_charges || 0) > 0 ? `<span>Additional charges: <b class="text-slate-100 font-mono">${money(taxSnap.additional_charges)}</b></span>` : ''}
      <span>Booking total: <b class="text-slate-100 font-mono">${money(t.total_amount)}</b></span>
    </div>` : ''}

    ${r.special_requests ? `<div class="mb-4 p-3 bg-amber-500/10 border border-amber-500/20 rounded-xl text-xs text-amber-200"><strong>Special request:</strong> ${r.special_requests}</div>` : ''}

    <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <div class="bg-slate-800/40 border border-slate-700 rounded-xl p-4">
        <h5 class="text-xs font-bold uppercase tracking-wider text-slate-400 mb-2">Advance &amp; payment ledger</h5>
        ${payments.length ? `<div class="space-y-1.5 text-xs">${payments.map(p => `
          <div class="flex justify-between items-center">
            <div><span class="font-mono text-indigo-300">${p.receipt_number}</span><div class="text-[10px] text-slate-500">${p.payment_method} · ${String(p.created_at).slice(0, 16)}</div></div>
            <div class="flex items-center gap-2"><div class="font-mono text-emerald-400">${money(p.amount)}</div>${p.receipt_document_id ? `<button onclick="sendBookingDocument('${p.receipt_document_id}')" class="px-2 py-1 bg-slate-800 rounded text-emerald-300 text-[10px] font-semibold">Email receipt</button>` : ''}</div>
          </div>`).join('')}</div>` : '<div class="text-xs text-slate-500">No advance recorded yet.</div>'}
        ${refunds.length ? `<div class="mt-3 pt-3 border-t border-slate-700 text-xs"><div class="text-[10px] font-bold uppercase text-rose-300 mb-1">Refunds</div>${refunds.map(f => `<div class="flex justify-between"><span class="font-mono">${f.receipt_number}</span><span class="font-mono text-rose-300">-${money(f.amount)}</span></div>`).join('')}</div>` : ''}

        ${!['cancelled', 'checked_out', 'no_show'].includes(r.status) ? `
        <div class="mt-3 pt-3 border-t border-slate-700 space-y-2">
          <div class="grid grid-cols-2 gap-2">
            <input type="number" id="res-adv-amount" class="input-field text-xs" placeholder="Advance amount" min="1">
            <select id="res-adv-method" class="input-field text-xs"><option value="upi">UPI</option><option value="cash">Cash</option><option value="card">Card</option><option value="bank_transfer">Bank transfer</option><option value="netbanking">Net banking</option></select>
          </div>
          <input type="text" id="res-adv-ref" class="input-field text-xs" placeholder="UPI / card / bank reference (optional)">
          <button onclick="reservationAddAdvance()" class="btn-primary text-xs w-full">Record Advance &amp; Receipt</button>
        </div>` : ''}
      </div>

      <div class="bg-slate-800/40 border border-slate-700 rounded-xl p-4">
        <h5 class="text-xs font-bold uppercase tracking-wider text-slate-400 mb-2">Booking documents</h5>
        ${docs.length ? `<div class="space-y-2 text-xs">${docs.map(d => `
          <div class="flex items-center justify-between gap-2 p-2 bg-slate-900/60 rounded-lg border border-slate-700">
            <div>
              <div class="font-mono text-white">${d.document_number}</div>
              <div class="text-[10px] text-slate-500 uppercase">${d.document_type.replace(/_/g, ' ')} · v${d.version} · ${d.delivery_status.replace(/_/g, ' ')}</div>
            </div>
            <div class="flex gap-1">
              <button onclick="viewBookingDocument('${d.id}')" class="px-2 py-1 bg-slate-800 rounded text-indigo-300 text-[10px] font-semibold">View</button>
              <button onclick="sendBookingDocument('${d.id}')" class="px-2 py-1 bg-slate-800 rounded text-emerald-300 text-[10px] font-semibold">Send</button>
            </div>
          </div>`).join('')}</div>` : '<div class="text-xs text-slate-500">No quotation or confirmation issued yet.</div>'}

        <div class="mt-3 pt-3 border-t border-slate-700 space-y-2">
          <button onclick="reservationIssueDocument('booking_quotation')" class="btn-secondary text-xs w-full">Generate Quotation</button>
          <button onclick="reservationIssueDocument('booking_confirmation')" class="btn-secondary text-xs w-full" ${['confirmed', 'checked_in', 'checked_out'].includes(r.status) ? '' : 'disabled title="Confirm the booking first"'}>Generate Confirmation</button>
        </div>
      </div>
    </div>

    ${canEdit ? `
    <div class="mt-4 bg-slate-800/40 border border-slate-700 rounded-xl p-4">
      <h5 class="text-xs font-bold uppercase tracking-wider text-slate-400 mb-2">Edit stay &amp; charges</h5>
      <div class="grid grid-cols-2 sm:grid-cols-3 gap-2">
        <div><label class="input-label">Check-in</label><input type="date" id="res-edit-in" value="${r.check_in_date}" class="input-field text-xs"></div>
        <div><label class="input-label">Check-out</label><input type="date" id="res-edit-out" value="${r.check_out_date}" class="input-field text-xs"></div>
        <div><label class="input-label">Rate / night</label><input type="number" id="res-edit-rate" value="${r.rate_per_night}" class="input-field text-xs"></div>
      </div>
      <button onclick="reservationEditDates()" class="btn-primary text-xs mt-3">Review &amp; Save Changes</button>
      <p class="text-[10px] text-slate-500 mt-1">If the total changes, you will see the old total, new total, difference and revised balance before saving.</p>
    </div>` : ''}

    <div class="mt-4 flex flex-wrap gap-2">
      ${!['checked_out', 'cancelled', 'no_show'].includes(r.status) && canGenerateBill() ? `<button onclick="generateBillWithoutCheckout('reservation','${r.id}')" class="px-3 py-2 bg-emerald-600/20 hover:bg-emerald-600 text-emerald-300 hover:text-white rounded-lg text-xs font-bold border border-emerald-500/30">Generate Bill</button>` : ''}
      <button onclick="downloadReservationBill('${r.id}')" class="btn-secondary text-xs">Bill PDF</button>
      <button onclick="whatsappReservationBill('${r.id}')" class="btn-secondary text-xs">WhatsApp Bill</button>
      ${!['checked_out', 'cancelled', 'no_show', 'checked_in'].includes(r.status) ? `<button onclick="extendReservation('${r.id}')" class="btn-secondary text-xs">Extend Booking</button>` : ''}
      ${['awaiting_advance', 'tentative', 'enquiry'].includes(r.status) ? `<button onclick="reservationConfirmBooking()" class="btn-primary text-xs">Confirm Booking</button>` : ''}
      ${['cancelled', 'no_show'].includes(r.status) ? `<button onclick="reservationReinstate()" class="btn-secondary text-xs">Reinstate Booking</button>` : ''}
      ${!['cancelled', 'checked_out', 'checked_in'].includes(r.status) ? `<button onclick="handleCancelReservation('${r.id}')" class="px-3 py-2 bg-rose-600/20 hover:bg-rose-600 text-rose-300 hover:text-white rounded-lg text-xs font-bold border border-rose-500/30">Cancel Booking</button>` : ''}
    </div>
  `;
}

async function reservationAddAdvance() {
  const amount = Number(document.getElementById('res-adv-amount').value);
  if (!amount || amount <= 0) return alert('Enter a valid advance amount');
  const key = crypto.randomUUID ? crypto.randomUUID() : String(Date.now());
  try {
    const res = await api(`/reservations/${managedReservationId}/advances`, {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: JSON.stringify({
        amount,
        payment_method: document.getElementById('res-adv-method').value,
        transaction_ref: document.getElementById('res-adv-ref').value,
        idempotency_key: key
      })
    });
    alert(res.duplicate ? 'This payment was already recorded.' : `Advance recorded. Receipt ${res.receipt.receipt_number}`);
    loadReservationsData();
    openReservationManage(managedReservationId);
  } catch (err) {
    alert(err.message);
  }
}

async function reservationConfirmBooking() {
  try {
    const res = await api(`/reservations/${managedReservationId}/confirm`, { method: 'POST', body: '{}' });
    alert(`Booking confirmed. ${res.confirmation_document ? 'Confirmation ' + res.confirmation_document.document_number : ''}`);
    loadReservationsData();
    openReservationManage(managedReservationId);
  } catch (err) {
    alert(err.message);
  }
}

async function reservationEditDates() {
  const payload = {
    check_in_date: document.getElementById('res-edit-in').value,
    check_out_date: document.getElementById('res-edit-out').value,
    rate_per_night: Number(document.getElementById('res-edit-rate').value)
  };
  try {
    const res = await api(`/reservations/${managedReservationId}`, { method: 'PATCH', body: JSON.stringify(payload) });
    alert(`Booking updated. Price difference: ${money(res.price_difference)}`);
    loadReservationsData();
    openReservationManage(managedReservationId);
  } catch (err) {
    if (err.data && err.data.requires_confirmation) {
      const s = err.data.change_summary;
      const proceed = confirm(
        `This change affects the booking total.\n\nOld total: ${money(s.old_total)}\n` +
        `New total: ${money(s.new_total)}\nDifference: ${money(s.difference)}\n` +
        `Advance received: ${money(s.advance_received)}\nRevised balance: ${money(s.revised_balance)}\n\nSave the change and issue a revised confirmation?`
      );
      if (!proceed) return;
      try {
        const res = await api(`/reservations/${managedReservationId}`, { method: 'PATCH', body: JSON.stringify({ ...payload, confirm_change: true }) });
        alert(`Booking updated. Price difference: ${money(res.price_difference)}`);
        loadReservationsData();
        openReservationManage(managedReservationId);
      } catch (innerErr) {
        alert(innerErr.message);
      }
    } else {
      alert(err.message);
    }
  }
}

async function reservationReinstate() {
  try {
    await api(`/reservations/${managedReservationId}/reinstate`, { method: 'POST', body: '{}' });
    alert('Booking reinstated');
    loadReservationsData();
    openReservationManage(managedReservationId);
  } catch (err) {
    alert(err.message);
  }
}

async function reservationIssueDocument(type) {
  try {
    const res = await api(`/reservations/${managedReservationId}/documents`, {
      method: 'POST',
      body: JSON.stringify({ document_type: type })
    });
    alert(`Issued ${res.document.document_number}`);
    openReservationManage(managedReservationId);
  } catch (err) {
    alert(err.message);
  }
}

async function viewBookingDocument(docId) {
  try {
    const res = await api(`/reservations/${managedReservationId}/documents/${docId}`);
    renderBookingDocument(res.document);
  } catch (err) {
    alert(err.message);
  }
}

function renderBookingDocument(doc) {
  const p = doc.payload || {};
  window.currentInvoicePdfPath = null;
  const pdfButton = document.getElementById('invoice-download-pdf');
  if (pdfButton) pdfButton.classList.add('hidden');
  document.getElementById('invoice-modal-title').textContent = p.document_label || 'Booking document';
  const rows = (p.payments || []).map(pay => `<tr><td class="py-1 px-2 font-mono">${pay.receipt_number}</td><td class="py-1 px-2">${pay.payment_method}</td><td class="py-1 px-2 text-right font-mono">${money(pay.amount)}</td></tr>`).join('');
  document.getElementById('invoice-printable-content').innerHTML = `
    <div class="pb-4 border-b border-slate-200">
      <div class="flex justify-between items-start">
        <div class="flex items-start gap-3">
          <img src="${p.property && p.property.logo_url ? p.property.logo_url : '/logo.png'}" alt="Hotel logo" class="h-12 w-auto object-contain">
          <div>
          <h2 class="text-xl font-black text-slate-900">${p.property ? p.property.name : 'Nexuzy PMS'}</h2>
          <p class="text-xs text-slate-600">${p.property ? [p.property.address, p.property.city, p.property.state].filter(Boolean).join(', ') : ''}</p>
          <p class="text-xs text-slate-600">${p.property ? p.property.phone + ' · ' + (p.property.email || '') : ''}</p>
          <p class="text-xs font-mono text-slate-800">GSTIN: ${p.property ? (p.property.gstin || 'Unregistered') : '—'}</p>
          </div>
        </div>
        <div class="text-right">
          <div class="inline-block px-3 py-1 bg-slate-100 border border-slate-300 text-slate-800 text-[11px] font-black uppercase tracking-wider rounded">${p.document_label || 'BOOKING DOCUMENT'}</div>
          <div class="mt-2 text-xs font-mono text-slate-700">${doc.document_number}</div>
          <div class="text-xs text-slate-500">Version ${doc.version} · ${String(doc.created_at).slice(0, 10)}</div>
        </div>
      </div>
    </div>
    <div class="grid grid-cols-2 gap-4 py-4 text-xs">
      <div>
        <div class="text-[10px] uppercase font-bold text-slate-500">Guest</div>
        <div class="text-slate-900 font-bold">${p.guest ? p.guest.name : ''}</div>
        <div class="text-slate-600">${p.guest ? (p.guest.phone || '') + ' ' + (p.guest.email || '') : ''}</div>
      </div>
      <div class="text-right">
        <div class="text-[10px] uppercase font-bold text-slate-500">Booking</div>
        <div class="font-mono text-slate-900">${p.booking ? p.booking.reference : ''}</div>
        <div class="text-slate-600">${p.booking ? p.booking.room_type : ''} ${p.booking && p.booking.room_number ? '(Room ' + p.booking.room_number + ')' : ''}</div>
        <div class="text-slate-600">${p.booking ? p.booking.check_in_date + ' ' + p.booking.check_out_date + ' · ' + p.booking.nights + ' night(s)' : ''}</div>
      </div>
    </div>
    <table class="w-full text-xs my-2 border-t border-slate-200">
      <thead><tr class="text-[10px] text-slate-500 uppercase bg-slate-50"><th class="py-2 px-2 text-left">Description</th><th class="py-2 px-2 text-right">Amount</th></tr></thead>
      <tbody class="divide-y divide-slate-100">
        <tr><td class="py-1.5 px-2">Room charges (${p.booking ? p.booking.nights : 0} nights × ${money(p.booking ? p.booking.rate_per_night : 0)})</td><td class="py-1.5 px-2 text-right font-mono">${money(p.price_summary ? p.price_summary.room_total : 0)}</td></tr>
        <tr><td class="py-1.5 px-2">Taxes</td><td class="py-1.5 px-2 text-right font-mono">${money(p.price_summary ? p.price_summary.taxes : 0)}</td></tr>
        <tr><td class="py-1.5 px-2 font-bold">Estimated total</td><td class="py-1.5 px-2 text-right font-mono font-bold">${money(p.price_summary ? p.price_summary.total_amount : 0)}</td></tr>
        <tr><td class="py-1.5 px-2">Advance received</td><td class="py-1.5 px-2 text-right font-mono text-emerald-700">${money(p.price_summary ? p.price_summary.advance_received : 0)}</td></tr>
        <tr><td class="py-1.5 px-2 font-bold">Balance due</td><td class="py-1.5 px-2 text-right font-mono font-bold">${money(p.price_summary ? p.price_summary.balance_due : 0)}</td></tr>
      </tbody>
    </table>
    ${rows ? `<div class="mt-2 text-xs"><div class="font-bold text-slate-600 uppercase text-[10px] mb-1">Advance receipts</div><table class="w-full"><tbody>${rows}</tbody></table></div>` : ''}
    <div class="mt-3 p-3 bg-slate-50 border border-slate-200 rounded text-[11px] text-slate-600">
      <strong>Cancellation / refund policy:</strong> ${p.cancellation_policy ? p.cancellation_policy.summary : 'As per property policy.'}
      ${p.cancellation_policy && p.cancellation_policy.advance_due_date ? `<br>Advance due: ${p.cancellation_policy.advance_due_date}` : ''}
    </div>
    <p class="mt-3 text-[10px] text-slate-500">${p.disclaimer || ''}</p>
    <div class="mt-6 pt-3 border-t border-slate-200 flex justify-between text-[11px] text-slate-500">
      <span>${p.contact ? 'Contact: ' + (p.contact.phone || '') + ' ' + (p.contact.email || '') : ''}</span>
      <span>Authorised signatory</span>
    </div>
    <p class="mt-3 text-center text-[10px] text-slate-400">Generated by Nexuzy PMS</p>
  `;
  document.getElementById('modal-invoice').classList.remove('hidden');
}

async function sendBookingDocument(docId) {
  try {
    const res = await api(`/reservations/${managedReservationId}/documents/${docId}/send`, { method: 'POST', body: '{}' });
    alert(res.message);
    openReservationManage(managedReservationId);
  } catch (err) {
    alert(err.message);
  }
}

// ---------- Generate Bill without checkout ----------
async function generateBillWithoutCheckout(scope, id, options = {}) {
  try {
    if (typeof canGenerateBill === 'function' && !canGenerateBill()) {
      alert('Generate Bill option is disabled in Settings.');
      return;
    }
    const res = await api('/bills/generate', { method: 'POST', body: JSON.stringify({ scope, id }) });
    renderGeneratedBill(res.bill);
    if (res.duplicate && !options.silent) alert(res.message);
    if (typeof loadReservationsData === 'function') loadReservationsData();
    if (typeof loadFrontDeskData === 'function') loadFrontDeskData();
    if (typeof loadGroupsData === 'function') loadGroupsData();
  } catch (err) {
    alert(err.message);
  }
}

function renderGeneratedBill(bill) {
  if (!bill) return;
  const e = escapeRef;
  const moneyText = value => `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const property = bill.property || {};
  const customer = bill.customer || {};
  const payments = bill.payments || [];
  const items = bill.items || [];
  const refunds = bill.refunds || [];
  window.currentGeneratedBill = bill;
  window.currentInvoicePdfPath = bill.id ? `/bills/${bill.id}/pdf` : null;
  const pdfButton = document.getElementById('invoice-download-pdf');
  if (pdfButton) pdfButton.classList.toggle('hidden', !window.currentInvoicePdfPath);
  document.getElementById('invoice-modal-title').textContent = bill.document_label || 'Guest Bill';
  const printable = document.getElementById('invoice-printable-content');
  printable.innerHTML = `
    <div class="flex flex-wrap justify-between items-start gap-3 pb-4 border-b border-slate-200">
      <div class="flex items-start gap-3">
        <img src="${e(property.logo_url || '/logo.png')}" alt="Hotel logo" class="h-14 w-auto object-contain">
        <div>
          <h2 class="text-xl font-black text-slate-900">${e(property.name || 'Hotel')}</h2>
          <p class="text-xs text-slate-600">${e([property.address, property.city, property.state].filter(Boolean).join(', '))}</p>
          <p class="text-xs text-slate-600">${e([property.phone, property.email].filter(Boolean).join(' · '))}</p>
          <p class="text-xs font-mono font-bold text-slate-800">GSTIN: ${e(property.gstin || 'Unregistered / Exempt')}</p>
        </div>
      </div>
      <div class="text-right">
        <div class="inline-block px-3 py-1 bg-indigo-50 border border-indigo-200 text-indigo-700 text-[11px] font-black uppercase tracking-wider rounded">${e(bill.document_label || 'Guest Bill')}</div>
        <div class="mt-2 text-xs font-mono text-slate-700">Invoice #: <strong>${e(bill.invoice_number)}</strong></div>
        <div class="text-xs font-mono text-slate-600">Date: ${e(bill.invoice_date || bill.date)}</div>
        <div class="text-[10px] text-emerald-700 font-semibold mt-1">Guest remains checked in until checkout</div>
      </div>
    </div>
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 py-3 border-b border-slate-200 text-xs">
      <div>
        <div class="text-[10px] font-bold uppercase tracking-wider text-slate-500">Billed to</div>
        <div class="text-sm font-bold text-slate-900 mt-0.5">${e(customer.name || 'Guest')}</div>
        ${customer.company ? `<div class="text-slate-600">${e(customer.company)}</div>` : ''}
        ${[customer.address, customer.city, customer.state].filter(Boolean).length ? `<div class="text-slate-600">${e([customer.address, customer.city, customer.state].filter(Boolean).join(', '))}</div>` : ''}
        ${customer.phone ? `<div class="text-slate-600">Phone: ${e(customer.phone)}</div>` : ''}
        ${customer.email ? `<div class="text-slate-600">Email: ${e(customer.email)}</div>` : ''}
        ${customer.gstin ? `<div class="font-mono text-slate-700">GSTIN: ${e(customer.gstin)}</div>` : ''}
      </div>
      <div class="text-xs text-slate-600 sm:text-right">
        ${bill.booking_reference ? `<div>Booking Ref: <strong class="font-mono text-slate-900">${e(bill.booking_reference)}</strong></div>` : ''}
        ${bill.folio_number ? `<div>Folio: <span class="font-mono text-slate-900">${e(bill.folio_number)}</span></div>` : ''}
        ${bill.room_number ? `<div>Room: <strong class="text-slate-900">${e(bill.room_number)}</strong></div>` : ''}
        ${bill.room_category ? `<div>Room Type / Group: <span class="text-slate-900">${e(bill.room_category)}</span></div>` : ''}
        ${bill.stay_dates ? `<div>Stay Dates: <strong class="text-slate-900">${e(bill.stay_dates)}</strong></div>` : ''}
        ${bill.guest_count ? `<div>Guests: ${e(bill.guest_count)}</div>` : ''}
        <div>Place of Supply: ${e(bill.place_of_supply || property.state || '—')}</div>
      </div>
    </div>
    <table class="w-full text-left text-xs my-4 divide-y divide-slate-200">
      <thead><tr class="text-[10px] text-slate-500 uppercase bg-slate-50"><th class="py-2 px-2">Description</th><th class="py-2 px-2">HSN/SAC</th><th class="py-2 px-2 text-right">Qty</th><th class="py-2 px-2 text-right">Rate</th><th class="py-2 px-2 text-right">GST %</th><th class="py-2 px-2 text-right">Tax</th><th class="py-2 px-2 text-right">Amount</th></tr></thead>
      <tbody class="divide-y divide-slate-100">
        ${items.length ? items.map(it => `<tr>
          <td class="py-2 px-2 text-slate-900">${e(it.description)}<div class="text-[9px] text-slate-400 uppercase">${e(String(it.department || '').replace(/_/g, ' '))}</div></td>
          <td class="py-2 px-2 font-mono text-slate-500">${e(it.hsn_sac)}</td>
          <td class="py-2 px-2 text-right font-mono">${e(it.quantity)}</td>
          <td class="py-2 px-2 text-right font-mono">${moneyText(it.unit_price)}</td>
          <td class="py-2 px-2 text-right font-mono">${e(it.tax_rate)}%</td>
          <td class="py-2 px-2 text-right font-mono">${moneyText(it.tax_amount)}</td>
          <td class="py-2 px-2 text-right font-mono font-bold">${moneyText(it.total_amount)}</td>
        </tr>`).join('') : '<tr><td colspan="7" class="py-4 text-center text-slate-500">No charges on this bill.</td></tr>'}
      </tbody>
    </table>
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <div class="text-xs p-3 bg-slate-50 rounded-lg border border-slate-200">
        <div class="font-bold text-slate-700 uppercase text-[10px] tracking-wider mb-2">GST Breakdown</div>
        ${(bill.tax_breakdown || []).length ? (bill.tax_breakdown || []).map(row => `<div class="flex justify-between text-[11px]"><span>${e(row.tax_rate)}% on ${moneyText(row.taxable_value)}</span><span class="font-mono">CGST ${moneyText(row.cgst)} · SGST ${moneyText(row.sgst)}</span></div>`).join('') : '<div class="text-[11px] text-slate-500">No taxable charges.</div>'}
        <div class="mt-2 pt-2 border-t border-slate-200 font-bold text-slate-800 uppercase text-[10px] tracking-wider">Payment History</div>
        ${payments.length ? payments.map(p => `<div class="flex justify-between text-[11px] py-0.5"><span>${e(p.receipt_number)} · ${e(String(p.payment_method || '').replace(/_/g, ' '))} · ${e(p.payment_type === 'advance_deposit' ? 'advance' : 'payment')}</span><span class="font-mono">${moneyText(p.amount)}</span></div>`).join('') : '<div class="text-[11px] text-slate-500">No payments recorded.</div>'}
        ${refunds.length ? refunds.map(r => `<div class="flex justify-between text-[11px] text-rose-700"><span>Refund ${e(r.receipt_number || '')}</span><span class="font-mono">-${moneyText(r.amount)}</span></div>`).join('') : ''}
      </div>
      <div class="space-y-1.5 text-xs text-right">
        ${Number(bill.room_rent || 0) > 0 ? `<div class="flex justify-between text-slate-600"><span>Room Rent</span><span class="font-mono">${moneyText(bill.room_rent)}</span></div>` : ''}
        ${Number(bill.discount || 0) > 0 ? `<div class="flex justify-between text-slate-600"><span>Discount</span><span class="font-mono">-${moneyText(bill.discount)}</span></div>` : ''}
        <div class="flex justify-between text-slate-600"><span>Taxable Value</span><span class="font-mono">${moneyText(bill.taxable_value)}</span></div>
        <div class="flex justify-between text-slate-600"><span>CGST</span><span class="font-mono">${moneyText(bill.cgst)}</span></div>
        <div class="flex justify-between text-slate-600"><span>SGST</span><span class="font-mono">${moneyText(bill.sgst)}</span></div>
        <div class="flex justify-between text-slate-900 font-bold border-t border-slate-200 pt-2 text-sm"><span>Grand Total</span><span class="font-mono text-indigo-700">${moneyText(bill.grand_total)}</span></div>
        ${Number(bill.advance_paid || 0) > 0 ? `<div class="flex justify-between text-slate-600"><span>Advance Received</span><span class="font-mono">${moneyText(bill.advance_paid)}</span></div>` : ''}
        <div class="flex justify-between text-slate-600"><span>Total Paid</span><span class="font-mono text-emerald-700">${moneyText(bill.paid_amount)}</span></div>
        <div class="flex justify-between text-slate-900 font-bold border-t border-slate-200 pt-1"><span>Outstanding</span><span class="font-mono ${Number(bill.balance_due || 0) > 0 ? 'text-amber-600' : 'text-slate-900'}">${moneyText(bill.balance_due)}</span></div>
        ${Number(bill.refund_due || 0) > 0 ? `<div class="flex justify-between text-amber-600"><span>Refund Due</span><span class="font-mono">${moneyText(bill.refund_due)}</span></div>` : ''}
      </div>
    </div>
    ${bill.disclaimer ? `<div class="mt-4 p-3 bg-slate-50 border border-slate-200 rounded text-[11px] text-slate-600">${e(bill.disclaimer)}</div>` : ''}
    ${property.bill_note ? `<div class="mt-2 p-3 bg-slate-50 border border-slate-200 rounded text-[11px] text-slate-700"><div class="font-bold uppercase text-[10px] text-slate-500">Note</div><div class="mt-1 whitespace-pre-line">${e(property.bill_note)}</div></div>` : ''}
    ${property.invoice_terms ? `<div class="mt-2 p-3 bg-slate-50 border border-slate-200 rounded text-[11px] text-slate-700"><div class="font-bold uppercase text-[10px] text-slate-500">Terms &amp; Conditions</div><div class="mt-1 whitespace-pre-line">${e(property.invoice_terms)}</div></div>` : ''}
    <div class="pt-6 mt-4 border-t border-slate-200 flex justify-between items-end text-[11px] text-slate-500">
      <div><p>Thank you for choosing ${e(property.name || 'our hotel')}.</p><p class="text-[10px]">Computer generated bill. Valid without physical signature.</p></div>
      <div class="text-right"><div class="border-b border-slate-400 w-40 mb-1"></div><div>Authorised Signatory</div></div>
    </div>
  `;
  const paymentPanel = document.getElementById('invoice-payment-panel');
  if (paymentPanel) {
    const due = Number(bill.balance_due || 0);
    const canPay = due > 0.004 && (bill.primary_folio_id || bill.reservation_id);
    if (due <= 0.004) {
      paymentPanel.classList.remove('hidden');
      paymentPanel.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-emerald-400 bg-emerald-50 px-4 py-3 text-emerald-900">
          <div>
            <div class="text-sm font-black">Bill clear — paid in full.</div>
            <div class="text-xs font-semibold text-emerald-700">Paid ${moneyText(bill.paid_amount)} of ${moneyText(bill.grand_total)}. Outstanding ${moneyText(0)}.</div>
          </div>
          <span class="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-black text-xs tracking-wider">PAID</span>
        </div>`;
    } else if (canPay) {
      paymentPanel.classList.remove('hidden');
      paymentPanel.innerHTML = `
        <div class="rounded-xl border-2 border-amber-400 bg-gradient-to-r from-amber-50 to-indigo-50 p-4 shadow-sm space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="flex items-center gap-3">
              <div class="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-amber-500 text-2xl font-black text-white shadow">₹</div>
              <div>
                <div class="text-base font-black text-slate-900">Collect Payment</div>
                <div class="text-xs font-semibold text-slate-600">Record payment now. The bill updates to paid or due. The guest stays checked in.</div>
              </div>
            </div>
            <div class="rounded-lg border border-amber-300 bg-white px-4 py-2 text-right shadow-sm">
              <div class="text-[10px] font-black uppercase tracking-wider text-amber-700">Outstanding</div>
              <div class="font-mono text-xl font-black text-amber-700">${moneyText(due)}</div>
            </div>
          </div>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label class="text-[11px] font-black uppercase tracking-wider text-slate-700">Amount</label>
              <input id="bill-payment-amount" type="number" min="0.01" step="0.01" max="${due}" value="${due}" class="mt-1 w-full rounded-lg border-2 border-amber-300 bg-white px-3 py-2.5 text-sm font-bold text-slate-900 focus:border-indigo-500 focus:outline-none">
            </div>
            <div>
              <label class="text-[11px] font-black uppercase tracking-wider text-slate-700">Payment Method</label>
              <select id="bill-payment-method" class="mt-1 w-full rounded-lg border-2 border-amber-300 bg-white px-3 py-2.5 text-sm font-bold text-slate-900 focus:border-indigo-500 focus:outline-none">
                <option value="cash">Cash</option>
                <option value="upi">UPI</option>
                <option value="card">Card</option>
                <option value="bank_transfer">Bank Transfer</option>
              </select>
            </div>
            <div>
              <label class="text-[11px] font-black uppercase tracking-wider text-slate-700">Transaction Ref</label>
              <input id="bill-payment-ref" type="text" placeholder="Optional" class="mt-1 w-full rounded-lg border-2 border-amber-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none">
            </div>
            <div class="flex items-end">
              <button id="bill-payment-submit" type="button" onclick="recordGeneratedBillPayment()" class="w-full rounded-lg bg-indigo-600 hover:bg-indigo-500 px-4 py-2.5 text-sm font-black text-white shadow ring-2 ring-indigo-300">Record Payment</button>
            </div>
          </div>
          <div class="text-[11px] font-semibold text-slate-600">Payment is saved to the open folio or booking advance ledger.</div>
        </div>`;
    } else {
      paymentPanel.classList.add('hidden');
      paymentPanel.innerHTML = '';
    }
  }
  const modal = document.getElementById('modal-invoice');
  if (modal) modal.scrollTop = 0;
  document.getElementById('modal-invoice').classList.remove('hidden');
}

async function recordGeneratedBillPayment() {
  const bill = window.currentGeneratedBill;
  if (!bill) return;
  const amountInput = document.getElementById('bill-payment-amount');
  const methodInput = document.getElementById('bill-payment-method');
  const refInput = document.getElementById('bill-payment-ref');
  const button = document.getElementById('bill-payment-submit');
  const amount = Number(amountInput ? amountInput.value : 0);
  const method = methodInput ? methodInput.value : 'cash';
  const ref = refInput ? refInput.value.trim() : '';
  const due = Number(bill.balance_due || 0);
  if (!(amount > 0)) { alert('Enter a valid payment amount.'); return; }
  if (amount > due + 0.004) { alert(`Payment cannot be more than the outstanding balance of ₹${due.toFixed(2)}.`); return; }
  const key = 'bill-pay-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
  if (button) { button.disabled = true; button.textContent = 'Recording...'; }
  try {
    let res;
    if (bill.primary_folio_id) {
      res = await api(`/folios/${bill.primary_folio_id}/payments`, {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        body: JSON.stringify({ amount, payment_method: method, transaction_ref: ref || null, idempotency_key: key })
      });
    } else if (bill.reservation_id) {
      res = await api(`/reservations/${bill.reservation_id}/advances`, {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        body: JSON.stringify({ amount, payment_method: method, transaction_ref: ref || null, idempotency_key: key })
      });
    } else {
      throw new Error('No open folio or booking found to record this payment.');
    }
    const scope = bill.scope_type || (bill.primary_folio_id ? 'folio' : 'reservation');
    const id = bill.scope_id || bill.primary_folio_id || bill.reservation_id;
    await generateBillWithoutCheckout(scope, id, { silent: true });
    alert(res && res.duplicate ? 'This payment was already recorded. The bill is unchanged.' : 'Payment recorded. Bill updated.');
  } catch (err) {
    alert(err.message);
    if (button) { button.disabled = false; button.textContent = 'Record Payment'; }
  }
}

// ---------- Checkout bill ----------
function checkoutToday() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

async function openCheckoutPreview(stayId, checkoutDate, resetDate = false, billingMode = null) {
  try {
    const prior = checkoutPreviewState && checkoutPreviewState.stayId === stayId && !resetDate
      ? checkoutPreviewState
      : null;
    const date = checkoutDate !== undefined ? checkoutDate : (prior ? prior.checkoutDate : null);
    const rawMode = billingMode || (prior && prior.billingMode) || 'with_gst';
    const mode = rawMode === 'without_gst' ? 'without_gst' : (rawMode === 'including_gst' ? 'including_gst' : 'with_gst');
    const params = new URLSearchParams();
    if (date) params.set('checkout_date', date);
    params.set('gst_mode', mode);
    const res = await api(`/stays/${stayId}/checkout-preview?${params.toString()}`);
    checkoutPreviewState = {
      ...(prior || {}), stayId, checkoutDate: date || null,
      billingMode: (res.preview && res.preview.billing_mode) || mode,
      preview: res.preview
    };
    renderCheckoutPreview(res.preview);
    openModal('modal-checkout');
  } catch (err) {
    alert(err.message);
  }
}

function changeCheckoutBillingMode(mode) {
  if (!checkoutPreviewState) return;
  openCheckoutPreview(checkoutPreviewState.stayId, checkoutPreviewState.checkoutDate, false, mode);
}

function applyCheckoutDate() {
  if (!checkoutPreviewState) return;
  const input = document.getElementById('checkout-early-date');
  const value = input ? input.value : '';
  if (!value) return alert('Choose the date the guest is leaving.');
  openCheckoutPreview(checkoutPreviewState.stayId, value);
}

function clearCheckoutDate() {
  if (!checkoutPreviewState) return;
  openCheckoutPreview(checkoutPreviewState.stayId, null, true);
}

function checkoutBillingAttr(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function checkoutBillingPayload() {
  const get = id => { const el = document.getElementById(id); return el ? el.value.trim() : ''; };
  const out = { billing_mode: (checkoutPreviewState && checkoutPreviewState.billingMode) || 'with_gst' };
  const map = { 'checkout-gstin': 'gstin' };
  for (const [id, key] of Object.entries(map)) { const v = get(id); if (v) out[key] = v; }
  return out;
}
function renderCheckoutPreview(preview) {
  const t = preview.totals;
  const withoutGstEnabled = preview.without_gst_enabled !== false && !(preview.property && preview.property.without_gst_billing_enabled === false);
  const billingMode = preview.billing_mode === 'without_gst' ? 'without_gst' : (preview.billing_mode === 'including_gst' ? 'including_gst' : 'with_gst');
  const withoutGst = billingMode === 'without_gst';
  const includingGst = billingMode === 'including_gst';
  const guest = (preview.stay && preview.stay.guest) || {};
  const billingGuest = { gstin: guest.gstin || '', name: guest.company || guest.name || '', address: guest.address || '', city: guest.city || '', state: guest.state || '', email: guest.email || '' };
  const container = document.getElementById('checkout-preview-content');
  const entries = (preview.entries || []).filter(e => !(e.department === 'discount' && !Number(e.is_transferred)));
  const posted = preview.restaurant.posted_to_room || [];
  const separate = preview.restaurant.paid_separately || [];

  container.innerHTML = `
    <div class="flex flex-wrap justify-between gap-3 pb-3 border-b border-slate-800">
      <div>
        <div class="flex items-center gap-2">
          <h4 class="text-base font-black text-white">Room ${preview.stay.room_number} · ${preview.stay.guest.name}</h4>
          <span class="px-2 py-0.5 rounded text-[10px] font-bold uppercase ${preview.bill_confirmed ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/20 text-amber-300'}">${preview.bill_confirmed ? 'Bill confirmed' : 'Awaiting bill confirmation'}</span>
        </div>
        <p class="text-xs text-slate-400 mt-1">${preview.stay.room_type_name} · ${String(preview.stay.check_in_time).slice(0, 16)} ${preview.stay.expected_check_out} · ${preview.stay.billable_nights || preview.stay.nights} night(s)${preview.stay.early_checkout ? ` <span class="text-amber-300">(early check-out, booked ${preview.stay.nights})</span>` : ''}</p>
        ${preview.stay.booking_reference ? `<p class="text-[11px] text-slate-500 font-mono mt-0.5">Booking ${preview.stay.booking_reference}</p>` : ''}
      </div>
      <div class="text-right">
        <div class="text-[10px] text-slate-500 uppercase font-bold">${t.balance_due > 0 ? 'Balance due' : (t.refund_due > 0 ? 'Refund due' : 'Settled')}</div>
        <div class="text-2xl font-mono font-black ${t.balance_due > 0 ? 'text-rose-400' : (t.refund_due > 0 ? 'text-amber-400' : 'text-emerald-400')}">${money(t.balance_due > 0 ? t.balance_due : t.refund_due)}</div>
      </div>
    </div>

    <div class="mt-3 p-3 bg-slate-800/50 border border-slate-700 rounded-lg space-y-2">
      <div class="text-[10px] font-bold uppercase tracking-wider text-indigo-300">Bill type</div>
      <div class="flex flex-wrap gap-3 text-[11px] text-slate-200">
        <label class="flex items-center gap-2 cursor-pointer"><input type="radio" name="checkout-billing-mode" value="with_gst" ${billingMode === 'with_gst' ? 'checked' : ''} onchange="changeCheckoutBillingMode('with_gst')" class="accent-indigo-500"> <span><b>With GST</b> (default)</span></label>
        <label class="flex items-center gap-2 cursor-pointer"><input type="radio" name="checkout-billing-mode" value="including_gst" ${includingGst ? 'checked' : ''} onchange="changeCheckoutBillingMode('including_gst')" class="accent-indigo-500"> <span><b>Including GST</b> (room price already includes GST)</span></label>
        ${withoutGstEnabled ? `<label class="flex items-center gap-2 cursor-pointer"><input type="radio" name="checkout-billing-mode" value="without_gst" ${withoutGst ? 'checked' : ''} onchange="changeCheckoutBillingMode('without_gst')" class="accent-indigo-500"> <span><b>Without GST</b> (no GST, CGST or SGST)</span></label>` : ''}
      </div>
      <p class="text-[10px] text-slate-500">With GST is selected by default on every checkout. Including GST treats the room price as GST-inclusive and shows the included CGST/SGST without adding it on top. Choose Without GST only when the hotel wants a bill with no GST.</p>
    </div>

    ${withoutGst ? `<div class="mt-3 p-2.5 bg-amber-500/10 border border-amber-500/30 rounded-lg text-[11px] text-amber-200"><b>Without GST bill selected.</b> No GST, CGST or SGST is added. The payable amount is the net room rent and other charges only.</div>` : ''}
    ${includingGst ? `<div class="mt-3 p-2.5 bg-indigo-500/10 border border-indigo-500/30 rounded-lg text-[11px] text-indigo-200"><b>Including GST bill selected.</b> The room price already includes GST. CGST and SGST are shown as included in the room price and are not added on top of the bill.</div>` : ''}

    <div class="mt-3 p-3 bg-slate-800/50 border border-slate-700 rounded-lg flex flex-wrap items-end gap-2">
      <div class="min-w-[200px] flex-1">
        <div class="text-[10px] font-bold uppercase tracking-wider text-amber-300">Early check-out adjustment</div>
        <div class="text-[10px] text-slate-500">Leaving before ${preview.stay.expected_check_out}? Bill only the nights stayed.</div>
      </div>
      <input type="date" id="checkout-early-date" value="${preview.checkout_date || (checkoutToday() < preview.stay.expected_check_out ? checkoutToday() : '')}" min="${String(preview.stay.check_in_time).slice(0, 10)}" max="${preview.stay.expected_check_out}" class="input-field text-xs w-40">
      <button onclick="applyCheckoutDate()" class="btn-secondary text-xs">Apply date</button>
      <button onclick="clearCheckoutDate()" class="btn-secondary text-xs">Full stay (${preview.stay.nights} night(s))</button>
    </div>

    ${t.balance_due > 0 ? `<div class="mt-3 p-2.5 bg-rose-500/10 border border-rose-500/30 rounded-lg text-[11px] text-rose-300">Unpaid balance must be settled before checkout, unless an authorised credit policy applies.</div>` : ''}
    ${t.refund_due > 0 ? `<div class="mt-3 p-2.5 bg-amber-500/10 border border-amber-500/30 rounded-lg text-[11px] text-amber-300">Guest is owed ${money(t.refund_due)}. Process the refund or acknowledge it before checkout.</div>` : ''}

    <div class="mt-4">
      <h5 class="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">Folio charges</h5>
      <div class="overflow-x-auto rounded-lg border border-slate-800">
        <table class="w-full text-[11px] text-slate-300">
          <thead class="bg-slate-800/70 text-slate-400 uppercase text-[10px]"><tr><th class="px-2 py-2 text-left">Date</th><th class="px-2 py-2 text-left">Source</th><th class="px-2 py-2 text-left">Description</th><th class="px-2 py-2 text-right">Tax</th><th class="px-2 py-2 text-right">Amount</th></tr></thead>
          <tbody class="divide-y divide-slate-800">
            ${entries.length ? entries.map(e => `<tr>
              <td class="px-2 py-1.5 font-mono text-slate-500">${e.date || 'Pending'}</td>
              <td class="px-2 py-1.5 uppercase text-[9px] font-bold ${e.reference_type === 'restaurant_order' ? 'text-indigo-300' : 'text-slate-400'}">${e.department.replace(/_/g, ' ')}${e.pending ? ' · not yet posted' : ''}</td>
              <td class="px-2 py-1.5 text-white">${e.description}</td>
              <td class="px-2 py-1.5 text-right font-mono">${money(e.tax_amount)}</td>
              <td class="px-2 py-1.5 text-right font-mono font-bold">${money(e.total_amount)}</td>
            </tr>`).join('') : '<tr><td colspan="5" class="text-center py-4 text-slate-500">No charges posted</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>

    <div class="grid grid-cols-1 md:grid-cols-2 gap-3 mt-4">
      <div class="p-3 bg-slate-800/50 border border-slate-700 rounded-lg">
        <h5 class="text-[10px] font-bold uppercase text-emerald-300 mb-1.5">Restaurant posted to room (payable here)</h5>
        ${posted.length ? posted.map(o => `<div class="py-1 border-b border-slate-700/50 last:border-0">
          <div class="flex justify-between text-[11px]">
            <span><span class="font-mono text-white">${o.order_number}</span> <span class="text-slate-500">· ${o.order_type.replace(/_/g, ' ')}</span></span>
            <span class="font-mono text-emerald-300">${money(o.folio_charge)}</span>
          </div>
          ${(o.items || []).map(it => `<div class="flex justify-between text-[10px] text-slate-400 pl-2">
            <span>${Number(it.quantity) || 1} × ${it.item_name}</span><span class="font-mono">${money(it.total_amount)}</span></div>`).join('')}
        </div>`).join('') : '<div class="text-[11px] text-slate-500">None</div>'}
      </div>
      <div class="p-3 bg-slate-800/50 border border-slate-700 rounded-lg">
        <h5 class="text-[10px] font-bold uppercase text-slate-400 mb-1.5">Paid separately in outlet (not payable here)</h5>
        ${separate.length ? separate.map(o => `<div class="flex justify-between text-[11px] py-1 border-b border-slate-700/50 last:border-0">
          <span><span class="font-mono text-slate-300">${o.bill_number || o.order_number}</span> <span class="text-slate-500">· ${o.settlement_method || ''}</span></span>
          <span class="font-mono text-slate-400">${money(o.total_amount)}</span></div>`).join('') : '<div class="text-[11px] text-slate-500">None</div>'}
        <p class="text-[9px] text-slate-500 mt-2">Informational only. These bills were already settled and are excluded from the hotel checkout amount.</p>
      </div>
    </div>

    <div class="mt-4 p-4 bg-slate-800/60 border border-slate-700 rounded-xl grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
      <div><div class="text-slate-500">Room charges</div><div class="font-mono text-white">${money(t.room_charges)}</div></div>
      <div><div class="text-slate-500">Discount</div><div class="font-mono text-white">${money(-Math.abs(Number(t.discount_total || 0)))}</div></div>
      <div><div class="text-slate-500">Restaurant charges</div><div class="font-mono text-white">${money(t.restaurant_charges || 0)}</div></div>
      <div><div class="text-slate-500">Local tax (non-GST)</div><div class="font-mono text-white">${money(t.local_tax || 0)}</div></div>
      <div><div class="text-slate-500">Other charges</div><div class="font-mono text-white">${money(t.other_charges)}</div></div>
      <div><div class="text-slate-500">Room GST</div><div class="font-mono text-white">${money(t.room_tax || 0)}</div></div>
      <div><div class="text-slate-500">Restaurant GST</div><div class="font-mono text-white">${money(t.restaurant_tax || 0)}</div></div>
      <div><div class="text-slate-500">Total tax</div><div class="font-mono text-white">${money(t.total_tax)}</div></div>
      <div><div class="text-slate-500">Gross charges</div><div class="font-mono font-bold text-white">${money(t.gross_charges)}</div></div>
      <div><div class="text-slate-500">Advance + payments</div><div class="font-mono text-emerald-400">${money(t.total_payments)}</div></div>
      <div><div class="text-slate-500">Refunds</div><div class="font-mono text-rose-300">${money(t.total_refunds)}</div></div>
      <div><div class="text-slate-500">Final balance</div><div class="font-mono font-black text-white">${money(t.balance)}</div></div>
    </div>

    ${t.rounding_preview && t.rounding_preview.enabled && t.rounding_preview.adjustment ? `<div class="mt-2 text-[11px] text-indigo-300">Rounding enabled: payable ${money(t.rounding_preview.rounded_payable)} (adjustment ${money(t.rounding_preview.adjustment)})</div>` : ''}

    <div class="mt-3 p-3 bg-slate-800/50 border border-slate-700 rounded-lg">
      <div class="text-[10px] font-bold uppercase tracking-wider text-indigo-300">Discount on room rent (optional)</div>
      <p class="text-[10px] text-slate-500 mt-0.5">The discount prints as one Discount line after the room total and before tax on the checkout bill and final tax invoice. It applies to room rent only.</p>
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-2 items-end">
        <div><label class="input-label">Amount (₹)</label><input type="number" id="checkout-discount-amount" min="0" step="0.01" placeholder="0" class="input-field text-xs py-1.5"></div>
        <div><label class="input-label">or Percent (%)</label><input type="number" id="checkout-discount-percent" min="0" max="100" step="0.01" placeholder="0" class="input-field text-xs py-1.5"></div>
        <div><label class="input-label">Reason</label><input type="text" id="checkout-discount-reason" maxlength="200" placeholder="e.g. Manager approval" class="input-field text-xs py-1.5"></div>
        <div><button type="button" onclick="applyCheckoutDiscount()" class="btn-secondary text-xs w-full">Apply Discount</button></div>
      </div>
    </div>

    ${t.balance_due > 0.004 ? `<div class="mt-4 p-4 bg-indigo-500/10 border border-indigo-500/30 rounded-xl">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div class="text-[10px] uppercase font-bold text-indigo-300">Total payable (calculated by PMS)</div>
          <div class="text-2xl font-mono font-black text-white">${money(t.rounding_preview && t.rounding_preview.enabled ? t.rounding_preview.rounded_payable : t.balance_due)}</div>
          <div class="text-[10px] text-slate-400">Collect the full balance. The amount is not editable here; use Record Payment for an approved partial payment.</div>
        </div>
        <div class="flex flex-wrap gap-2">
          <button onclick="collectAndCheckout('cash')" class="px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold">Cash &amp; Checkout</button>
          <button onclick="collectAndCheckout('upi')" class="px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold">UPI &amp; Checkout</button>
          <button onclick="collectAndCheckout('card')" class="px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold">Card &amp; Checkout</button>
        </div>
      </div>
    </div>` : ''}

    <div class="mt-3 p-3 bg-slate-800/50 border border-slate-700 rounded-lg">
      <div class="text-[10px] font-bold uppercase tracking-wider text-indigo-300">Guest GST Information (optional)</div>
      <p class="text-[10px] text-slate-500 mt-0.5">Enter only the GSTIN if needed. Name, address and place of supply come from the guest and hotel details already on the bill. Leave blank to checkout without GSTIN.</p>
      <div class="max-w-xs mt-2">
        <label class="input-label">Guest GSTIN</label><input id="checkout-gstin" maxlength="20" value="${checkoutBillingAttr(billingGuest.gstin)}" class="input-field text-xs py-1.5 font-mono" placeholder="Optional GSTIN, e.g. 27AAPFU0939F1ZV">
      </div>
    </div>

    <div class="mt-3 p-3 bg-slate-900/60 border border-slate-700 rounded-lg text-[10px] text-slate-400">
      <div class="font-bold uppercase tracking-wider text-slate-300 mb-1">${withoutGst ? 'Without GST bill' : (includingGst ? 'Including GST bill' : 'GST compliance')}</div>
      ${withoutGst ? `<div class="text-amber-200">This bill is issued without GST. No GST, CGST or SGST is added. Local tax (if enabled) is a separate non-GST levy.</div>` : `
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-1">
        <div>Hotel GSTIN: <span class="font-mono text-white">${preview.property && preview.property.gstin ? preview.property.gstin : 'Not configured'}</span></div>
        <div>Place of supply: <span class="text-white">${preview.property && preview.property.state ? preview.property.state : 'Not configured'}</span></div>
        <div>Tax type: <span class="text-white">CGST + SGST (intra-state) · Reverse charge: No</span></div>
      </div>
      ${!(preview.property && preview.property.gstin) ? '<div class="mt-1 text-amber-300">Add the hotel GSTIN in Settings before issuing a tax invoice.</div>' : ''}
      <div class="mt-2 pt-2 border-t border-slate-700">Local tax is a separate government levy and is not GST. GST is calculated only on applicable room and restaurant charges.</div>
      ${(preview.tax_breakdown || []).map(x => `${x.tax_rate}% GST: taxable ${money(x.taxable_value)} · tax ${money(x.tax_amount)} (CGST ${money(x.cgst)} + SGST ${money(x.sgst)})`).join('<br>')}`}
    </div>

    ${preview.existing_invoice ? `<div class="mt-3 p-2.5 bg-emerald-500/10 border border-emerald-500/30 rounded-lg text-[11px] text-emerald-300">Final invoice already issued: <span class="font-mono font-bold">${preview.existing_invoice.invoice_number}</span></div>` : ''}

    <div class="mt-4 flex flex-wrap gap-2">
      ${!preview.bill_confirmed ? `<button onclick="confirmCheckoutBill()" class="btn-primary text-xs">Confirm Bill Preview</button>` : `<span class="px-3 py-2 bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 rounded-lg text-xs font-bold">Bill confirmed by staff</span>`}
      <button onclick="openAddChargeModal('${preview.folio.id}')" class="btn-secondary text-xs">Add Laundry / Room Service</button>
      <button onclick="openAddPaymentModal('${preview.folio.id}')" class="btn-secondary text-xs">Partial / Advance Payment</button>
      <button onclick="whatsappStayBillPdf('${preview.stay.id}', '${preview.folio.id}', ${Boolean(preview.existing_invoice)})" class="btn-secondary text-xs">WhatsApp PDF Bill</button>
      <button onclick="whatsappStayBill('${preview.stay.id}')" class="btn-secondary text-xs">WhatsApp text only</button>
      ${preview.bill_confirmed ? `<button onclick="generateCheckoutInvoice()" class="btn-secondary text-xs">${preview.existing_invoice ? 'View Final Invoice' : 'Generate Final Invoice'}</button>` : ''}
      <button onclick="completeCheckout()" class="px-3 py-2 bg-rose-600 hover:bg-rose-500 text-white rounded-lg text-xs font-bold">Complete Checkout</button>
    </div>
  `;
}

async function applyCheckoutDiscount() {
  if (!checkoutPreviewState) return;
  const amount = Number((document.getElementById('checkout-discount-amount') || {}).value) || 0;
  const percent = Number((document.getElementById('checkout-discount-percent') || {}).value) || 0;
  const reason = ((document.getElementById('checkout-discount-reason') || {}).value || '').trim();
  if (!(amount > 0) && !(percent > 0)) return alert('Enter a discount amount or percentage.');
  try {
    const res = await api(`/stays/${checkoutPreviewState.stayId}/discount`, {
      method: 'POST',
      body: JSON.stringify({
        amount,
        percent,
        reason,
        checkout_date: checkoutPreviewState.checkoutDate || null,
        billing_mode: checkoutPreviewState.billingMode || 'with_gst'
      })
    });
    alert(res.message);
    if (res.preview) {
      checkoutPreviewState.preview = res.preview;
      renderCheckoutPreview(res.preview);
    } else {
      await openCheckoutPreview(checkoutPreviewState.stayId);
    }
  } catch (err) {
    alert(err.message);
  }
}

async function confirmCheckoutBill() {
  if (!checkoutPreviewState) return;
  try {
    await api(`/stays/${checkoutPreviewState.stayId}/checkout-preview/confirm`, {
      method: 'POST',
      body: JSON.stringify({ checkout_date: checkoutPreviewState.checkoutDate || null, ...checkoutBillingPayload() })
    });
    alert('Bill preview confirmed and snapshotted. Collect any balance, then generate the final invoice.');
    await openCheckoutPreview(checkoutPreviewState.stayId);
  } catch (err) {
    alert(err.message);
  }
}

async function generateCheckoutInvoice() {
  if (!checkoutPreviewState) return;
  try {
    const res = await api(`/stays/${checkoutPreviewState.stayId}/invoice`, {
      method: 'POST',
      body: JSON.stringify({ checkout_date: checkoutPreviewState.checkoutDate || null, ...checkoutBillingPayload() })
    });
    if (res.duplicate) alert(`Invoice ${res.invoice.invoice_number} already exists. Showing the issued invoice.`);
    showInvoiceDocument(res.invoice);
    await openCheckoutPreview(checkoutPreviewState.stayId);
  } catch (err) {
    if (err.data && err.data.requires_bill_confirmation) {
      alert('Confirm the bill preview before generating the final invoice.');
    } else {
      alert(err.message);
    }
  }
}

function showRetainedReservationAfterCheckout() {
  // A checked-out Without GST booking stays in Reservations for 20 minutes.
  // Leave the Checked In filter so the just-checked-out row does not look
  // like it vanished immediately while GST and Folio still show it.
  if (typeof reservationSourceTab !== 'undefined' && reservationSourceTab !== 'all' && typeof setReservationSourceTab === 'function') {
    setReservationSourceTab('all');
  }
  if (typeof setReservationStatusTab === 'function') {
    setReservationStatusTab('all');
  } else if (typeof loadReservationsData === 'function') {
    loadReservationsData();
  }
}

async function collectAndCheckout(method) {
  if (!checkoutPreviewState) return;
  const preview = checkoutPreviewState.preview;
  if (!preview.bill_confirmed && !confirm('The bill preview is not confirmed yet. Confirm it automatically and collect payment now?')) return;
  let refundAcknowledged = false;
  if (Number(preview.totals.refund_due) > 0.004) {
    refundAcknowledged = confirm(`Guest is owed ${money(preview.totals.refund_due)}. Acknowledge the refund and check out?`);
    if (!refundAcknowledged) return;
  }
  const payable = preview.totals.rounding_preview && preview.totals.rounding_preview.enabled
    ? preview.totals.rounding_preview.rounded_payable
    : preview.totals.balance_due;
  const billType = preview.billing_mode === 'without_gst'
    ? 'a WITHOUT GST bill'
    : (preview.billing_mode === 'including_gst' ? 'an INCLUDING GST tax invoice' : 'a GST tax invoice');
  if (!confirm(`Collect ${money(payable)} by ${method.toUpperCase()} for Room ${preview.stay.room_number} and complete checkout? This issues ${billType} and revokes the guest session.`)) return;

  checkoutPreviewState.idempotencyKey = checkoutPreviewState.idempotencyKey ||
    `checkout-${preview.stay.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    const res = await api(`/stays/${preview.stay.id}/checkout-payment`, {
      method: 'POST',
      headers: { 'Idempotency-Key': checkoutPreviewState.idempotencyKey },
      body: JSON.stringify({
        payment_method: method,
        refund_acknowledged: refundAcknowledged,
        checkout_date: checkoutPreviewState.checkoutDate || null,
        ...checkoutBillingPayload()
      })
    });
    const invoiceNumber = res.invoice ? res.invoice.invoice_number : '';
    alert(`Room ${preview.stay.room_number} checked out.\nAmount collected: ${money(res.amount_collected)}\nReceipt: ${res.payment ? res.payment.receipt_number : '—'}\nInvoice: ${invoiceNumber || '—'}\nHousekeeping notified and guest QR session revoked.`);
    if (res.invoice) showInvoiceDocument(res.invoice);
    closeModal('modal-checkout');
    checkoutPreviewState = null;
    loadFrontDeskData();
    loadDashboardData();
    showRetainedReservationAfterCheckout();
  } catch (err) {
    alert(err.message);
  }
}

async function completeCheckout() {
  if (!checkoutPreviewState) return;
  const preview = checkoutPreviewState.preview;
  if (!preview.bill_confirmed) {
    return alert('Confirm the checkout bill before completing checkout.');
  }
  if (preview.totals.balance_due > 0.004) {
    return alert(`Settle the outstanding balance of ${money(preview.totals.balance_due)} before checkout.`);
  }
  let refundAcknowledged = false;
  if (preview.totals.refund_due > 0.004) {
    refundAcknowledged = confirm(`Guest is owed ${money(preview.totals.refund_due)}. Acknowledge this refund and complete checkout?`);
    if (!refundAcknowledged) return;
  }
  if (!confirm(`Complete checkout for Room ${preview.stay.room_number}? This closes the folio and sends the room to housekeeping.`)) return;

  try {
    const res = await api(`/stays/${checkoutPreviewState.stayId}/check-out`, {
      method: 'POST',
      body: JSON.stringify({
        refund_acknowledged: refundAcknowledged,
        checkout_date: checkoutPreviewState.checkoutDate || null,
        ...checkoutBillingPayload()
      })
    });
    alert(`Room ${preview.stay.room_number} checked out.${res.invoice ? '\nInvoice ' + res.invoice.invoice_number : ''}\nHousekeeping notified.`);
    closeModal('modal-checkout');
    checkoutPreviewState = null;
    loadFrontDeskData();
    loadDashboardData();
    showRetainedReservationAfterCheckout();
  } catch (err) {
    alert(err.message);
  }
}

// ---------- Settings: LAN, health, version ----------
async function loadNetworkSettings() {
  try {
    const status = await api('/network/status', { timeoutMs: 8000 });
    lanStatusCache = status;
    document.getElementById('lan-enabled').checked = Boolean(status.enabled);
    document.getElementById('lan-port').value = status.staff_port || status.port;
    const setValue = (id, value) => { const el = document.getElementById(id); if (el) el.value = value == null ? '' : value; };
    setValue('lan-staff-hostname', status.staff_hostname);
    setValue('lan-guest-hostname', status.guest_hostname);
    setValue('lan-local-domain', status.local_domain);
    setValue('lan-guest-port', status.guest_port);
    setValue('lan-dns-ip', status.dns_server_ip);
    // Show the address that works on any router first; the hostname only works
    // on devices that use the built-in DNS server. The address is chosen
    // automatically from the live hotel network (Wi-Fi or Ethernet).
    const staffUrl = status.staff_lan_url || status.staff_url || `http://${status.staff_hostname}:${status.staff_port || status.port}`;
    document.getElementById('lan-staff-url').textContent = staffUrl;
    const guestPort = status.guest_port_live || status.guest_port;
    document.getElementById('lan-guest-url').textContent = status.guest_lan_url
      || status.guest_url
      || `http://${status.guest_hostname}:${guestPort} (guest service starting)`;
    // Offer one option per private adapter so the desk can copy or show the
    // URL and QR for the network each phone is connected to.
    const urlSelect = document.getElementById('lan-url');
    const primaryAddress = status.primary_address || '';
    const staffScheme = (status.https_active === true || status.security_mode === 'https') ? 'https' : 'http';
    const staffPort = status.staff_port || status.port;
    const adapterUrls = (status.addresses || []).map(item => ({
      address: item.address,
      interface: item.interface,
      has_gateway: item.has_gateway !== false,
      url: `${staffScheme}://${item.address}:${staffPort}`
    }));
    if (adapterUrls.length) {
      const ordered = adapterUrls.slice().sort((a, b) => Number(b.address === primaryAddress) - Number(a.address === primaryAddress));
      urlSelect.innerHTML = ordered.map(item => `<option value="${lanEscape(item.url)}" data-address="${lanEscape(item.address)}" ${item.address === primaryAddress ? 'selected' : ''}>${lanEscape(item.url)}${item.has_gateway ? '' : ' (second router)'}</option>`).join('');
    } else {
      const hotelUrl = status.lan_url || status.local_url || '';
      urlSelect.innerHTML = hotelUrl
        ? `<option value="${lanEscape(hotelUrl)}" data-address="" selected>${lanEscape(hotelUrl)}</option>`
        : '<option value="">No private LAN address found</option>';
    }
    const interfaceSelect = document.getElementById('lan-interface');
    if (interfaceSelect) {
      const adapters = status.addresses || [];
      interfaceSelect.innerHTML = adapters.length
        ? adapters.map(item => `<option value="${item.address}" data-interface="${item.interface}" ${item.address === status.primary_address ? 'selected' : ''}>${item.interface} — ${item.address}${item.has_gateway === false ? ' (second router, reachable on that cable)' : ''}</option>`).join('')
        : '<option value="">No private Wi-Fi/Ethernet address detected</option>';
    }
    document.getElementById('lan-hostname').textContent = status.host_name;
    document.getElementById('lan-address').textContent = status.addresses.length ? status.addresses.map(a => a.address).join(', ') : 'No private LAN address';
    document.getElementById('lan-current-port').textContent = status.port;
    document.getElementById('lan-active-sessions').textContent = status.active_sessions;
    const badge = document.getElementById('lan-mode-badge');
    badge.textContent = status.enabled ? 'LAN sharing ON' : 'Local only';
    badge.className = `px-2.5 py-1 rounded-lg text-[11px] font-bold border ${status.enabled ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' : 'bg-slate-800 text-slate-300 border-slate-700'}`;
    const security = document.getElementById('lan-security-badge');
    const secure = status.https_active === true || status.security_mode === 'https';
    security.textContent = secure ? 'HTTPS · encrypted' : 'HTTP demo · not encrypted';
    security.className = `text-[10px] font-bold px-2 py-0.5 rounded ${secure ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/20 text-amber-300'}`;
    const httpsStatus = document.getElementById('lan-https-status');
    if (httpsStatus) {
      const certificate = status.https_certificate || {};
      const names = Array.isArray(certificate.names) ? certificate.names.slice(0, 3).join(', ') : '';
      httpsStatus.textContent = secure
        ? `Encrypted with a self-signed certificate${names ? ` for ${names}` : ''}. Each staff device shows a warning once until it is trusted.`
        : (status.https_error
          ? `HTTPS could not start: ${status.https_error}`
          : 'Staff passwords and guest data travel in clear text on the hotel Wi-Fi.');
    }
    const httpsButton = document.getElementById('lan-https-btn');
    if (httpsButton) {
      httpsButton.textContent = secure ? 'Turn HTTPS off' : 'Enable HTTPS';
      httpsButton.disabled = false;
    }
    document.getElementById('lan-warnings').innerHTML = (status.warnings || []).map(w => `<div>${w}</div>`).join('');
    const hostnameNote = document.getElementById('lan-hostname-note');
    if (hostnameNote) hostnameNote.textContent = status.hostname_note || '';
    renderLanNetworks(status);
    const multi = status.multi_router || {};
    const multiBox = document.getElementById('lan-multi-router');
    if (multiBox) {
      const guidance = multi.guidance || [];
      multiBox.innerHTML = multi.detected && guidance.length
        ? `<div class="text-[11px] font-semibold text-amber-300">${lanEscape(guidance[0])}</div>`
          + guidance.slice(1).map(line => `<div>• ${lanEscape(line)}</div>`).join('')
        : '';
      multiBox.classList.toggle('hidden', !(multi.detected && guidance.length));
    }
    // Draw the QR cards automatically for every network so the desk can scan
    // the card that matches each phone, without digging through a button.
    if ((status.addresses || []).length && typeof showAllNetworkQr === 'function') {
      const grid = document.getElementById('lan-qr-grid');
      if (grid && !grid.dataset.rendered) {
        grid.dataset.rendered = '1';
        showAllNetworkQr();
      }
    }
    await loadLanSessions();
    await Promise.allSettled([loadLanDevices(), loadLanDnsStatus(), loadDnsPanel(), loadLanFirewall()]);
    if (typeof runLanDiagnostics === 'function') runLanDiagnostics();
  } catch (err) {
    console.error('Network settings:', err);
    const httpsStatus = document.getElementById('lan-https-status');
    if (httpsStatus && /Checking/.test(httpsStatus.textContent || '')) {
      httpsStatus.textContent = `Could not check the site link or HTTPS: ${err.message || 'network status failed'}`;
    }
    const badge = document.getElementById('lan-mode-badge');
    if (badge && !lanStatusCache) badge.textContent = 'Status unavailable';
  }
}

async function handleSaveLanConfig(event) {
  event.preventDefault();
  const enabled = document.getElementById('lan-enabled').checked;
  const port = Number(document.getElementById('lan-port').value);
  const payload = {
    enabled,
    staff_port: port,
    guest_port: Number(document.getElementById('lan-guest-port').value),
    staff_hostname: document.getElementById('lan-staff-hostname').value.trim(),
    guest_hostname: document.getElementById('lan-guest-hostname').value.trim(),
    local_domain: document.getElementById('lan-local-domain').value.trim(),
    dns_server_ip: document.getElementById('lan-dns-ip').value.trim()
  };
  if (enabled && !confirm('Enable LAN sharing? Other devices on this private network will be able to reach the PMS sign-in page. Never forward this port from your router.')) {
    document.getElementById('lan-enabled').checked = lanStatusCache ? lanStatusCache.enabled : false;
    return;
  }
  try {
    const res = await api('/network/config', {
      method: 'PATCH',
      body: JSON.stringify(payload)
    });
    alert(res.message);
    await loadNetworkSettings();
  } catch (err) {
    alert(err.message);
    await loadNetworkSettings();
  }
}

// Applies the Wi-Fi or Ethernet adapter the hotel selected: staff URL, guest
// URL, DNS records and every new room QR follow that one address.
async function applyLanInterface() {
  const select = document.getElementById('lan-interface');
  const option = select && select.selectedOptions ? select.selectedOptions[0] : null;
  const adapter = option ? option.dataset.interface : '';
  if (!adapter) return alert('No Wi-Fi or Ethernet adapter with a private address was detected. Connect it, then refresh.');
  if (!confirm(`Use ${option.textContent} for staff URLs, guest URLs, DNS records and room QR codes?`)) return;
  try {
    const res = await api('/network/config', {
      method: 'PATCH',
      body: JSON.stringify({ preferred_interface: adapter })
    });
    alert([res.message, res.interface_warning].filter(Boolean).join('\n\n'));
    await loadNetworkSettings();
    if (typeof loadRoomQrManagement === 'function') await loadRoomQrManagement();
  } catch (err) {
    alert(err.message);
  }
}

function copyTextValue(value, label) {
  if (!value) return alert('No URL available yet.');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(value).then(() => alert(`${label} copied`)).catch(() => alert(value));
  } else {
    alert(value);
  }
}

function copyStaffUrl() {
  copyTextValue(document.getElementById('lan-staff-url').textContent.trim(), 'Staff URL');
}

function copyGuestUrl() {
  copyTextValue(document.getElementById('lan-guest-url').textContent.trim(), 'Guest URL');
}

async function openNetworkQr(kind) {
  try {
    const label = kind === 'guest' ? 'guest' : 'staff';
    const select = document.getElementById('lan-url');
    const selected = select && select.selectedOptions ? select.selectedOptions[0] : null;
    const address = selected ? selected.dataset.address : null;
    const data = await api(`/network/qr?kind=${encodeURIComponent(label)}${address ? `&address=${encodeURIComponent(address)}` : ''}`);
    const img = document.getElementById('lan-qr-img');
    if (img) img.src = data.data_url;
    const urlLabel = document.getElementById('lan-qr-url');
    if (urlLabel) {
      urlLabel.textContent = data.warning ? `${data.url} — ${data.warning}` : data.url;
      urlLabel.className = data.warning ? 'text-[10px] font-mono text-amber-300 mt-1 break-all' : 'text-[10px] font-mono text-emerald-300 mt-1 break-all';
    }
    const container = document.getElementById('lan-qr-container');
    if (container) container.classList.remove('hidden');
  } catch (err) {
    alert(err.message);
  }
}

// Windows only allows a program through its firewall by exact executable path.
// An old rule for C:\Program Files\nodejs\node.exe does not open the bundled
// runtime this app uses, which silently blocks every phone.
async function loadLanFirewall() {
  const box = document.getElementById('lan-firewall-status');
  if (!box) return;
  try {
    const data = await api('/network/firewall');
    if (!data.supported) {
      box.className = 'text-[11px] text-slate-500';
      box.textContent = data.note || 'The firewall check applies to Windows hosts.';
      return;
    }
    if (data.covers_app) {
      box.className = 'text-[11px] text-emerald-300';
      box.textContent = `${data.note}`;
    } else {
      box.className = 'text-[11px] text-amber-300';
      box.textContent = `${data.note} Running as: ${data.exec_path || 'unknown'}`;
    }
  } catch (err) {
    box.textContent = err.message;
  }
}

async function repairLanFirewall() {
  try {
    const res = await api('/network/firewall/repair', { method: 'POST', body: '{}' });
    alert(res.message || 'Approve the Windows Administrator prompt, then reload this panel.');
  } catch (err) {
    alert(err.message);
  }
}

// Staff and guest QR codes for EVERY private network at once: the hotel
// computer may be wired to the router and also on the Wi-Fi the phones use.
function lanEscape(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

async function showAllNetworkQr() {
  const grid = document.getElementById('lan-qr-grid');
  if (!grid) return;
  grid.innerHTML = '<div class="text-[11px] text-slate-500">Building QR codes…</div>';
  try {
    const status = await api('/network/status', { timeoutMs: 8000 });
    const adapters = (status.addresses || []).map(item => ({
      ...item,
      has_gateway: item.has_gateway !== false
    }));
    if (!adapters.length && status.primary_address) {
      adapters.push({ interface: 'LAN', address: status.primary_address, has_gateway: true, peer_count: 0 });
    }
    if (!adapters.length) {
      grid.innerHTML = '<div class="text-[11px] text-amber-300">No private Wi-Fi/Ethernet address was detected. Connect this computer to the hotel network first.</div>';
      return;
    }
    const ordered = adapters.slice().sort((a, b) => Number(b.address === status.primary_address) - Number(a.address === status.primary_address) || (b.peer_count || 0) - (a.peer_count || 0));
    const cards = await Promise.all(ordered.map(async item => {
      const query = `&address=${encodeURIComponent(item.address)}`;
      const [staff, guest] = await Promise.all([
        api(`/network/qr?kind=staff${query}`),
        api(`/network/qr?kind=guest${query}`)
      ]);
      const primary = item.address === status.primary_address;
      const hint = primary
        ? 'Auto-detected main hotel network — staff URL, guest URL and room QR use this IP and live port.'
        : (item.has_gateway
          ? 'Another network on this computer — use only if the phone uses this Wi-Fi or cable.'
          : 'Second router or switch (no gateway) — use only on this network.');
      return `<div class="p-3 bg-slate-800/50 border ${primary ? 'border-emerald-500/40' : 'border-slate-700'} rounded-xl text-center">
        <div class="text-[11px] font-bold text-white">${lanEscape(item.interface || 'Network')} · ${lanEscape(item.address)}${primary ? ' <span class="text-[9px] text-emerald-300">(main)</span>' : ''}</div>
        <div class="text-[9px] text-slate-400">${lanEscape((item.subnet || '') + ' · ' + hint)}</div>
        <div class="grid grid-cols-2 gap-2 mt-2">
          <div>
            <img src="${staff.data_url}" alt="Staff QR ${lanEscape(item.address)}" width="132" height="132" class="mx-auto rounded bg-white p-1">
            <div class="text-[9px] uppercase tracking-wider text-slate-400 mt-1">Staff QR</div>
            <div class="text-[9px] font-mono text-emerald-300 break-all">${lanEscape(staff.url)}</div>
          </div>
          <div>
            <img src="${guest.data_url}" alt="Guest QR ${lanEscape(item.address)}" width="132" height="132" class="mx-auto rounded bg-white p-1">
            <div class="text-[9px] uppercase tracking-wider text-slate-400 mt-1">Guest QR</div>
            <div class="text-[9px] font-mono text-amber-300 break-all">${lanEscape(guest.url)}</div>
          </div>
        </div>
      </div>`;
    }));
    grid.className = cards.length > 1 ? 'grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2' : 'grid grid-cols-1 gap-3 pt-2';
    grid.innerHTML = cards.join('')
      + (cards.length > 1 ? '<div class="text-[11px] text-amber-300 sm:col-span-2">The main card uses the auto-detected hotel network. Other cards are only for phones on a different network. For one QR and one URL everywhere, set every extra router to Access Point (bridge) mode with DHCP off so all hotel devices share one subnet.</div>' : '');
  } catch (err) {
    grid.innerHTML = `<div class="text-[11px] text-rose-300">${lanEscape(err.message)}</div>`;
  }
}

// One line per network this computer is attached to: the address a device must
// open, whether that network has a gateway, and whether anything else has been
// seen on that cable yet. Two routers on two subnets is not one address.
function renderLanNetworks(status) {
  const box = document.getElementById('lan-networks');
  if (!box) return;
  const adapters = status.addresses || [];
  const staffPort = status.staff_port || status.port;
  const guestPort = status.guest_port_live || status.guest_port;
  const staffScheme = (status.https_active === true || status.security_mode === 'https') ? 'https' : 'http';
  if (!adapters.length) {
    const address = status.primary_address || '';
    if (!address) { box.innerHTML = ''; return; }
    adapters.push({ interface: 'LAN', address, subnet: '', has_gateway: true, peer_count: 0 });
  }
  const qrReady = Boolean(status.enabled && status.guest_running);
  const rows = adapters.slice().sort((a, b) => Number(b.address === status.primary_address) - Number(a.address === status.primary_address) || (b.peer_count || 0) - (a.peer_count || 0)).map(item => {
    const primary = item.address === status.primary_address;
    const staffUrl = `${staffScheme}://${item.address}:${staffPort}`;
    const guestUrl = `http://${item.address}:${guestPort}`;
    return `<div class="p-2 rounded-lg ${primary ? 'bg-slate-800/60 border-emerald-500/30' : 'bg-slate-800/35 border-slate-700'} border space-y-1">
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-slate-300 font-semibold">${lanEscape(item.interface || 'LAN')}${primary ? ' <span class="text-[10px] text-emerald-300">(main)</span>' : ''}</span>
        <span class="text-slate-500">${lanEscape(item.subnet || '')}</span>
        <span class="text-slate-500">${item.has_gateway === false ? 'second router / no gateway' : 'gateway present'} · ${Number(item.peer_count || 0)} device(s) seen</span>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <span class="font-mono text-emerald-300 break-all">Staff ${lanEscape(staffUrl)}</span>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <span class="font-mono text-amber-300 break-all">Guest ${lanEscape(guestUrl)}</span>
        ${primary ? `<span class="${qrReady ? 'text-emerald-300' : 'text-rose-300'}">${qrReady ? 'Guest listener running' : 'Guest listener stopped'}</span>` : ''}
      </div>
    </div>`;
  }).join('');
  box.innerHTML = rows + `<div class="text-slate-500 pt-1">Each private network has its own staff URL, guest URL and QR card above. The main network follows live devices automatically when Wi-Fi/Ethernet switches. A phone can open only the network it is connected to; use the QR card for that network.</div>`;
}

async function loadLanDnsStatus() {
  const box = document.getElementById('lan-dns-status');
  if (!box) return;
  box.innerHTML = '<span class="text-slate-500">Checking hostnames...</span>';
  try {
    const data = await api('/network/dns');
    const line = (label, item) => {
      const ok = item && item.ok;
      return `<div class="${ok ? 'text-emerald-300' : 'text-slate-400'}"> <strong>${label}</strong> ${ok ? (item.resolved || []).join(', ') : 'optional local name — not resolved'}</div>`;
    };
    const guidance = (data.guidance || []).length
      ? `<div class="mt-1 space-y-0.5 text-slate-400">${data.guidance.map(g => `<div>• ${g}</div>`).join('')}</div>`
      : '';
    box.innerHTML = line(data.hostnames.staff.hostname, data.hostnames.staff)
      + line(data.hostnames.guest.hostname, data.hostnames.guest)
      + `<div class="text-slate-500">Zone ${data.zone} · DNS server ${data.dns_server_ip || 'not set'}${data.dns_server_reachable === false ? ' (not answering)' : ''}</div>`
      + '<div class="text-slate-500">These hotel names are optional. Staff and guest QR codes use the detected LAN IP and live port automatically, so phones do not need local DNS.</div>'
      + guidance;
  } catch (err) {
    box.innerHTML = `<span class="text-rose-300">${err.message}</span>`;
  }
}

// ---------- Built-in DNS server ----------
let dnsStatusCache = null;
let dnsConfigCache = null;
let dnsRecordsCache = [];

function dnsEscape(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function dnsSetValue(id, value) {
  const el = document.getElementById(id);
  if (el) el.value = value == null ? '' : value;
}

async function loadDnsPanel() {
  if (!document.getElementById('dns-server-badge')) return;
  try {
    const [status, config, zones, filters, sources] = await Promise.all([
      api('/dns/status'),
      api('/dns/config'),
      api('/dns/zones'),
      api('/dns/filters'),
      api('/dns/blocklist-sources')
    ]);
    dnsStatusCache = status;
    dnsConfigCache = config.config;

    const badge = document.getElementById('dns-server-badge');
    badge.textContent = status.running ? 'DNS running' : 'DNS stopped';
    badge.className = `px-2 py-0.5 rounded text-[10px] font-bold border ${status.running ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' : 'bg-rose-500/15 text-rose-300 border-rose-500/30'}`;
    const listen = status.listen ? `${status.listen.address}:${status.listen.port}` : `${status.bind_address}:${status.port}`;
    const owner = status.conflict_owner;
    const ownerLine = owner
      ? `<div class="text-rose-300">Port ${dnsEscape(status.port)} is held by <strong>${dnsEscape(owner.name || 'another program')}</strong> (PID ${dnsEscape(owner.pid)}${owner.path ? ` · ${dnsEscape(owner.path)}` : ''}).</div>`
      : '';
    const fallback = status.port_fallback;
    const fallbackLine = fallback
      ? `<div class="text-amber-300">Port ${dnsEscape(fallback.from)} is busy; DNS is answering on port ${dnsEscape(fallback.to)}. Point the router/DHCP DNS at ${dnsEscape(status.lan_ip || 'this computer')} port ${dnsEscape(fallback.to)}, or close the program using port ${dnsEscape(fallback.from)}.</div>`
      : '';
    document.getElementById('dns-server-line').innerHTML = `
      <div class="${status.last_error ? 'text-amber-300' : 'text-slate-400'}">${status.last_error ? `${dnsEscape(status.last_error)}` : `Listening on ${dnsEscape(listen)} (UDP + TCP) · zone hotel.nexuzy · ${status.zones} zone(s), ${status.records} record(s)`}</div>
      ${ownerLine}
      ${fallbackLine}
      <div class="text-slate-500">LAN IP ${dnsEscape(status.lan_ip || 'not detected')} · upstream ${dnsEscape(status.upstream_protocol)} · ${status.running ? `uptime ${status.uptime_seconds}s` : 'not serving'}${status.port_conflict ? ' · port conflict' : ''}</div>`;

    const metrics = [
      ['Total requests', status.stats.total],
      ['Queries / min', status.stats.query_rate_per_minute],
      ['Cache entries', `${status.cache.entries}/${status.cache.max_entries}`],
      ['Cache hits', status.cache.hits],
      ['Blocked', status.stats.blocked],
      ['Failed', status.stats.failed],
      ['Local answers', status.stats.local],
      ['Forwarded', status.stats.forwarded]
    ];
    document.getElementById('dns-metrics').innerHTML = metrics.map(([label, value]) =>
      `<div class="p-2 bg-slate-800/60 border border-slate-700 rounded-lg"><div class="text-[10px] uppercase text-slate-500">${label}</div><div class="text-white font-mono">${dnsEscape(value)}</div></div>`
    ).join('');
    const top = (status.top_domains || []).slice(0, 5).map(row => `${dnsEscape(row.domain)} (${row.count})`).join(' · ');
    document.getElementById('dns-top-domains').innerHTML = top ? `<div class="text-slate-400">Top queried: <span class="text-slate-200">${top}</span></div>` : '';

    dnsSetValue('dns-bind-address', config.config.bind_address);
    dnsSetValue('dns-port', config.config.port);
    dnsSetValue('dns-port-candidates', (config.config.port_candidates || []).join(', '));
    const autoPort = document.getElementById('dns-auto-port');
    if (autoPort) autoPort.checked = config.config.auto_port !== false;
    dnsSetValue('dns-forwarders', (config.config.forwarders || []).join(', '));
    dnsSetValue('dns-fallback-forwarders', (config.config.fallback_forwarders || []).join(', '));
    dnsSetValue('dns-upstream-protocol', config.config.upstream_protocol);
    dnsSetValue('dns-upstream-port', config.config.upstream_port);
    dnsSetValue('dns-doh-url', config.config.doh_url);
    dnsSetValue('dns-dot-host', config.config.dot_host);
    dnsSetValue('dns-dot-port', config.config.dot_port);
    dnsSetValue('dns-timeout', config.config.timeout_ms);
    dnsSetValue('dns-retries', config.config.retries);
    dnsSetValue('dns-cache-max', config.config.cache_max_entries);
    dnsSetValue('dns-log-retention', config.config.log_retention_days);
    document.getElementById('dns-cache-enabled').checked = Boolean(config.config.cache_enabled);
    document.getElementById('dns-filtering-enabled').checked = Boolean(config.config.filtering_enabled);
    document.getElementById('dns-log-queries').checked = Boolean(config.config.log_queries);
    document.getElementById('dns-enabled').checked = Boolean(config.config.enabled);

    const zoneSelect = document.getElementById('dns-zone-select');
    const selected = zoneSelect.value;
    zoneSelect.innerHTML = (zones.zones || []).map(zone =>
      `<option value="${zone.id}">${dnsEscape(zone.name)} (TTL ${zone.ttl})</option>`
    ).join('');
    if (selected && (zones.zones || []).some(zone => zone.id === selected)) zoneSelect.value = selected;
    await loadDnsRecords();

    document.getElementById('dns-filters-list').innerHTML = (filters.filters || []).length
      ? filters.filters.map(filter => `
        <div class="flex items-center justify-between gap-2 p-1.5 bg-slate-900/60 border border-slate-700 rounded">
          <span class="font-mono ${filter.kind === 'allow' ? 'text-emerald-300' : 'text-rose-300'}">${filter.is_active ? '' : ''}${dnsEscape(filter.pattern)} <span class="text-slate-500">(${dnsEscape(filter.source)})</span></span>
          <span class="flex gap-1">
            <button onclick="toggleDnsFilter('${filter.id}', ${filter.is_active ? 'false' : 'true'})" class="px-1.5 py-0.5 bg-slate-700/60 rounded text-[10px]">${filter.is_active ? 'Disable' : 'Enable'}</button>
            <button onclick="deleteDnsFilter('${filter.id}')" class="px-1.5 py-0.5 bg-rose-600/20 text-rose-300 rounded text-[10px]">Delete</button>
          </span>
        </div>`).join('')
      : '<div class="text-slate-500">No allow or block rules yet.</div>';

    document.getElementById('dns-sources-list').innerHTML = (sources.sources || []).length
      ? sources.sources.map(source => `
        <div class="flex flex-wrap items-center justify-between gap-2 p-1.5 bg-slate-900/60 border border-slate-700 rounded">
          <span class="text-slate-300 break-all">${dnsEscape(source.name)} <span class="text-slate-500">${source.entry_count || 0} domains</span>${source.last_error ? ` <span class="text-rose-300">${dnsEscape(source.last_error)}</span>` : ''}</span>
          <span class="flex gap-1">
            <button onclick="updateDnsSource('${source.id}')" class="px-1.5 py-0.5 bg-slate-700/60 rounded text-[10px]">Update now</button>
            <button onclick="deleteDnsSource('${source.id}')" class="px-1.5 py-0.5 bg-rose-600/20 text-rose-300 rounded text-[10px]">Remove</button>
          </span>
        </div>`).join('')
      : '<div class="text-slate-500">No external blocklist sources. Add a maintained hosts/domain list URL and press Update now.</div>';
    await loadDnsLogs();
  } catch (err) {
    const line = document.getElementById('dns-server-line');
    if (line) line.innerHTML = `<span class="text-rose-300">${dnsEscape(err.message)}</span>`;
  }
}

// One click: ask the server who holds the DNS port, start DNS when it is free,
// and otherwise show the exact program plus the commands to free the port.
async function retryDnsPort() {
  try {
    const data = await api('/dns/retry', { method: 'POST', body: '{}' });
    alert(data.started
      ? (data.message || 'The DNS server is running.')
      : (data.message || 'The DNS server did not start.'));
  } catch (err) {
    const info = err.data && err.data.inspection;
    if (info && info.owner) {
      const lines = [info.hint || err.message];
      if (info.commands) {
        lines.push(
          '',
          'Find the process:',
          `  ${info.commands.find}`,
          'Identify it:',
          `  ${info.commands.identify}`,
          'Stop it (use an Administrator prompt if access is denied):',
          `  ${info.commands.stop}`,
          '',
          'Then press “Find port 53 owner & retry” again.'
        );
      }
      alert(lines.join('\n'));
    } else {
      alert(err.message);
    }
  }
  try { await loadDnsPanel(); } catch (refreshErr) { /* panel keeps its last state */ }
}

async function loadDnsRecords() {
  const body = document.getElementById('dns-records-body');
  if (!body) return;
  const zoneId = document.getElementById('dns-zone-select').value;
  try {
    const data = await api(`/dns/records${zoneId ? `?zone_id=${encodeURIComponent(zoneId)}` : ''}`);
    dnsRecordsCache = data.records || [];
    body.innerHTML = dnsRecordsCache.length ? dnsRecordsCache.map(record => `
      <tr class="border-t border-slate-800">
        <td class="p-1 font-mono text-slate-200">${dnsEscape(record.name)}</td>
        <td class="text-indigo-300">${dnsEscape(record.type)}</td>
        <td class="font-mono text-slate-300 break-all">${dnsEscape(record.content)}</td>
        <td class="text-slate-500">${record.ttl == null ? 'zone' : record.ttl}</td>
        <td class="text-slate-500">${record.priority == null ? '—' : record.priority}</td>
        <td class="text-right whitespace-nowrap">
          <button onclick="editDnsRecord('${record.id}')" class="px-1.5 py-0.5 bg-slate-700/60 rounded text-[10px]">Edit</button>
          <button onclick="deleteDnsRecord('${record.id}')" class="px-1.5 py-0.5 bg-rose-600/20 text-rose-300 rounded text-[10px]">Delete</button>
        </td>
      </tr>`).join('') : '<tr><td colspan="6" class="p-2 text-slate-500">No records in this zone.</td></tr>';
  } catch (err) {
    body.innerHTML = `<tr><td colspan="6" class="p-2 text-rose-300">${dnsEscape(err.message)}</td></tr>`;
  }
}

async function dnsAction(action) {
  try {
    const res = await api(`/dns/${action}`, { method: 'POST', body: '{}' });
    alert(res.message || 'DNS updated');
    await loadDnsPanel();
  } catch (err) {
    alert(err.message);
    await loadDnsPanel();
  }
}

async function handleSaveDnsUpstream(event) {
  event.preventDefault();
  const split = (value) => value.split(',').map(item => item.trim()).filter(Boolean);
  const payload = {
    bind_address: document.getElementById('dns-bind-address').value.trim() || '0.0.0.0',
    port: Number(document.getElementById('dns-port').value) || 53,
    auto_port: Boolean(document.getElementById('dns-auto-port')?.checked),
    port_candidates: split(document.getElementById('dns-port-candidates').value).map(Number).filter(value => Number.isInteger(value) && value > 0 && value <= 65535 && value !== 53),
    forwarders: split(document.getElementById('dns-forwarders').value),
    fallback_forwarders: split(document.getElementById('dns-fallback-forwarders').value),
    upstream_protocol: document.getElementById('dns-upstream-protocol').value,
    upstream_port: Number(document.getElementById('dns-upstream-port').value) || 53,
    doh_url: document.getElementById('dns-doh-url').value.trim(),
    dot_host: document.getElementById('dns-dot-host').value.trim(),
    dot_port: Number(document.getElementById('dns-dot-port').value) || 853,
    timeout_ms: Number(document.getElementById('dns-timeout').value) || 2500,
    retries: Number(document.getElementById('dns-retries').value) || 0,
    cache_max_entries: Number(document.getElementById('dns-cache-max').value) || 5000,
    log_retention_days: Number(document.getElementById('dns-log-retention').value) || 7,
    cache_enabled: document.getElementById('dns-cache-enabled').checked,
    filtering_enabled: document.getElementById('dns-filtering-enabled').checked,
    log_queries: document.getElementById('dns-log-queries').checked,
    enabled: document.getElementById('dns-enabled').checked
  };
  try {
    const res = await api('/dns/config', { method: 'PATCH', body: JSON.stringify(payload) });
    alert(res.message || 'DNS configuration saved');
    await loadDnsPanel();
  } catch (err) {
    alert(err.message);
  }
}

function updateDnsRecordFields() {
  const type = document.getElementById('dns-record-type').value;
  const priority = document.getElementById('dns-record-priority');
  const weight = document.getElementById('dns-record-weight');
  const port = document.getElementById('dns-record-port');
  priority.disabled = !['MX', 'SRV'].includes(type);
  weight.disabled = type !== 'SRV';
  port.disabled = type !== 'SRV';
}

function resetDnsRecordForm() {
  document.getElementById('dns-record-id').value = '';
  document.getElementById('dns-record-name').value = '';
  document.getElementById('dns-record-content').value = '';
  document.getElementById('dns-record-ttl').value = '';
  document.getElementById('dns-record-priority').value = '';
  document.getElementById('dns-record-weight').value = '';
  document.getElementById('dns-record-port').value = '';
  document.getElementById('dns-record-type').value = 'A';
  updateDnsRecordFields();
}

function editDnsRecord(id) {
  const record = dnsRecordsCache.find(item => item.id === id);
  if (!record) return;
  document.getElementById('dns-record-id').value = record.id;
  document.getElementById('dns-record-name').value = record.name;
  document.getElementById('dns-record-type').value = record.type;
  document.getElementById('dns-record-content').value = record.content;
  document.getElementById('dns-record-ttl').value = record.ttl == null ? '' : record.ttl;
  document.getElementById('dns-record-priority').value = record.priority == null ? '' : record.priority;
  document.getElementById('dns-record-weight').value = record.weight == null ? '' : record.weight;
  document.getElementById('dns-record-port').value = record.port == null ? '' : record.port;
  updateDnsRecordFields();
}

async function handleDnsRecordSave(event) {
  event.preventDefault();
  const id = document.getElementById('dns-record-id').value;
  const payload = {
    zone_id: document.getElementById('dns-zone-select').value,
    name: document.getElementById('dns-record-name').value.trim(),
    type: document.getElementById('dns-record-type').value,
    content: document.getElementById('dns-record-content').value.trim(),
    ttl: document.getElementById('dns-record-ttl').value === '' ? null : Number(document.getElementById('dns-record-ttl').value),
    priority: document.getElementById('dns-record-priority').value === '' ? null : Number(document.getElementById('dns-record-priority').value),
    weight: document.getElementById('dns-record-weight').value === '' ? null : Number(document.getElementById('dns-record-weight').value),
    port: document.getElementById('dns-record-port').value === '' ? null : Number(document.getElementById('dns-record-port').value)
  };
  try {
    const res = id
      ? await api(`/dns/records/${id}`, { method: 'PATCH', body: JSON.stringify(payload) })
      : await api('/dns/records', { method: 'POST', body: JSON.stringify(payload) });
    resetDnsRecordForm();
    await loadDnsPanel();
    alert(res.message || 'Record saved');
  } catch (err) {
    alert(err.message);
  }
}

async function deleteDnsRecord(id) {
  if (!confirm('Delete this DNS record?')) return;
  try {
    await api(`/dns/records/${id}`, { method: 'DELETE' });
    await loadDnsPanel();
  } catch (err) {
    alert(err.message);
  }
}

async function createDnsZone() {
  const name = document.getElementById('dns-new-zone').value.trim();
  if (!name) return alert('Enter a zone name such as hotel.nexuzy');
  try {
    const res = await api('/dns/zones', {
      method: 'POST',
      body: JSON.stringify({ name, ttl: Number(document.getElementById('dns-new-zone-ttl').value) || 300 })
    });
    document.getElementById('dns-new-zone').value = '';
    await loadDnsPanel();
    alert(res.message);
  } catch (err) {
    alert(err.message);
  }
}

async function deleteDnsZone() {
  const zoneId = document.getElementById('dns-zone-select').value;
  if (!zoneId) return alert('Select a zone first.');
  if (!confirm('Delete this zone and all of its records?')) return;
  try {
    await api(`/dns/zones/${zoneId}`, { method: 'DELETE' });
    await loadDnsPanel();
  } catch (err) {
    alert(err.message);
  }
}

async function applyDnsDefaults() {
  if (!confirm('Point pms.hotel.nexuzy and guest.hotel.nexuzy at this server\'s current LAN IP?')) return;
  try {
    const res = await api('/dns/apply-defaults', { method: 'POST', body: '{}' });
    await loadDnsPanel();
    alert(res.message);
  } catch (err) {
    alert(err.message);
  }
}

async function addDnsFilterText(kind) {
  const field = kind === 'allow' ? 'dns-allow-text' : 'dns-block-text';
  const text = document.getElementById(field).value.trim();
  if (!text) return alert('Paste at least one domain.');
  try {
    const res = await api('/dns/filters', { method: 'POST', body: JSON.stringify({ kind, text }) });
    document.getElementById(field).value = '';
    await loadDnsPanel();
    alert(res.message);
  } catch (err) {
    alert(err.message);
  }
}

async function toggleDnsFilter(id, active) {
  try {
    await api(`/dns/filters/${id}`, { method: 'PATCH', body: JSON.stringify({ is_active: active }) });
    await loadDnsPanel();
  } catch (err) {
    alert(err.message);
  }
}

async function deleteDnsFilter(id) {
  if (!confirm('Delete this DNS filter rule?')) return;
  try {
    await api(`/dns/filters/${id}`, { method: 'DELETE' });
    await loadDnsPanel();
  } catch (err) {
    alert(err.message);
  }
}

async function addDnsSource() {
  const name = document.getElementById('dns-source-name').value.trim();
  const url = document.getElementById('dns-source-url').value.trim();
  if (!url) return alert('Enter a blocklist URL.');
  try {
    const res = await api('/dns/blocklist-sources', { method: 'POST', body: JSON.stringify({ name: name || url, url }) });
    document.getElementById('dns-source-name').value = '';
    document.getElementById('dns-source-url').value = '';
    await loadDnsPanel();
    alert(res.message);
  } catch (err) {
    alert(err.message);
  }
}

async function updateDnsSource(id) {
  if (!confirm('Download this blocklist now? The list is stored locally and applied immediately.')) return;
  try {
    const res = await api(`/dns/blocklist-sources/${id}/update`, { method: 'POST', body: '{}' });
    await loadDnsPanel();
    alert(res.message);
  } catch (err) {
    alert(err.message);
    await loadDnsPanel();
  }
}

async function deleteDnsSource(id) {
  if (!confirm('Remove this source and all domains it added?')) return;
  try {
    await api(`/dns/blocklist-sources/${id}`, { method: 'DELETE' });
    await loadDnsPanel();
  } catch (err) {
    alert(err.message);
  }
}

async function loadDnsLogs() {
  const body = document.getElementById('dns-logs-body');
  if (!body) return;
  try {
    const data = await api('/dns/logs?limit=60');
    body.innerHTML = (data.logs || []).map(row => `
      <tr class="border-t border-slate-800">
        <td class="p-1 text-slate-500">${dnsEscape(String(row.created_at || '').slice(5, 19))}</td>
        <td class="font-mono text-slate-400">${dnsEscape(row.client_ip || '—')}</td>
        <td class="font-mono text-slate-200 break-all">${dnsEscape(row.domain)}</td>
        <td class="text-slate-500">${dnsEscape(row.qtype)}</td>
        <td class="${row.action === 'blocked' ? 'text-rose-300' : row.action === 'failed' ? 'text-amber-300' : 'text-slate-400'}">${dnsEscape(row.action)}</td>
        <td class="text-slate-500">${row.latency_ms == null ? '—' : row.latency_ms}</td>
      </tr>`).join('') || '<tr><td colspan="6" class="p-2 text-slate-500">No queries logged yet.</td></tr>';
  } catch (err) {
    body.innerHTML = `<tr><td colspan="6" class="p-2 text-rose-300">${dnsEscape(err.message)}</td></tr>`;
  }
}

async function clearDnsLogs() {
  if (!confirm('Clear the DNS query log?')) return;
  try {
    await api('/dns/logs', { method: 'DELETE' });
    await loadDnsPanel();
  } catch (err) {
    alert(err.message);
  }
}

async function clearDnsCache() {
  try {
    const res = await api('/dns/cache/clear', { method: 'POST', body: '{}' });
    await loadDnsPanel();
    alert(res.message);
  } catch (err) {
    alert(err.message);
  }
}

async function runDnsDiagnostics() {
  const box = document.getElementById('dns-diagnostics');
  if (!box) return;
  box.innerHTML = '<div class="text-slate-500">Running DNS diagnostics...</div>';
  try {
    const data = await api('/dns/diagnostics', { method: 'POST', body: '{}' });
    box.innerHTML = (data.checks || []).map(check =>
      `<div class="${check.ok ? 'text-emerald-300' : 'text-amber-300'}">${check.ok ? '' : ''} <strong>${dnsEscape(check.name)}</strong> — ${dnsEscape(check.detail)}</div>`
    ).join('');
  } catch (err) {
    box.innerHTML = `<div class="text-rose-300">${dnsEscape(err.message)}</div>`;
  }
}

async function validateDnsConfig() {
  try {
    const data = await api('/dns/validate', { method: 'POST', body: '{}' });
    const box = document.getElementById('dns-diagnostics');
    box.innerHTML = data.valid
      ? '<div class="text-emerald-300">DNS configuration is valid.</div>'
      : data.issues.map(issue => `<div class="text-amber-300">${dnsEscape(issue)}</div>`).join('');
  } catch (err) {
    alert(err.message);
  }
}

async function exportDnsConfig() {
  try {
    const res = await fetch(`${API_BASE}/dns/export`, {
      headers: { Authorization: `Bearer ${localStorage.getItem('nexuzy_token')}` }
    });
    if (!res.ok) throw new Error('Export failed');
    const blob = await res.blob();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `nexuzy-dns-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(link.href);
  } catch (err) {
    alert(err.message);
  }
}

async function importDnsConfig(input) {
  const file = input && input.files ? input.files[0] : null;
  if (!file) return alert('Choose a DNS backup JSON file first.');
  try {
    const text = await file.text();
    const payload = JSON.parse(text);
    if (!confirm('Import this DNS backup? Existing zones and records are kept; new entries are added.')) return;
    const res = await api('/dns/import', { method: 'POST', body: JSON.stringify({ payload }) });
    input.value = '';
    await loadDnsPanel();
    alert(res.message);
  } catch (err) {
    alert(err.message);
  }
}

async function loadLanDevices() {
  const box = document.getElementById('lan-devices-list');
  if (!box) return;
  try {
    const data = await api('/network/devices');
    const devices = data.devices || [];
    const sessions = data.active_sessions || [];
    if (!devices.length && !sessions.length) {
      box.innerHTML = '<div class="text-slate-500">No LAN devices observed yet. A device appears after a staff member signs in from the network.</div>';
      return;
    }
    const statusColor = (s) => s === 'authorized' ? 'text-emerald-300' : s === 'revoked' ? 'text-rose-300' : 'text-amber-300';
    box.innerHTML = devices.map(d => `
      <div class="p-2.5 bg-slate-800/50 border border-slate-700 rounded-lg flex flex-wrap items-center justify-between gap-2">
        <div>
          <div class="text-white font-semibold">${d.device_name} <span class="text-[10px] uppercase text-slate-500">${d.device_type}</span></div>
          <div class="text-[10px] text-slate-500">${d.ip_address || 'no IP'} · ${d.assigned_role || 'no role'} · <span class="${statusColor(d.authorization_status)}">${d.authorization_status}</span></div>
        </div>
        <div class="flex items-center gap-1.5">
          <button onclick="renameLanDevice('${d.id}')" class="px-2 py-1 bg-slate-700/60 text-slate-200 rounded text-[10px] font-bold">Rename</button>
          <button onclick="revokeLanDevice('${d.id}')" class="px-2 py-1 bg-rose-600/20 text-rose-300 rounded text-[10px] font-bold border border-rose-500/30">Revoke</button>
          <button onclick="disableLanDevice('${d.id}')" class="px-2 py-1 bg-slate-700/60 text-slate-300 rounded text-[10px] font-bold">Disable</button>
        </div>
      </div>`).join('')
      + sessions.map(s => `<div class="p-2 bg-slate-800/30 border border-slate-800 rounded-lg text-[10px] text-slate-400">Live: <span class="text-white">${s.full_name || s.username}</span> · ${s.role || ''} · ${s.ip_address || '—'} · seen ${String(s.last_seen_at || '').slice(0, 16)}</div>`).join('');
  } catch (err) {
    box.innerHTML = `<div class="text-slate-500">${err.message}</div>`;
  }
}

async function registerLanDevice() {
  const name = document.getElementById('lan-device-name').value.trim();
  if (!name) return alert('Enter a device name.');
  try {
    await api('/network/devices/register', {
      method: 'POST',
      body: JSON.stringify({
        device_name: name,
        ip_address: document.getElementById('lan-device-ip').value.trim() || null,
        device_type: document.getElementById('lan-device-type').value
      })
    });
    document.getElementById('lan-device-name').value = '';
    document.getElementById('lan-device-ip').value = '';
    await loadLanDevices();
  } catch (err) {
    alert(err.message);
  }
}

async function revokeLanDevice(deviceId) {
  if (!confirm('Revoke this device? Its active sessions will be signed out immediately.')) return;
  try {
    const res = await api(`/network/devices/${deviceId}/revoke`, { method: 'POST', body: '{}' });
    alert(res.message);
    await Promise.all([loadLanDevices(), loadLanSessions()]);
  } catch (err) {
    alert(err.message);
  }
}

async function disableLanDevice(deviceId) {
  try {
    await api(`/network/devices/${deviceId}/disable`, { method: 'POST', body: '{}' });
    await loadLanDevices();
  } catch (err) {
    alert(err.message);
  }
}

async function renameLanDevice(deviceId) {
  const name = window.prompt('New device name:');
  if (!name || !name.trim()) return;
  try {
    await api(`/network/devices/${deviceId}`, { method: 'PATCH', body: JSON.stringify({ device_name: name.trim() }) });
    await loadLanDevices();
  } catch (err) {
    alert(err.message);
  }
}

function copyLanUrl() {
  const value = document.getElementById('lan-url').value;
  if (!value) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(value).then(() => alert('LAN URL copied')).catch(() => prompt('Copy this URL:', value));
  } else {
    prompt('Copy this URL:', value);
  }
}

async function showLanQr() {
  try {
    const select = document.getElementById('lan-url');
    const selected = select && select.selectedOptions ? select.selectedOptions[0] : null;
    const address = selected ? selected.dataset.address : null;
    const res = await api(`/network/qr${address ? `?address=${encodeURIComponent(address)}` : ''}`);
    document.getElementById('lan-qr-img').src = res.data_url;
    const urlLabel = document.getElementById('lan-qr-url');
    if (urlLabel) {
      urlLabel.textContent = res.warning ? `${res.url} — ${res.warning}` : res.url;
      urlLabel.className = res.warning ? 'text-[10px] font-mono text-amber-300 mt-1 break-all' : 'text-[10px] font-mono text-emerald-300 mt-1 break-all';
    }
    document.getElementById('lan-qr-container').classList.remove('hidden');
  } catch (err) {
    alert(err.message);
  }
}

async function loadLanSessions() {
  const container = document.getElementById('lan-sessions-list');
  if (!container) return;
  try {
    const data = await api('/auth/sessions');
    const active = (data.sessions || []).filter(s => s.is_active);
    if (!active.length) {
      container.innerHTML = '<div class="text-slate-500">No active device sessions.</div>';
      return;
    }
    container.innerHTML = active.map(s => `
      <div class="flex flex-wrap items-center justify-between gap-2 p-2.5 bg-slate-800/50 border border-slate-700 rounded-lg">
        <div>
          <div class="text-white font-semibold">${s.full_name || s.username} <span class="text-slate-500 font-normal">@${s.username}</span></div>
          <div class="text-[10px] text-slate-500">${s.ip_address || '—'} · last seen ${String(s.last_seen_at || s.created_at).slice(0, 16)}</div>
        </div>
        <div class="flex items-center gap-2">
          <span class="text-[10px] font-mono text-slate-500">${String(s.id).slice(0, 8)}</span>
          <button onclick="revokeLanSession('${s.id}')" class="px-2 py-1 bg-rose-600/20 text-rose-300 rounded text-[10px] font-bold border border-rose-500/30">Revoke</button>
        </div>
      </div>`).join('');
  } catch (err) {
    container.innerHTML = `<div class="text-slate-500">${err.message}</div>`;
  }
}

async function revokeLanSession(sessionId) {
  if (!confirm('Revoke this device session? That device will be signed out immediately.')) return;
  try {
    await api(`/auth/sessions/${sessionId}/revoke`, { method: 'POST', body: '{}' });
    await loadLanSessions();
    await loadNetworkSettings();
  } catch (err) {
    alert(err.message);
  }
}

async function loadSystemHealth() {
  const container = document.getElementById('system-health-container');
  if (!container) return;
  try {
    const [health, version] = await Promise.all([api('/system/health', { timeoutMs: 8000 }), api('/system/version', { timeoutMs: 8000 })]);
    document.getElementById('app-version-badge').textContent = `v${version.version}`;
    const checks = health.checks || {};
    const card = (label, value, status) => {
      const good = ['ok', 'configured', 'lan_enabled', 'local_only'].includes(status);
      const warning = ['none', 'not_configured'].includes(status);
      const color = good
        ? 'text-emerald-300 border-emerald-500/30 bg-emerald-500/10'
        : (warning ? 'text-amber-300 border-amber-500/30 bg-amber-500/10' : 'text-rose-300 border-rose-500/30 bg-rose-500/10');
      return `<div class="p-3 rounded-xl border ${color}">
        <div class="text-[10px] uppercase font-bold opacity-70">${label}</div>
        <div class="text-xs font-semibold mt-0.5">${value}</div>
      </div>`;
    };
    container.innerHTML = [
      card('Database', `${checks.database.status} · ${checks.database.latency_ms || 0} ms`, checks.database.status),
      card('Storage', checks.storage.status === 'ok' ? 'Data directory writable' : checks.storage.error, checks.storage.status),
      card('Backups', checks.backups.count ? `${checks.backups.count} backup(s)` : 'No backups yet', checks.backups.status),
      card('Email', checks.email.status === 'configured' ? `SMTP ${checks.email.host}` : 'SMTP not configured', checks.email.status),
      card('Network', `${checks.network.status === 'lan_enabled' ? 'LAN on' : 'Local only'} · port ${checks.network.port}`, checks.network.status),
      card('Background jobs', checks.background_jobs.note, checks.background_jobs.status)
    ].join('');
  } catch (err) {
    container.innerHTML = `<div class="text-rose-400 text-xs">${err.message}</div>`;
  }
}

let latestUpdateInfo = null;
let downloadedUpdateInfo = null;

function uiEscape(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[character]));
}

function safeLink(value) {
  try {
    const url = new URL(String(value));
    return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? url.href : '#';
  } catch (err) {
    return '#';
  }
}

async function loadAboutApp() {
  const target = document.getElementById('about-app-container');
  if (!target) return;
  try {
    const data = await api('/system/about', { timeoutMs: 8000 });
    window.__nexuzyAbout = data;
    // The separate About section shows the running version at once.
    const versionBadge = document.getElementById('about-version-badge');
    if (versionBadge) versionBadge.textContent = `v${data.version || '—'}`;
    const developer = data.developer || {};
    const installation = data.installation || {};
    const donation = data.donation || {};
    const booking = data.booking_website || {};
    const platformLabel = { win32: 'Windows', linux: 'Linux', darwin: 'macOS' }[data.platform] || data.platform;

    const links = [];
    if (developer.website) links.push(`<a class="text-indigo-400 hover:text-indigo-300 underline" href="${uiEscape(safeLink(developer.website))}" target="_blank" rel="noopener">Website</a>`);
    if (developer.email) links.push(`<a class="text-indigo-400 hover:text-indigo-300 underline" href="mailto:${uiEscape(developer.email)}">${uiEscape(developer.email)}</a>`);
    if (data.repository) links.push(`<a class="text-indigo-400 hover:text-indigo-300 underline" href="${uiEscape(safeLink(data.repository.url))}" target="_blank" rel="noopener">GitHub</a>`);

    const donationButton = donation.url
      ? `<a class="btn-primary text-xs inline-block" href="${uiEscape(safeLink(donation.url))}" target="_blank" rel="noopener">Donate / Support</a>`
      : '';
    const upi = donation.upi
      ? `<div class="flex flex-wrap items-center gap-2 mt-2"><span class="text-[11px] text-slate-400">UPI:</span><code class="text-[11px] text-emerald-300 bg-slate-950 border border-slate-700 rounded px-2 py-1">${uiEscape(donation.upi)}</code><button type="button" onclick="copyDonationUpi()" class="btn-secondary text-[11px]">Copy UPI ID</button></div>`
      : '';

    const isAdmin = typeof currentUser !== 'undefined' && currentUser && currentUser.role === 'admin';
    const uninstallBlock = installation.uninstall_available && isAdmin
      ? `<button type="button" onclick="uninstallNexuzyPms()" class="px-3 py-2 bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/40 text-rose-300 text-xs font-bold rounded-lg">Uninstall Nexuzy PMS</button>`
      : `<span class="text-[11px] text-slate-500">${installation.uninstall_available ? 'Only an administrator can uninstall this app.' : 'Uninstall is available in the installed Windows, Linux and macOS builds, not when running from source.'}</span>`;

    const bookingBlock = booking.name
      ? `<div class="mt-4 p-4 rounded-xl border border-sky-500/25 bg-sky-500/5">
          <div class="flex flex-col sm:flex-row gap-4 items-start">
            <img src="${uiEscape(String(booking.logo || '/logo_txt.png').startsWith('/') ? String(booking.logo || '/logo_txt.png') : '/logo_txt.png')}" alt="${uiEscape(booking.name)} logo" class="w-28 h-auto rounded-lg bg-slate-950 border border-slate-700 p-2 shrink-0 object-contain" style="max-height:96px">
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <div class="text-sm font-bold text-white">${uiEscape(booking.name)}</div>
                <span class="px-2 py-0.5 rounded-md text-[10px] font-mono font-bold border border-sky-500/40 bg-sky-500/10 text-sky-300">Latest release ${uiEscape(booking.latest_release || '—')}</span>
              </div>
              <div class="text-[11px] text-slate-400 mt-1">Booking website for Nexuzy PMS</div>
              <p class="text-xs text-slate-300 mt-2">${uiEscape(booking.description || '')}</p>
              <div class="mt-3 flex flex-wrap items-center gap-3 text-xs">
                ${booking.repository && booking.repository.url ? `<a class="text-indigo-400 hover:text-indigo-300 underline" href="${uiEscape(safeLink(booking.repository.url))}" target="_blank" rel="noopener">Booking website code on GitHub</a>` : ''}
                ${booking.release_url ? `<a class="text-indigo-400 hover:text-indigo-300 underline" href="${uiEscape(safeLink(booking.release_url))}" target="_blank" rel="noopener">Latest release ${uiEscape(booking.latest_release || '')}</a>` : ''}
              </div>
            </div>
          </div>
        </div>`
      : '';

    target.innerHTML = `
      <div class="p-3 rounded-xl border border-slate-700 bg-slate-800/40">
        <div class="text-[10px] uppercase font-bold text-slate-500">About this application</div>
        <p class="text-xs text-slate-300 mt-1">${uiEscape(data.description || 'Nexuzy PMS is a complete hotel management system for front desk, rooms, billing, restaurant, inventory, accounting and reports.')}</p>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mt-3">
        <div class="p-3 rounded-xl border border-slate-700 bg-slate-800/40">
          <div class="text-[10px] uppercase font-bold text-slate-500">Product</div>
          <div class="text-sm font-bold text-white mt-1">${uiEscape(data.product)}</div>
          <div class="text-[11px] text-slate-400">Version ${uiEscape(data.version)}</div>
        </div>
        <div class="p-3 rounded-xl border border-slate-700 bg-slate-800/40">
          <div class="text-[10px] uppercase font-bold text-slate-500">Developer</div>
          <div class="text-sm font-bold text-white mt-1">${uiEscape(developer.name)}</div>
          <div class="text-[11px] text-slate-400">${uiEscape(developer.lead)} · ${uiEscape(developer.email)}</div>
        </div>
        <div class="p-3 rounded-xl border border-slate-700 bg-slate-800/40">
          <div class="text-[10px] uppercase font-bold text-slate-500">Runtime</div>
          <div class="text-sm font-bold text-white mt-1">${uiEscape(platformLabel)} ${uiEscape(data.arch)}</div>
          <div class="text-[11px] text-slate-400">Node ${uiEscape(data.node)} · ${uiEscape(data.license)} licence</div>
        </div>
        <div class="p-3 rounded-xl border border-slate-700 bg-slate-800/40">
          <div class="text-[10px] uppercase font-bold text-slate-500">Installation</div>
          <div class="text-sm font-bold text-white mt-1">${installation.installed ? 'Installed app' : 'Source / portable'}</div>
          <div class="text-[11px] text-slate-400 break-all">${uiEscape(installation.data_dir || '')}</div>
        </div>
      </div>

      <div class="mt-3 flex flex-wrap items-center gap-3 text-xs">${links.join('<span class="text-slate-700">·</span>')}</div>

      ${bookingBlock}

      <div class="mt-4 p-4 rounded-xl border border-indigo-500/30 bg-indigo-500/10 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div class="text-xs font-bold text-white">Support Nexuzy PMS</div>
          <div class="text-[11px] text-slate-400 max-w-xl">${uiEscape(donation.note || 'Support ongoing development of Nexuzy PMS.')}</div>
          ${upi}
        </div>
        ${donationButton}
      </div>

      <div class="mt-4 p-4 rounded-xl border border-rose-500/20 bg-rose-500/5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div class="text-xs font-bold text-rose-200">Remove this application</div>
          <div class="text-[11px] text-slate-400 max-w-2xl">Uninstalling removes the app only. Hotel data is kept in <code class="text-slate-300">${uiEscape(installation.data_dir || 'the data folder')}</code>. Take a backup first.</div>
        </div>
        ${uninstallBlock}
      </div>`;
  } catch (err) {
    target.innerHTML = `<div class="text-rose-400">${uiEscape(err.message)}</div>`;
  }
}

async function copyDonationUpi() {
  const upi = window.__nexuzyAbout && window.__nexuzyAbout.donation && window.__nexuzyAbout.donation.upi;
  if (!upi) return alert('No UPI ID is configured for donations.');
  try {
    await navigator.clipboard.writeText(upi);
    alert('UPI ID copied to the clipboard.');
  } catch (err) {
    prompt('Copy this UPI ID:', upi);
  }
}

async function uninstallNexuzyPms() {
  const installation = (window.__nexuzyAbout && window.__nexuzyAbout.installation) || {};
  if (!installation.uninstall_available) {
    return alert('Uninstall is available only in an installed Nexuzy PMS build.');
  }
  const typed = prompt('This removes Nexuzy PMS from this computer. Hotel data will be preserved unless you choose to delete it next. Take a backup first.\n\nType UNINSTALL to continue:');
  if (typed !== 'UNINSTALL') {
    if (typed !== null) alert('Uninstall cancelled. The confirmation text must be exactly UNINSTALL.');
    return;
  }
  const deleteData = confirm(
    'Also delete the hotel database, uploaded logos and backups?\n\n'
    + 'OK = remove everything (no files left behind).\n'
    + 'Cancel = keep the data folder so a future reinstall can use it.'
  );
  try {
    const res = await api('/system/uninstall', { method: 'POST', body: JSON.stringify({ confirm: 'UNINSTALL', delete_data: deleteData }) });
    alert(deleteData
      ? res.message
      : `${res.message}\n\nHotel data remains in:\n${installation.data_dir || 'the data folder'}`);
  } catch (err) {
    alert(err.message);
  }
}

function showUpdateBanner(info) {
  const banner = document.getElementById('update-banner');
  const text = document.getElementById('update-banner-text');
  if (!banner || !text) return;
  const auto = info.auto_update;
  let autoNote = '';
  if (auto && auto.enabled && typeof auto.days_left === 'number') {
    autoNote = auto.days_left > 0
      ? ` It installs itself in ${auto.days_left} day${auto.days_left === 1 ? '' : 's'}.`
      : ' It is being installed automatically.';
  }
  text.textContent = `Nexuzy PMS v${info.latest_version} is available (you have v${info.current_version}).${autoNote}`;
  banner.classList.remove('hidden');
}

// Keeps the Automatic install checkbox and its countdown in step with the
// server, which tracks when this update first became available.
function renderAutoUpdateControl(info) {
  if (!info || info.checked === false) return;
  const toggle = document.getElementById('auto-update-toggle');
  const status = document.getElementById('auto-update-status');
  const auto = info.auto_update;
  if (!auto) return;
  if (toggle) toggle.checked = Boolean(auto.enabled);
  if (!status) return;
  if (!auto.enabled) {
    status.textContent = 'Automatic installation is off. You are still told when an update is available.';
    return;
  }
  if (!info.update_available) {
    status.textContent = 'You are on the latest version. GitHub is checked again automatically.';
    return;
  }
  if (typeof auto.days_left === 'number') {
    status.textContent = auto.days_left > 0
      ? `Installs itself in ${auto.days_left} day${auto.days_left === 1 ? '' : 's'} if it is not installed before then.`
      : 'Installing automatically as soon as GitHub can be reached.';
  }
}

async function toggleAutoUpdate(enabled) {
  const status = document.getElementById('auto-update-status');
  const toggle = document.getElementById('auto-update-toggle');
  if (status) status.textContent = 'Saving...';
  try {
    const res = await api('/system/update/auto', { method: 'POST', body: JSON.stringify({ enabled: Boolean(enabled) }) });
    if (status) {
      status.textContent = res.auto_update && res.auto_update.enabled
        ? 'Automatic installation is on.'
        : 'Automatic installation is off.';
    }
  } catch (err) {
    if (status) status.textContent = err.message;
    if (toggle) toggle.checked = !enabled;
  }
}

function dismissUpdateBanner() {
  const banner = document.getElementById('update-banner');
  if (banner) banner.classList.add('hidden');
}

function openUpdateSettings() {
  dismissUpdateBanner();
  switchTab('settings');
  setTimeout(() => {
    const result = document.getElementById('update-check-result');
    if (result) result.scrollIntoView({ behavior: 'smooth', block: 'center' });
    checkForUpdates();
  }, 300);
}

async function checkForUpdates(options = {}) {
  const target = document.getElementById('update-check-result');
  if (!target) return;
  if (!options.silent) target.textContent = 'Checking the release service...';
  try {
    const res = await api(`/system/update-check${options.useCache ? '' : '?force=1'}`);
    latestUpdateInfo = res;
    renderAutoUpdateControl(res);
    if (!res.configured) {
      target.textContent = res.message || 'No release repository is configured.';
      return;
    }
    if (res.checked === false) {
      target.textContent = res.message || 'The release service could not be reached. Local PMS operation is unaffected.';
      return;
    }
    localStorage.setItem('nexuzy_update_checked_at', String(Date.now()));
    if (!res.update_available) {
      target.innerHTML = `<span class="text-emerald-300">You are on the latest version (v${uiEscape(res.current_version)}).</span>`;
      return;
    }

    showUpdateBanner(res);
    const asset = res.recommended_asset;
    target.innerHTML = `
      <div class="p-4 rounded-xl border border-amber-500/30 bg-amber-500/10 space-y-2">
        <div class="text-sm font-bold text-amber-200">Update available: v${uiEscape(res.latest_version)} <span class="text-slate-400 font-normal">(current v${uiEscape(res.current_version)})</span></div>
        ${res.published_at ? `<div class="text-[11px] text-slate-400">Published ${uiEscape(new Date(res.published_at).toLocaleDateString())}</div>` : ''}
        ${res.notes ? `<details class="text-[11px] text-slate-300"><summary class="cursor-pointer text-indigo-300">Release notes</summary><pre class="whitespace-pre-wrap font-sans mt-2 max-h-40 overflow-auto text-slate-400">${uiEscape(res.notes)}</pre></details>` : ''}
        <div id="update-actions" class="flex flex-wrap items-center gap-2 pt-1">
          ${asset ? `<button type="button" onclick="downloadUpdate()" class="btn-primary text-xs">Download v${uiEscape(res.latest_version)}</button>` : `<span class="text-[11px] text-amber-300">No installer is published for this platform yet.</span>`}
          ${res.release_url ? `<a class="btn-secondary text-xs" href="${uiEscape(safeLink(res.release_url))}" target="_blank" rel="noopener">Open release page</a>` : ''}
        </div>
        <div id="update-action-status" class="text-[11px] text-slate-400"></div>
      </div>`;
  } catch (err) {
    target.textContent = err.message;
  }
}

async function downloadUpdate() {
  const status = document.getElementById('update-action-status');
  if (status) status.textContent = 'Downloading the installer from GitHub...';
  try {
    const res = await api('/system/update/download', { method: 'POST', body: '{}' });
    downloadedUpdateInfo = res;
    if (!status) return;
    status.innerHTML = `${uiEscape(res.message)} <button type="button" onclick="installUpdate()" class="text-indigo-300 underline font-semibold ml-1">Install now</button>`;
  } catch (err) {
    if (status) status.textContent = err.message;
  }
}

async function installUpdate() {
  const status = document.getElementById('update-action-status');
  if (!downloadedUpdateInfo) {
    return alert('Download the update first.');
  }
  if (!confirm('Install this update now? Back up the database first. The app may close while files are replaced.')) return;
  if (status) status.textContent = 'Starting the installer...';
  try {
    const res = await api('/system/update/install', { method: 'POST', body: '{}' });
    if (status) status.textContent = res.message;
    if (res.manual) alert(res.message);
  } catch (err) {
    if (status) status.textContent = err.message;
  }
}

async function maybeAutoCheckUpdates() {
  if (typeof currentUser === 'undefined' || !currentUser || currentUser.role !== 'admin') return;
  const last = Number(localStorage.getItem('nexuzy_update_checked_at') || 0);
  if (Date.now() - last < 24 * 60 * 60 * 1000) return;
  try {
    const res = await api('/system/update-check');
    if (res.checked) {
      localStorage.setItem('nexuzy_update_checked_at', String(Date.now()));
      if (res.update_available) showUpdateBanner(res);
    }
  } catch (err) {
    // Update checks are optional; hotel operations continue without internet.
  }
}

// Switches the staff listener between HTTP and plain HTTPS. The certificate is
// self-signed (a private LAN address cannot get a public one), so the page
// reloads onto the new scheme and each device accepts the warning once.
async function toggleLanHttps() {
  const button = document.getElementById('lan-https-btn');
  const turningOff = button && /off/i.test(button.textContent);
  const question = turningOff
    ? 'Switch staff devices back to plain HTTP? Passwords will travel unencrypted on the hotel network.'
    : 'Turn on HTTPS for staff devices? Each device shows a certificate warning once until it is trusted.';
  if (!confirm(question)) return;
  if (button) { button.disabled = true; button.textContent = 'Applying...'; }
  try {
    const res = await api('/network/https', {
      method: 'POST',
      body: JSON.stringify({ enabled: !turningOff })
    });
    alert(res.message);
    const port = (res.status && res.status.staff_port) || location.port;
    const scheme = turningOff ? 'http' : 'https';
    window.location.href = `${scheme}://${location.hostname}:${port}`;
  } catch (err) {
    alert(`Could not switch HTTPS: ${err.message}`);
    if (button) button.disabled = false;
    if (typeof loadLanSettings === 'function') loadLanSettings();
  }
}
