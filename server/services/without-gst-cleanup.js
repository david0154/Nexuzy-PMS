// Auto-delete Without GST records 20 minutes after checkout.
//
// Rules:
//  - Only properties with without_gst_auto_delete_enabled = 1 are touched.
//  - Only checked-out stays whose bill/folio/invoice is strictly Without GST
//    are removed. With GST and Including GST data is never deleted.
//  - A Without GST record is kept for 20 minutes after checkout, then cleanup
//    runs at checkout + 20 minutes and again every 20 minutes.
//  - The hotel profile, rooms, chart of accounts and other master data stay.
//  - A short audit entry is written without guest name, phone or email.
const { v4: uuidv4 } = require('uuid');
const db = require('../config/database');
const {
  hasWithoutGstAdjustment,
  hasIncludingGstAdjustment,
  recalcFolio
} = require('./billing');

const RETENTION_MINUTES = 20;
const RETENTION_MS = RETENTION_MINUTES * 60 * 1000;
// Sweep every minute so a timer lost to a server restart still removes the
// record close to checkout + 20 minutes instead of waiting for another
// 20-minute sweep tick.
const CHECK_INTERVAL_MS = 60 * 1000;
const propertyTimers = new Set();
let intervalTimer = null;
let started = false;

function placeholders(list) {
  return list.map(() => '?').join(',');
}

function unique(list) {
  return [...new Set(list.filter(Boolean))];
}

function parseDbTime(value) {
  if (!value) return null;
  const text = String(value).trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(text);
  if (match) {
    return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]),
      Number(match[4]), Number(match[5]), Number(match[6]));
  }
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? null : parsed;
}

function cutoffText(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

async function safeRun(conn, sql, params = []) {
  try {
    await conn.run(sql, params);
  } catch (err) {
    if (/no such table/i.test(err.message)) return;
    throw err;
  }
}

async function safeAll(conn, sql, params = []) {
  try {
    return await conn.all(sql, params);
  } catch (err) {
    if (/no such table/i.test(err.message)) return [];
    throw err;
  }
}

async function safeGet(conn, sql, params = []) {
  try {
    return await conn.get(sql, params);
  } catch (err) {
    if (/no such table/i.test(err.message)) return null;
    throw err;
  }
}

async function deleteIn(conn, table, column, ids) {
  const clean = unique(ids);
  if (!clean.length) return 0;
  const result = await safeRun(conn, `DELETE FROM ${table} WHERE ${column} IN (${placeholders(clean)})`, clean);
  return result ? Number(result.changes || 0) : 0;
}

async function deleteJournals(conn, sourceIds) {
  let ids = unique(sourceIds);
  if (!ids.length) return;
  // A reversal journal points at the original journal through source_id. Walk
  // once more so reversal rows of a deleted without-GST voucher go too.
  const journals = await safeAll(conn,
    `SELECT id, source_id FROM journal_entries WHERE source_id IN (${placeholders(ids)})`,
    ids
  );
  if (!journals.length) return;
  const journalIds = unique(journals.map(row => row.id));
  const reversals = await safeAll(conn,
    `SELECT id FROM journal_entries
     WHERE source_id IN (${placeholders(journalIds)})
        OR reversal_of IN (${placeholders(journalIds)})
        OR id IN (${placeholders(journalIds)})`,
    [...journalIds, ...journalIds, ...journalIds]
  );
  const allJournalIds = unique([...journalIds, ...reversals.map(row => row.id)]);
  await deleteIn(conn, 'journal_lines', 'journal_entry_id', allJournalIds);
  await deleteIn(conn, 'journal_entries', 'id', allJournalIds);
}

async function deleteSupportRows(conn, propertyId, ids) {
  const clean = unique(ids);
  if (!clean.length) return;
  await safeRun(conn,
    `DELETE FROM notifications WHERE property_id = ? AND entity_id IN (${placeholders(clean)})`,
    [propertyId, ...clean]
  );
  await safeRun(conn,
    `DELETE FROM audit_logs WHERE property_id = ? AND entity_id IN (${placeholders(clean)})`,
    [propertyId, ...clean]
  );
  await safeRun(conn,
    `DELETE FROM idempotency_records WHERE property_id = ? AND reference_id IN (${placeholders(clean)})`,
    [propertyId, ...clean]
  );
}

async function isStayWithoutGst(conn, stayId) {
  const folios = await safeAll(conn, 'SELECT * FROM folios WHERE stay_id = ?', [stayId]);
  if (!folios.length) return false;
  let sawWithout = false;
  for (const folio of folios) {
    const entries = await safeAll(conn, 'SELECT * FROM folio_entries WHERE folio_id = ?', [folio.id]);
    if (hasIncludingGstAdjustment(entries)) return false;
    if (hasWithoutGstAdjustment(entries)) sawWithout = true;
    const invoices = await safeAll(conn, 'SELECT * FROM invoices WHERE folio_id = ?', [folio.id]);
    for (const invoice of invoices) {
      // Any With GST, Including GST or other bill on the folio protects the
      // whole stay from auto-delete.
      if (String(invoice.billing_mode || 'with_gst') !== 'without_gst') return false;
      sawWithout = true;
    }
  }
  return sawWithout;
}

async function deleteOrphanGuest(conn, guestId, propertyId, summary) {
  if (!guestId) return;
  const checks = [
    ['stays', 'primary_guest_id'],
    ['reservations', 'guest_id'],
    ['group_room_reservations', 'guest_id'],
    ['invoices', 'guest_id'],
    ['room_allocations', 'guest_id'],
    ['guest_sessions', 'guest_id'],
    ['guest_requests', 'guest_id'],
    ['gstin_audit_log', 'guest_id']
  ];
  for (const [table, column] of checks) {
    try {
      const row = await conn.get(`SELECT 1 AS found FROM ${table} WHERE ${column} = ? LIMIT 1`, [guestId]);
      if (row) return;
    } catch (err) {
      if (!/no such table|no such column/i.test(err.message)) throw err;
    }
  }
  try {
    const result = await conn.run('DELETE FROM guests WHERE id = ? AND property_id = ?', [guestId, propertyId]);
    if (result && Number(result.changes || 0) > 0) summary.deleted_guests += 1;
  } catch (err) {
    if (!/no such table|no such column/i.test(err.message)) throw err;
  }
}

async function purgeStayRecords(conn, stay, context) {
  const { propertyId, summary, nowMs, cutoff, skipGroupSlot = false } = context;
  const folios = await safeAll(conn, 'SELECT * FROM folios WHERE stay_id = ?', [stay.id]);
  const folioIds = folios.map(row => row.id);
  const invoiceIds = folioIds.length
    ? unique((await safeAll(conn,
      `SELECT id FROM invoices WHERE folio_id IN (${placeholders(folioIds)})`, folioIds)).map(row => row.id))
    : [];
  const paymentRows = folioIds.length
    ? await safeAll(conn, `SELECT id FROM payments WHERE folio_id IN (${placeholders(folioIds)})`, folioIds)
    : [];
  const paymentIds = unique(paymentRows.map(row => row.id));
  const refundRows = await safeAll(conn,
    `SELECT id FROM payment_refunds
     WHERE folio_id IN (${folioIds.length ? placeholders(folioIds) : "''"})
        OR payment_id IN (${paymentIds.length ? placeholders(paymentIds) : "''"})`,
    [...folioIds, ...paymentIds]
  );
  const refundIds = unique(refundRows.map(row => row.id));
  const transferRows = folioIds.length
    ? await safeAll(conn,
      `SELECT * FROM folio_transfers
       WHERE source_folio_id IN (${placeholders(folioIds)})
          OR destination_folio_id IN (${placeholders(folioIds)})`,
      [...folioIds, ...folioIds])
    : [];
  const transferIds = unique(transferRows.map(row => row.id));
  const otherFolios = unique(transferRows.flatMap(row => [row.source_folio_id, row.destination_folio_id]))
    .filter(id => id && !folioIds.includes(id));

  const generatedBills = await safeAll(conn,
    `SELECT id FROM generated_bills WHERE stay_id = ?
       OR primary_folio_id IN (${folioIds.length ? placeholders(folioIds) : "''"})`,
    [stay.id, ...folioIds]
  );
  const billIds = unique(generatedBills.map(row => row.id));
  const snapshots = await safeAll(conn,
    `SELECT id FROM checkout_snapshots WHERE stay_id = ?
       OR folio_id IN (${folioIds.length ? placeholders(folioIds) : "''"})`,
    [stay.id, ...folioIds]
  );
  const snapshotIds = unique(snapshots.map(row => row.id));
  const orderRows = await safeAll(conn, 'SELECT id FROM restaurant_orders WHERE stay_id = ?', [stay.id]);
  const orderIds = unique(orderRows.map(row => row.id));
  const documentRows = folioIds.length
    ? await safeAll(conn, `SELECT id FROM booking_documents WHERE folio_id IN (${placeholders(folioIds)})`, folioIds)
    : [];
  const documentIds = unique(documentRows.map(row => row.id));
  const allocationRows = await safeAll(conn, 'SELECT id FROM group_advance_allocations WHERE folio_id IN (' +
    (folioIds.length ? placeholders(folioIds) : "''") + ') OR room_slot_id = ?',
  [...folioIds, stay.group_room_reservation_id || '']);
  const allocationIds = unique(allocationRows.map(row => row.id));
  const sessionRows = await safeAll(conn, 'SELECT guest_id FROM guest_sessions WHERE stay_id = ?', [stay.id]);
  const guestIds = unique([stay.primary_guest_id, ...sessionRows.map(row => row.guest_id)]);

  const allIds = unique([
    stay.id, stay.reservation_id, stay.group_room_reservation_id,
    ...folioIds, ...invoiceIds, ...paymentIds, ...refundIds, ...transferIds,
    ...billIds, ...snapshotIds, ...orderIds, ...documentIds, ...allocationIds
  ]);

  // Transfer entries in a surviving master folio and their accounting must go
  // with the transfer row, otherwise the group master keeps a phantom credit.
  for (const transfer of transferRows) {
    await deleteJournals(conn, [transfer.id]);
    await safeRun(conn, "DELETE FROM folio_entries WHERE reference_type = 'folio_transfer' AND reference_id = ?", [transfer.id]);
  }
  await deleteIn(conn, 'folio_transfers', 'id', transferIds);

  await deleteJournals(conn, [...invoiceIds, ...paymentIds, ...refundIds, ...transferIds]);

  // Invoice-linked history and generated bills.
  await deleteIn(conn, 'invoice_amendments', 'invoice_id', invoiceIds);
  await deleteIn(conn, 'generated_bill_sources', 'bill_id', billIds);
  if (folioIds.length) {
    await deleteIn(conn, 'generated_bill_sources', 'folio_id', folioIds);
  }
  await deleteIn(conn, 'generated_bills', 'id', billIds);
  await deleteIn(conn, 'gstin_audit_log', 'invoice_id', invoiceIds);
  if (folioIds.length) await deleteIn(conn, 'gstin_audit_log', 'folio_id', folioIds);
  await deleteIn(conn, 'invoices', 'id', invoiceIds);

  // Refunds first (they reference payments), then payments.
  await deleteIn(conn, 'payment_refunds', 'id', refundIds);
  await deleteIn(conn, 'payments', 'id', paymentIds);

  // Stay-linked operational rows.
  await deleteIn(conn, 'restaurant_order_items', 'order_id', orderIds);
  await deleteIn(conn, 'kitchen_tickets', 'order_id', orderIds);
  await deleteIn(conn, 'order_items', 'order_id', orderIds);
  if (orderIds.length) {
    try {
      await conn.run(`DELETE FROM restaurant_bookings WHERE order_id IN (${placeholders(orderIds)})`, orderIds);
    } catch (err) {
      if (!/no such table|no such column/i.test(err.message)) throw err;
    }
  }
  await deleteIn(conn, 'restaurant_orders', 'id', orderIds);
  await deleteIn(conn, 'guest_requests', 'stay_id', [stay.id]);
  await deleteIn(conn, 'guest_sessions', 'stay_id', [stay.id]);
  await deleteIn(conn, 'room_allocations', 'stay_id', [stay.id]);
  await deleteIn(conn, 'checkout_snapshots', 'id', snapshotIds);
  await deleteIn(conn, 'booking_documents', 'id', documentIds);
  await deleteIn(conn, 'group_advance_allocations', 'id', allocationIds);
  await deleteIn(conn, 'folio_entries', 'folio_id', folioIds);
  await deleteIn(conn, 'folios', 'id', folioIds);
  await deleteIn(conn, 'stays', 'id', [stay.id]);
  summary.deleted_stays += 1;
  summary.deleted_folios += folioIds.length;
  summary.deleted_invoices += invoiceIds.length;
  summary.deleted_payments += paymentIds.length;

  // Group room slot belongs to the deleted stay.
  if (stay.group_room_reservation_id && !skipGroupSlot) {
    const slot = await safeGet(conn, 'SELECT * FROM group_room_reservations WHERE id = ?', [stay.group_room_reservation_id]);
    await deleteIn(conn, 'group_room_reservations', 'id', [stay.group_room_reservation_id]);
    if (slot) {
      const group = await safeGet(conn, 'SELECT * FROM group_reservations WHERE id = ?', [slot.group_id]);
      if (group) {
        const counts = await conn.get(
          "SELECT COUNT(*) AS n FROM group_room_reservations WHERE group_id = ? AND status != 'cancelled'",
          [group.id]
        );
        const remaining = Number(counts && counts.n) || 0;
        await conn.run('UPDATE group_reservations SET total_rooms = ? WHERE id = ? AND property_id = ?',
          [remaining, group.id, propertyId]);
        try {
          const groupBilling = require('./group-billing');
          await groupBilling.refreshGroupStatusConn(conn, group.id, propertyId);
          await groupBilling.updateDepositAllocated(conn, group.id);
        } catch (err) { /* status refresh is best effort */ }
      }
    }
  }

  // Reservation header and its advance/OTA/booking rows go when no other stay
  // remains for that reservation.
  if (stay.reservation_id) {
    const remainingStays = await conn.get(
      "SELECT COUNT(*) AS n FROM stays WHERE reservation_id = ? AND status != 'cancelled'",
      [stay.reservation_id]
    );
    if (Number(remainingStays && remainingStays.n) === 0) {
      const reservation = await safeGet(conn, 'SELECT * FROM reservations WHERE id = ?', [stay.reservation_id]);
      if (reservation) {
        const resPaymentRows = await safeAll(conn, 'SELECT id FROM payments WHERE reservation_id = ?', [reservation.id]);
        const resPaymentIds = unique(resPaymentRows.map(row => row.id));
        const resRefundRows = await safeAll(conn, 'SELECT id FROM payment_refunds WHERE reservation_id = ?', [reservation.id]);
        const resRefundIds = unique(resRefundRows.map(row => row.id));
        const resDocRows = await safeAll(conn, 'SELECT id FROM booking_documents WHERE reservation_id = ?', [reservation.id]);
        const resDocIds = unique(resDocRows.map(row => row.id));
        const resAllocRows = await safeAll(conn, 'SELECT id FROM group_advance_allocations WHERE reference_id = ?', [reservation.id]);
        const resAllocIds = unique(resAllocRows.map(row => row.id));
        await deleteJournals(conn, [...resPaymentIds, ...resRefundIds]);
        await deleteIn(conn, 'payment_refunds', 'reservation_id', [reservation.id]);
        await deleteIn(conn, 'payments', 'reservation_id', [reservation.id]);
        await deleteIn(conn, 'ota_settlements', 'reservation_id', [reservation.id]);
        await deleteIn(conn, 'booking_documents', 'id', resDocIds);
        await deleteIn(conn, 'room_allocations', 'reservation_id', [reservation.id]);
        await deleteIn(conn, 'group_advance_allocations', 'id', resAllocIds);
        await deleteIn(conn, 'gstin_audit_log', 'reservation_id', [reservation.id]);
        await safeRun(conn, 'DELETE FROM reservations WHERE id = ? AND property_id = ?', [reservation.id, propertyId]);
        summary.deleted_reservations += 1;
        guestIds.push(reservation.guest_id);
        await deleteSupportRows(conn, propertyId, [reservation.id, ...resPaymentIds, ...resRefundIds, ...resDocIds]);
      }
    }
  }

  await deleteSupportRows(conn, propertyId, allIds);
  for (const guestId of unique(guestIds)) {
    await deleteOrphanGuest(conn, guestId, propertyId, summary);
  }

  // A surviving master folio must show its true balance after the removed
  // transfer entries.
  for (const folioId of otherFolios) {
    try { await recalcFolio(conn, folioId); } catch (err) { /* best effort */ }
  }

  // Keep references used in the unused `nowMs`/`cutoff` context for future
  // policy tweaks; no runtime effect here.
  void nowMs;
  void cutoff;
}

async function groupIsReadyForCleanup(conn, group, cutoff, nowMs) {
  const rooms = await safeAll(conn, 'SELECT * FROM group_room_reservations WHERE group_id = ?', [group.id]);
  const active = rooms.filter(room => room.status !== 'cancelled');
  if (!active.length) return false;
  for (const room of active) {
    if (room.status !== 'checked_out' || !room.stay_id) return false;
    const stay = await safeGet(conn, 'SELECT * FROM stays WHERE id = ?', [room.stay_id]);
    if (!stay || stay.status !== 'checked_out') return false;
    const outMs = parseDbTime(stay.actual_check_out_time);
    if (outMs === null || outMs > nowMs) return false;
    if (!(await isStayWithoutGst(conn, stay.id))) return false;
  }
  if (group.master_folio_id) {
    const master = await safeGet(conn, 'SELECT * FROM folios WHERE id = ?', [group.master_folio_id]);
    if (master) {
      const entries = await safeAll(conn, 'SELECT * FROM folio_entries WHERE folio_id = ?', [master.id]);
      if (hasIncludingGstAdjustment(entries)) return false;
      if (entries.some(entry => entry.department === 'room_rent') && !hasWithoutGstAdjustment(entries)) return false;
      const invoices = await safeAll(conn, 'SELECT * FROM invoices WHERE folio_id = ?', [master.id]);
      if (invoices.some(invoice => String(invoice.billing_mode || 'with_gst') !== 'without_gst')) return false;
    }
  }
  return true;
}

async function purgeGroupCompletely(conn, group, propertyId, context, stayRows) {
  const { summary } = context;
  const rooms = await safeAll(conn, 'SELECT * FROM group_room_reservations WHERE group_id = ?', [group.id]);
  const roomIds = rooms.map(row => row.id);
  const stayIds = unique(rooms.map(row => row.stay_id));
  const guestIds = unique(rooms.map(row => row.guest_id));

  // Remove each room's stay graph first (stays reference group room slots).
  for (const stay of stayRows) {
    if (!stay) continue;
    guestIds.push(stay.primary_guest_id);
    await purgeStayRecords(conn, stay, { ...context, skipGroupSlot: true });
  }

  const folioRows = await safeAll(conn,
    `SELECT id FROM folios WHERE group_reservation_id = ?
       OR id = ?`, [group.id, group.master_folio_id || '']);
  const folioIds = unique(folioRows.map(row => row.id));
  const invoiceIds = folioIds.length
    ? unique((await safeAll(conn,
      `SELECT id FROM invoices WHERE folio_id IN (${placeholders(folioIds)})`, folioIds)).map(row => row.id))
    : [];
  const paymentRows = await safeAll(conn,
    `SELECT id FROM payments WHERE group_id = ?
       OR folio_id IN (${folioIds.length ? placeholders(folioIds) : "''"})`,
    [group.id, ...folioIds]);
  const paymentIds = unique(paymentRows.map(row => row.id));
  const refundRows = await safeAll(conn,
    `SELECT id FROM payment_refunds WHERE group_id = ?
       OR folio_id IN (${folioIds.length ? placeholders(folioIds) : "''"})
       OR payment_id IN (${paymentIds.length ? placeholders(paymentIds) : "''"})`,
    [group.id, ...folioIds, ...paymentIds]);
  const refundIds = unique(refundRows.map(row => row.id));
  const transferRows = await safeAll(conn, 'SELECT id FROM folio_transfers WHERE group_id = ?', [group.id]);
  const transferIds = unique(transferRows.map(row => row.id));
  const billRows = await safeAll(conn,
    `SELECT id FROM generated_bills WHERE group_id = ?
       OR primary_folio_id IN (${folioIds.length ? placeholders(folioIds) : "''"})`,
    [group.id, ...folioIds]);
  const billIds = unique(billRows.map(row => row.id));
  const documentRows = await safeAll(conn,
    `SELECT id FROM booking_documents WHERE group_id = ?
       OR folio_id IN (${folioIds.length ? placeholders(folioIds) : "''"})`,
    [group.id, ...folioIds]);
  const documentIds = unique(documentRows.map(row => row.id));
  const snapshotRows = folioIds.length || stayIds.length
    ? await safeAll(conn,
      `SELECT id FROM checkout_snapshots
       WHERE folio_id IN (${folioIds.length ? placeholders(folioIds) : "''"})
          OR stay_id IN (${stayIds.length ? placeholders(stayIds) : "''"})`,
      [...folioIds, ...stayIds])
    : [];
  const snapshotIds = unique(snapshotRows.map(row => row.id));
  const allocRows = await safeAll(conn, 'SELECT id FROM group_advance_allocations WHERE group_id = ?', [group.id]);
  const allocIds = unique(allocRows.map(row => row.id));
  const settlementRows = await safeAll(conn, 'SELECT id FROM group_settlement_snapshots WHERE group_id = ?', [group.id]);
  const settlementIds = unique(settlementRows.map(row => row.id));

  await deleteJournals(conn, [...invoiceIds, ...paymentIds, ...refundIds, ...transferIds]);
  await deleteIn(conn, 'folio_entries', 'folio_id', folioIds);
  await deleteIn(conn, 'folio_transfers', 'group_id', [group.id]);
  await deleteIn(conn, 'invoice_amendments', 'invoice_id', invoiceIds);
  await deleteIn(conn, 'generated_bill_sources', 'bill_id', billIds);
  if (folioIds.length) await deleteIn(conn, 'generated_bill_sources', 'folio_id', folioIds);
  await deleteIn(conn, 'generated_bills', 'id', billIds);
  await deleteIn(conn, 'gstin_audit_log', 'group_id', [group.id]);
  await deleteIn(conn, 'gstin_audit_log', 'invoice_id', invoiceIds);
  if (folioIds.length) await deleteIn(conn, 'gstin_audit_log', 'folio_id', folioIds);
  await deleteIn(conn, 'invoices', 'id', invoiceIds);
  await deleteIn(conn, 'payment_refunds', 'id', refundIds);
  await deleteIn(conn, 'payments', 'id', paymentIds);
  // Child rows that reference folios or room slots must go before them.
  await deleteIn(conn, 'checkout_snapshots', 'id', snapshotIds);
  await deleteIn(conn, 'booking_documents', 'id', documentIds);
  await deleteIn(conn, 'group_advance_allocations', 'id', allocIds);
  await deleteIn(conn, 'group_settlement_snapshots', 'id', settlementIds);
  await deleteIn(conn, 'folios', 'id', folioIds);
  await deleteIn(conn, 'group_room_reservations', 'group_id', [group.id]);
  await safeRun(conn, 'DELETE FROM group_reservations WHERE id = ? AND property_id = ?', [group.id, propertyId]);

  summary.deleted_folios += folioIds.length;
  summary.deleted_invoices += invoiceIds.length;
  summary.deleted_payments += paymentIds.length;
  summary.deleted_groups += 1;

  await deleteSupportRows(conn, propertyId, [
    group.id, ...roomIds, ...stayIds, ...folioIds, ...invoiceIds,
    ...paymentIds, ...refundIds, ...transferIds, ...billIds, ...documentIds, ...snapshotIds, ...allocIds, ...settlementIds
  ]);
  for (const guestId of unique(guestIds)) {
    await deleteOrphanGuest(conn, guestId, propertyId, summary);
  }
}

async function runForProperty(propertyId, options = {}) {
  const nowMs = options.now instanceof Date
    ? options.now.getTime()
    : (typeof options.now === 'number' ? options.now : (options.now ? Date.parse(options.now) : Date.now()));
  const retentionMinutes = Number(options.retentionMinutes) > 0 ? Number(options.retentionMinutes) : RETENTION_MINUTES;
  const property = await db.get('SELECT * FROM properties WHERE id = ?', [propertyId]);
  if (!property || Number(property.without_gst_auto_delete_enabled || 0) !== 1) {
    return {
      property_id: propertyId, cutoff: cutoffText(nowMs - retentionMinutes * 60 * 1000),
      deleted_stays: 0, deleted_groups: 0, deleted_reservations: 0, deleted_folios: 0,
      deleted_invoices: 0, deleted_payments: 0, deleted_guests: 0
    };
  }
  let summary;
  await db.transaction(async (tx) => {
    summary = await processPropertyTx(tx, propertyId, { nowMs, retentionMinutes });
  });
  if (summary.deleted_stays || summary.deleted_groups || summary.deleted_reservations || summary.deleted_folios || summary.deleted_invoices || summary.deleted_payments) {
    const details = JSON.stringify({
      cutoff: summary.cutoff,
      retention_minutes: retentionMinutes,
      deleted_stays: summary.deleted_stays,
      deleted_groups: summary.deleted_groups,
      deleted_reservations: summary.deleted_reservations,
      deleted_folios: summary.deleted_folios,
      deleted_invoices: summary.deleted_invoices,
      deleted_payments: summary.deleted_payments,
      deleted_guests: summary.deleted_guests,
      note: 'Without GST records removed 20 minutes after checkout'
    });
    await db.run(
      `INSERT INTO audit_logs (id, property_id, user_id, action, entity_type, entity_id, details)
       VALUES (?, ?, NULL, 'WITHOUT_GST_AUTO_CLEANUP', 'property', ?, ?)`,
      [uuidv4(), propertyId, propertyId, details]
    ).catch(() => null);
    // Tell open screens (Reservations, Folios, GST Reports) that the retained
    // records are now gone, so they do not keep showing stale rows.
    try {
      require('../realtime').publish({
        propertyId,
        entity: 'without_gst_cleanup',
        action: 'DELETE'
      });
    } catch (err) { /* live refresh is best effort */ }
  }
  return summary;
}

// Separate copy that accepts the transaction connection explicitly. Keeping
// queries on `tx` is required because database.js gives a transaction a
// dedicated connection.
async function processPropertyTx(tx, propertyId, { nowMs, retentionMinutes }) {
  const summary = {
    property_id: propertyId,
    cutoff: cutoffText(nowMs - retentionMinutes * 60 * 1000),
    deleted_stays: 0,
    deleted_groups: 0,
    deleted_reservations: 0,
    deleted_folios: 0,
    deleted_invoices: 0,
    deleted_payments: 0,
    deleted_guests: 0
  };
  const cutoffMs = nowMs - retentionMinutes * 60 * 1000;
  const completedGroups = await safeAll(tx, "SELECT * FROM group_reservations WHERE property_id = ? AND status = 'completed'", [propertyId]);
  for (const group of completedGroups) {
    if (!(await groupIsReadyForCleanup(tx, group, summary.cutoff, cutoffMs))) continue;
    const rooms = await safeAll(tx, 'SELECT * FROM group_room_reservations WHERE group_id = ?', [group.id]);
    const stays = [];
    for (const room of rooms) {
      if (!room.stay_id) continue;
      const stay = await safeGet(tx, 'SELECT * FROM stays WHERE id = ?', [room.stay_id]);
      if (stay && stay.status === 'checked_out') stays.push(stay);
    }
    if (!stays.length) continue;
    await purgeGroupCompletely(tx, group, propertyId, { propertyId, summary, nowMs, cutoff: cutoffMs }, stays);
  }

  const candidates = await safeAll(tx,
    "SELECT * FROM stays WHERE property_id = ? AND status = 'checked_out' AND actual_check_out_time IS NOT NULL",
    [propertyId]);
  const seen = new Set();
  for (const stay of candidates) {
    if (seen.has(stay.id)) continue;
    seen.add(stay.id);
    const fresh = await safeGet(tx, 'SELECT * FROM stays WHERE id = ?', [stay.id]);
    if (!fresh || fresh.status !== 'checked_out') continue;
    const outMs = parseDbTime(fresh.actual_check_out_time);
    if (outMs === null || outMs > cutoffMs) continue;
    if (!(await isStayWithoutGst(tx, fresh.id))) continue;
    let group = null;
    if (fresh.group_room_reservation_id) {
      const slot = await safeGet(tx, 'SELECT * FROM group_room_reservations WHERE id = ?', [fresh.group_room_reservation_id]);
      if (slot) group = await safeGet(tx, 'SELECT * FROM group_reservations WHERE id = ?', [slot.group_id]);
    }
    await purgeStayRecords(tx, fresh, { propertyId, summary, nowMs, cutoff: cutoffMs });
    if (group) {
      const remaining = await safeGet(tx,
        "SELECT COUNT(*) AS n FROM group_room_reservations WHERE group_id = ? AND status != 'cancelled'",
        [group.id]);
      if (Number(remaining && remaining.n) === 0) {
        const freshGroup = await safeGet(tx, 'SELECT * FROM group_reservations WHERE id = ?', [group.id]);
        if (freshGroup) await purgeGroupCompletely(tx, freshGroup, propertyId, { propertyId, summary, nowMs, cutoff: cutoffMs }, []);
      }
    }
  }
  return summary;
}

async function runCleanup(options = {}) {
  const nowMs = options.now instanceof Date
    ? options.now.getTime()
    : (typeof options.now === 'number' ? options.now : (options.now ? Date.parse(options.now) : Date.now()));
  const retentionMinutes = Number(options.retentionMinutes) > 0 ? Number(options.retentionMinutes) : RETENTION_MINUTES;
  let properties;
  if (options.propertyId) {
    properties = [{ id: options.propertyId }];
  } else {
    properties = await db.all('SELECT id FROM properties WHERE COALESCE(without_gst_auto_delete_enabled, 0) = 1');
  }
  const totals = {
    properties: 0, deleted_stays: 0, deleted_groups: 0, deleted_reservations: 0,
    deleted_folios: 0, deleted_invoices: 0, deleted_payments: 0, deleted_guests: 0,
    runs: []
  };
  for (const property of properties) {
    try {
      const summary = await runForProperty(property.id, { now: nowMs, retentionMinutes });
      totals.runs.push(summary);
      if (summary.deleted_stays || summary.deleted_groups || summary.deleted_reservations) totals.properties += 1;
      for (const key of ['deleted_stays', 'deleted_groups', 'deleted_reservations', 'deleted_folios', 'deleted_invoices', 'deleted_payments', 'deleted_guests']) {
        totals[key] += Number(summary[key] || 0);
      }
    } catch (err) {
      console.warn(`Without GST cleanup failed for property ${property.id}: ${err.message}`);
    }
  }
  return totals;
}

async function runAll(options = {}) {
  return runCleanup(options);
}

// Called after a successful checkout. The retained record is removed after
// 20 minutes, and a periodic sweep catches anything left by a restart.
function notifyCheckout(propertyId, options = {}) {
  if (!propertyId) return;
  const delay = Number(options.delayMs) >= 0 ? Number(options.delayMs) : RETENTION_MS;
  // Every checkout gets its own 20-minute timer, so a later Without GST
  // checkout is not delayed by an earlier checkout's timer for the property.
  const timer = setTimeout(async () => {
    propertyTimers.delete(timer);
    try {
      const summary = await runForProperty(propertyId);
      if (summary.deleted_stays || summary.deleted_groups || summary.deleted_reservations) {
        console.log(`  Without GST auto-cleanup: ${summary.deleted_stays} stay(s), ${summary.deleted_groups} group(s), ${summary.deleted_reservations} reservation(s) removed for property ${propertyId}`);
      }
    } catch (err) {
      console.warn(`Without GST auto-cleanup failed: ${err.message}`);
    }
  }, Math.max(0, delay));
  if (timer.unref) timer.unref();
  propertyTimers.add(timer);
}

function start() {
  if (started) return;
  started = true;
  runAll().catch((err) => console.warn(`Without GST startup cleanup failed: ${err.message}`));
  intervalTimer = setInterval(() => {
    runAll().catch((err) => console.warn(`Without GST periodic cleanup failed: ${err.message}`));
  }, CHECK_INTERVAL_MS);
  if (intervalTimer.unref) intervalTimer.unref();
}

function stop() {
  started = false;
  if (intervalTimer) clearInterval(intervalTimer);
  intervalTimer = null;
  for (const timer of propertyTimers) clearTimeout(timer);
  propertyTimers.clear();
}

module.exports = {
  RETENTION_MINUTES,
  RETENTION_MS,
  CHECK_INTERVAL_MS,
  runCleanup,
  runAll,
  runForProperty,
  isStayWithoutGst,
  notifyCheckout,
  start,
  stop,
  parseDbTime
};
