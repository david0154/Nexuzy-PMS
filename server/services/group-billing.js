// Group checkout, balance transfer, advance allocation and settlement.
// All money movements stay inside the existing folio, payment, document and
// accounting ledgers. Nothing here edits a locked invoice or deletes history.

const { v4: uuidv4 } = require('uuid');
const {
  round2, recalcFolio, allocateAdvanceToFolio, recordPayment,
  buildCheckoutPreview, requestedBillingMode, entriesForBillingMode,
  hasWithoutGstAdjustment, hasIncludingGstAdjustment, includedTaxOn
} = require('./billing');
const { nextDocumentNumber, insertDocument } = require('./documents');
const accounting = require('./accounting');

const METHODS = ['cash', 'card', 'upi', 'bank_transfer', 'cheque', 'other'];
const ROOM_METHODS = ['cash', 'upi', 'card', 'bank_transfer'];

function cleanMethod(value, fallback = 'cash') {
  const method = String(value || '').trim().toLowerCase();
  return METHODS.includes(method) ? method : fallback;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function nights(from, to) {
  const a = Date.parse(`${String(from || '').slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${String(to || '').slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return 1;
  return Math.max(1, Math.round((b - a) / 86400000));
}

function fail(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

async function getGroup(conn, groupId, propertyId) {
  const group = await conn.get(
    'SELECT * FROM group_reservations WHERE id = ? AND property_id = ?',
    [groupId, propertyId]
  );
  if (!group) throw fail('Group reservation not found', 404);
  return group;
}

async function getGroupRoom(conn, groupId, roomId) {
  const room = await conn.get(
    `SELECT gr.*, r.room_number, r.room_type_id AS physical_room_type_id,
            rt.name AS room_type_name, rt.tax_rate AS room_tax_rate
     FROM group_room_reservations gr
     JOIN room_types rt ON gr.room_type_id = rt.id
     LEFT JOIN rooms r ON gr.assigned_room_id = r.id
     WHERE gr.id = ? AND gr.group_id = ?`,
    [roomId, groupId]
  );
  if (!room) throw fail('Group room not found', 404);
  return room;
}

async function roomFolio(conn, room) {
  if (!room || !room.stay_id) return null;
  return conn.get(
    'SELECT * FROM folios WHERE stay_id = ? ORDER BY created_at DESC LIMIT 1',
    [room.stay_id]
  );
}

async function getMasterFolio(conn, group, propertyId) {
  if (!group.master_folio_id) return null;
  return conn.get('SELECT * FROM folios WHERE id = ? AND property_id = ?', [group.master_folio_id, propertyId]);
}

async function masterAdvanceAvailable(conn, group) {
  if (!group || !group.master_folio_id) return 0;
  const adv = await conn.get(
    `SELECT COALESCE(SUM(amount), 0) AS total FROM payments
     WHERE property_id = ? AND folio_id = ? AND payment_type = 'advance_deposit'
       AND COALESCE(status, 'posted') = 'posted'`,
    [group.property_id, group.master_folio_id]
  );
  const ref = await conn.get(
    'SELECT COALESCE(SUM(amount), 0) AS total FROM payment_refunds WHERE property_id = ? AND folio_id = ?',
    [group.property_id, group.master_folio_id]
  ).catch(() => ({ total: 0 }));
  return round2(Math.max(0, Number(adv.total) - Number(ref.total)));
}

async function activeRoomAllocation(conn, roomId) {
  const row = await conn.get(
    `SELECT COALESCE(SUM(allocation_amount), 0) AS total
     FROM group_advance_allocations
     WHERE room_slot_id = ? AND status = 'active'`,
    [roomId]
  );
  return round2(row ? row.total : 0);
}

async function activeRoomAllocationRow(conn, roomId) {
  return conn.get(
    `SELECT * FROM group_advance_allocations
     WHERE room_slot_id = ? AND status = 'active' ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    [roomId]
  );
}

async function reverseUnappliedRoomAllocations(conn, { propertyId, groupId, roomId, userId, reason }) {
  await conn.run(
    `UPDATE group_advance_allocations
     SET status = 'reversed', reversed_by = ?, reversed_at = CURRENT_TIMESTAMP, reversal_reason = ?
     WHERE property_id = ? AND group_id = ? AND room_slot_id = ? AND status = 'active' AND applied_at IS NULL`,
    [userId || null, reason || 'Allocation recalculated', propertyId, groupId, roomId]
  );
}

async function insertAllocation(conn, {
  propertyId, groupId, roomId, folioId = null, amount, type, referenceId = null,
  notes = null, status = 'active', appliedAt = null, userId = null
}) {
  const value = round2(amount);
  if (!(value > 0)) return null;
  const id = uuidv4();
  await conn.run(
    `INSERT INTO group_advance_allocations
     (id, property_id, group_id, room_slot_id, folio_id, allocation_amount, allocation_type,
      reference_id, notes, status, applied_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, propertyId, groupId, roomId, folioId, value, type, referenceId, notes, status, appliedAt, userId]
  );
  return id;
}

function splitEven(total, count) {
  const cents = Math.round(round2(total) * 100);
  if (!(cents > 0) || count <= 0) return Array(count).fill(0);
  const base = Math.floor(cents / count);
  const remainder = cents - base * count;
  return Array.from({ length: count }, (_, index) => (base + (index === count - 1 ? remainder : 0)) / 100);
}

async function redistributeAdvance(conn, {
  propertyId, groupId, userId = null, type = 'redistribution', notes = null, onlyReserved = true
} = {}) {
  const group = await getGroup(conn, groupId, propertyId);
  const available = await masterAdvanceAvailable(conn, group);
  const rooms = await conn.all(
    `SELECT gr.* FROM group_room_reservations gr
     WHERE gr.group_id = ? AND gr.status = 'reserved'
     ORDER BY gr.planned_check_in ASC, gr.rowid ASC`,
    [groupId]
  );
  const before = await activeReservedAllocations(conn, groupId);
  for (const room of rooms) {
    await reverseUnappliedRoomAllocations(conn, {
      propertyId, groupId, roomId: room.id, userId, reason: notes || 'Advance redistributed equally'
    });
  }
  const shares = splitEven(available, rooms.length);
  for (let i = 0; i < rooms.length; i += 1) {
    if (shares[i] > 0.004) {
      await insertAllocation(conn, {
        propertyId, groupId, roomId: rooms[i].id, amount: shares[i],
        type, referenceId: group.master_folio_id, notes: notes || 'Equal share of available group advance',
        userId
      });
    }
  }
  if (!rooms.length) {
    // No unoccupied eligible room. Nothing is consumed and the advance stays
    // unallocated on the master folio.
  }
  await recalcFolio(conn, group.master_folio_id).catch(() => null);
  const summary = await getAdvanceSummary(conn, groupId, propertyId);
  return { available, before, summary, room_count: rooms.length };
}

async function activeReservedAllocations(conn, groupId) {
  const row = await conn.get(
    `SELECT COALESCE(SUM(a.allocation_amount), 0) AS total
     FROM group_advance_allocations a
     JOIN group_room_reservations gr ON gr.id = a.room_slot_id
     WHERE a.group_id = ? AND a.status = 'active' AND a.applied_at IS NULL
       AND gr.status = 'reserved'`,
    [groupId]
  );
  return round2(row ? row.total : 0);
}

async function initializeGroupAdvances(conn, { propertyId, groupId, userId = null }) {
  const group = await getGroup(conn, groupId, propertyId);
  const available = await masterAdvanceAvailable(conn, group);
  if (!(available > 0)) return { available: 0, room_count: 0 };
  return redistributeAdvance(conn, {
    propertyId, groupId, userId, type: 'initial',
    notes: 'Initial equal group advance allocation'
  });
}

async function allocateManual(conn, {
  propertyId, groupId, roomReservationId, amount, userId = null, notes = null
}) {
  const group = await getGroup(conn, groupId, propertyId);
  const room = await getGroupRoom(conn, groupId, roomReservationId);
  if (['cancelled', 'checked_out'].includes(room.status)) {
    throw fail('Advance cannot be allocated to a cancelled or checked-out room.');
  }
  const target = round2(amount);
  if (!Number.isFinite(target) || target < 0) throw fail('Enter a valid advance allocation amount.');

  if (room.status === 'reserved') {
    const available = await masterAdvanceAvailable(conn, group);
    const reservedRooms = await conn.all(
      `SELECT id FROM group_room_reservations WHERE group_id = ? AND status = 'reserved' AND id != ?`,
      [groupId, room.id]
    );
    let others = 0;
    for (const other of reservedRooms) others = round2(others + await activeRoomAllocation(conn, other.id));
    const maxAllowed = round2(Math.max(0, available - others));
    if (target > maxAllowed + 0.004) {
      throw fail(`Allocation cannot exceed the available unallocated advance of ₹${maxAllowed.toFixed(2)}.`);
    }
    await reverseUnappliedRoomAllocations(conn, {
      propertyId, groupId, roomId: room.id, userId, reason: notes || 'Manual advance allocation'
    });
    if (target > 0.004) {
      await insertAllocation(conn, {
        propertyId, groupId, roomId: room.id, amount: target, type: 'manual',
        referenceId: group.master_folio_id, notes: notes || 'Manual advance allocation', userId
      });
    }
    return getAdvanceSummary(conn, groupId, propertyId);
  }

  // Checked-in room: money must actually move from the master advance.
  const folio = await roomFolio(conn, room);
  if (!folio) throw fail('Active room folio not found for this room.');
  const current = await activeRoomAllocation(conn, room.id);
  const additional = round2(target - current);
  if (additional < -0.004) {
    throw fail('Advance already applied to a checked-in room cannot be reduced silently. Use a transfer or adjustment workflow.');
  }
  if (additional > 0.004) {
    const available = await masterAdvanceAvailable(conn, group);
    if (additional > available + 0.004) {
      throw fail(`Only ₹${available.toFixed(2)} unallocated advance is available on the master folio.`);
    }
    const moved = await allocateAdvanceToFolio(conn, {
      propertyId, folioId: folio.id, groupId, sourceFolioId: group.master_folio_id,
      amount: additional, roomNumber: room.room_number, userId,
      notes: notes || `Manual advance allocation for Room ${room.room_number || ''}`.trim()
    });
    if (moved > 0.004) {
      await reverseUnappliedRoomAllocations(conn, {
        propertyId, groupId, roomId: room.id, userId, reason: 'Applied additional manual advance'
      });
      await insertAllocation(conn, {
        propertyId, groupId, roomId: room.id, folioId: folio.id, amount: moved, type: 'manual',
        referenceId: group.master_folio_id, notes: notes || 'Manual advance applied to room folio',
        status: 'active', appliedAt: new Date().toISOString().slice(0, 19).replace('T', ' '), userId
      });
      await updateDepositAllocated(conn, groupId);
      await recalcFolio(conn, folio.id);
      await recalcFolio(conn, group.master_folio_id);
    }
  }
  return getAdvanceSummary(conn, groupId, propertyId);
}

async function updateDepositAllocated(conn, groupId) {
  const row = await conn.get(
    `SELECT COALESCE(SUM(allocation_amount), 0) AS total FROM group_advance_allocations
     WHERE group_id = ? AND status = 'active' AND applied_at IS NOT NULL`,
    [groupId]
  );
  await conn.run('UPDATE group_reservations SET deposit_allocated = ? WHERE id = ?', [round2(row ? row.total : 0), groupId]);
}

async function applyRoomAdvanceOnCheckin(conn, { propertyId, group, room, folioId, userId = null }) {
  if (!room || !folioId || !group || !group.master_folio_id) return 0;
  const available = await masterAdvanceAvailable(conn, group);
  let planned = await activeRoomAllocation(conn, room.id);
  if (!(planned > 0)) {
    const reserved = await conn.get(
      `SELECT COUNT(*) AS n FROM group_room_reservations WHERE group_id = ? AND status = 'reserved'`,
      [group.id]
    );
    const count = Math.max(1, Number(reserved && reserved.n) || 1);
    planned = round2(available / count);
  }
  const take = round2(Math.min(planned, available));
  if (!(take > 0.004)) return 0;
  const moved = await allocateAdvanceToFolio(conn, {
    propertyId, folioId, groupId: group.id, sourceFolioId: group.master_folio_id,
    amount: take, roomNumber: room.room_number, userId,
    notes: `Advance share for Room ${room.room_number || ''}`.trim()
  });
  if (moved > 0.004) {
    await reverseUnappliedRoomAllocations(conn, {
      propertyId, groupId: group.id, roomId: room.id, userId, reason: 'Advance applied at check-in'
    });
    await insertAllocation(conn, {
      propertyId, groupId: group.id, roomId: room.id, folioId, amount: moved, type: 'checkin',
      referenceId: group.master_folio_id, notes: `Advance applied to Room ${room.room_number || ''}`.trim(),
      appliedAt: new Date().toISOString().slice(0, 19).replace('T', ' '), userId
    });
    await updateDepositAllocated(conn, group.id);
    await recalcFolio(conn, group.master_folio_id);
  }
  return moved;
}

async function roomChargeEstimate(conn, room) {
  const nightsCount = nights(room.planned_check_in, room.planned_check_out);
  const rate = round2(Number(room.nightly_rate) || 0);
  const base = round2(rate * nightsCount);
  const taxRate = Number(room.room_tax_rate) || 0;
  const tax = round2(base * taxRate / 100);
  return { nights: nightsCount, base, tax, gross: round2(base + tax) };
}

async function getAdvanceSummary(conn, groupId, propertyId) {
  const group = await getGroup(conn, groupId, propertyId);
  const master = await getMasterFolio(conn, group, propertyId);
  const availableMaster = await masterAdvanceAvailable(conn, group);
  const rooms = await conn.all(
    `SELECT gr.*, rt.name AS room_type_name, rt.tax_rate AS room_tax_rate, r.room_number
     FROM group_room_reservations gr
     JOIN room_types rt ON gr.room_type_id = rt.id
     LEFT JOIN rooms r ON gr.assigned_room_id = r.id
     WHERE gr.group_id = ? ORDER BY r.room_number ASC, gr.rowid ASC`,
    [groupId]
  );
  const advanceTotalRow = await conn.get(
    `SELECT COALESCE(SUM(p.amount), 0) AS total FROM payments p
     WHERE p.property_id = ? AND p.group_id = ? AND p.payment_type = 'advance_deposit'
       AND COALESCE(p.status, 'posted') = 'posted'`,
    [propertyId, groupId]
  );
  const refundRow = await conn.get(
    `SELECT COALESCE(SUM(pr.amount), 0) AS total FROM payment_refunds pr
     WHERE pr.property_id = ? AND pr.group_id = ?`,
    [propertyId, groupId]
  ).catch(() => ({ total: 0 }));
  const totalAdvance = round2(Number(advanceTotalRow.total) - Number(refundRow.total));
  const allocationRows = await conn.all(
    `SELECT * FROM group_advance_allocations WHERE property_id = ? AND group_id = ?
       AND status = 'active' ORDER BY created_at ASC, rowid ASC`,
    [propertyId, groupId]
  );
  const byRoom = new Map();
  let allocatedTotal = 0;
  for (const row of allocationRows) {
    if (!row.room_slot_id) continue;
    byRoom.set(row.room_slot_id, round2((byRoom.get(row.room_slot_id) || 0) + Number(row.allocation_amount || 0)));
    allocatedTotal = round2(allocatedTotal + Number(row.allocation_amount || 0));
  }
  const roomRows = [];
  for (const room of rooms) {
    const estimate = await roomChargeEstimate(conn, room);
    const allocated = round2(byRoom.get(room.id) || 0);
    const folio = await roomFolio(conn, room);
    const roomAmount = folio ? round2(Number(folio.total_charges) || estimate.gross) : estimate.gross;
    roomRows.push({
      room_slot_id: room.id,
      room_number: room.room_number || null,
      guest_name: room.guest_name || null,
      status: room.status,
      room_amount: roomAmount,
      estimated_amount: estimate.gross,
      advance_allocated: allocated,
      remaining: round2(Math.max(0, roomAmount - allocated)),
      folio_id: folio ? folio.id : null,
      stay_id: room.stay_id || null
    });
  }
  const unallocated = round2(Math.max(0, totalAdvance - allocatedTotal));
  const history = await conn.all(
    `SELECT a.*, r.room_number FROM group_advance_allocations a
     LEFT JOIN group_room_reservations gr ON gr.id = a.room_slot_id
     LEFT JOIN rooms r ON r.id = gr.assigned_room_id
     WHERE a.property_id = ? AND a.group_id = ?
     ORDER BY a.created_at DESC, a.rowid DESC LIMIT 100`,
    [propertyId, groupId]
  );
  return {
    group_id: groupId,
    master_folio_id: group.master_folio_id || null,
    deposit_amount: round2(Number(group.deposit_amount) || 0),
    deposit_allocated: round2(Number(group.deposit_allocated) || 0),
    master_available_advance: availableMaster,
    total_advance: totalAdvance,
    allocated_advance: allocatedTotal,
    unallocated_advance: unallocated,
    rooms: roomRows,
    history: history.map(row => ({
      id: row.id,
      room_slot_id: row.room_slot_id,
      room_number: row.room_number || null,
      amount: round2(row.allocation_amount),
      type: row.allocation_type,
      status: row.status,
      notes: row.notes,
      applied_at: row.applied_at,
      created_at: row.created_at,
      reversed_at: row.reversed_at,
      reversal_reason: row.reversal_reason
    }))
  };
}

async function resolveGroupFolio(conn, group, propertyId, { roomReservationId, folioId, master = false } = {}) {
  if (master || !roomReservationId) {
    if (!group.master_folio_id) throw fail('Group master folio not found');
    if (folioId && folioId !== group.master_folio_id) throw fail('Destination folio does not belong to this group');
    const folio = await getMasterFolio(conn, group, propertyId);
    if (!folio) throw fail('Group master folio not found', 404);
    return { folio, room: null, label: 'Group Master Folio' };
  }
  const room = await getGroupRoom(conn, group.id, roomReservationId);
  if (!room.stay_id) throw fail('This room has no active folio. Check in the room first.', 400);
  const folio = await conn.get(
    'SELECT f.* FROM folios f JOIN stays s ON s.id = f.stay_id WHERE f.stay_id = ? AND f.property_id = ? ORDER BY f.created_at DESC LIMIT 1',
    [room.stay_id, propertyId]
  );
  if (!folio) throw fail('Room folio not found', 404);
  if (folioId && folioId !== folio.id) throw fail('Source folio does not match the room');
  return { folio, room, label: `Room ${room.room_number || ''}`.trim() };
}

async function transferBalance(conn, {
  propertyId, groupId, sourceRoomReservationId = null, destinationRoomReservationId = null,
  destinationMaster = false, sourceFolioId = null, destinationFolioId = null,
  amount, reason = null, userId = null, idempotencyKey = null
}) {
  const group = await getGroup(conn, groupId, propertyId);
  const numeric = Number(amount);
  if (!Number.isFinite(numeric) || numeric <= 0) throw fail('Transfer amount must be greater than zero.');
  const transferAmount = round2(numeric);
  if (idempotencyKey) {
    const duplicate = await conn.get(
      'SELECT * FROM folio_transfers WHERE property_id = ? AND idempotency_key = ? LIMIT 1',
      [propertyId, String(idempotencyKey)]
    );
    if (duplicate) return { transfer: duplicate, duplicate: true };
  }
  const source = await resolveGroupFolio(conn, group, propertyId, sourceFolioId
    ? { folioId: sourceFolioId }
    : { roomReservationId: sourceRoomReservationId });
  if (sourceFolioId && sourceRoomReservationId) {
    const expected = await resolveGroupFolio(conn, group, propertyId, { roomReservationId: sourceRoomReservationId });
    if (expected.folio.id !== sourceFolioId) throw fail('Source folio does not belong to the selected room.');
  }
  const destination = destinationMaster
    ? await resolveGroupFolio(conn, group, propertyId, { master: true, folioId: destinationFolioId || null })
    : await resolveGroupFolio(conn, group, propertyId, { roomReservationId: destinationRoomReservationId });
  if (destinationFolioId && destination.folio.id !== destinationFolioId) {
    throw fail('Destination folio does not belong to the selected destination.', 403);
  }
  if (source.folio.id === destination.folio.id) throw fail('Source and destination folios must be different.');
  // Both folios must belong to this group and property.
  const allowedFolioIds = new Set([group.master_folio_id]);
  const groupRooms = await conn.all(
    `SELECT f.id FROM folios f JOIN stays s ON s.id = f.stay_id
     JOIN group_room_reservations gr ON gr.stay_id = s.id
     WHERE gr.group_id = ?`,
    [groupId]
  );
  for (const row of groupRooms) allowedFolioIds.add(row.id);
  if (!allowedFolioIds.has(source.folio.id) || !allowedFolioIds.has(destination.folio.id)) {
    throw fail('Balances can be transferred only between folios of the same group.', 403);
  }
  const srcRecalc = await recalcFolio(conn, source.folio.id);
  const outstanding = round2(srcRecalc.balance);
  if (!(outstanding > 0.004)) throw fail('This folio has no outstanding balance to transfer.');
  if (transferAmount > outstanding + 0.004) {
    throw fail(`Transfer cannot exceed the outstanding balance of ₹${outstanding.toFixed(2)}.`);
  }
  if (source.folio.status === 'closed') throw fail('A closed folio cannot transfer a balance.');
  if (destination.folio.status === 'closed') throw fail('A closed folio cannot receive a transferred balance.');

  const transferId = uuidv4();
  const reference = await nextDocumentNumber(conn, propertyId, 'folio_transfer', { prefix: 'TRF' });
  await conn.run(
    `INSERT INTO folio_transfers
     (id, property_id, group_id, source_folio_id, destination_folio_id, amount, transfer_reference,
      reason, status, idempotency_key, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?, ?)`,
    [transferId, propertyId, groupId, source.folio.id, destination.folio.id, transferAmount,
      reference, reason ? String(reason).slice(0, 500) : null, idempotencyKey ? String(idempotencyKey) : null, userId || null]
  );
  const desc = `Balance transferred from ${source.label} to ${destination.label} (${reference})`;
  await conn.run(
    `INSERT INTO folio_entries
     (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount,
      total_amount, reference_id, reference_type, created_by, is_transferred, transferred_to_folio_id, idempotency_key)
     VALUES (?, ?, ?, 'transfer', ?, 1, ?, 0, 0, ?, ?, 'folio_transfer', ?, 1, ?, ?)`,
    [uuidv4(), source.folio.id, today(), desc, -transferAmount, -transferAmount,
      transferId, userId || null, destination.folio.id, `folio-transfer:${transferId}:source`]
  );
  await conn.run(
    `INSERT INTO folio_entries
     (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount,
      total_amount, reference_id, reference_type, created_by, idempotency_key)
     VALUES (?, ?, ?, 'transfer', ?, 1, ?, 0, 0, ?, ?, 'folio_transfer', ?, ?)`,
    [uuidv4(), destination.folio.id, today(), desc, transferAmount, transferAmount,
      transferId, userId || null, `folio-transfer:${transferId}:dest`]
  );
  const srcAfter = await recalcFolio(conn, source.folio.id);
  const dstAfter = await recalcFolio(conn, destination.folio.id);
  try {
    await accounting.postJournal(conn, {
      propertyId,
      voucherType: 'journal',
      date: today(),
      reference,
      narration: `Group balance transfer ${reference}`,
      sourceModule: 'groups',
      sourceType: 'folio_transfer',
      sourceId: transferId,
      userId: userId || null,
      lines: [
        { code: '1100', debit: transferAmount, description: `Receivable transferred to ${destination.label}` },
        { code: '1100', credit: transferAmount, description: `Receivable transferred from ${source.label}` }
      ]
    });
  } catch (err) {
    console.warn(`Accounting: folio transfer ${reference} was saved but not posted: ${err.message}`);
  }
  const transfer = await conn.get('SELECT * FROM folio_transfers WHERE id = ?', [transferId]);
  return {
    transfer,
    duplicate: false,
    source: { folio_id: source.folio.id, label: source.label, balance_before: outstanding, balance_after: srcAfter.balance },
    destination: { folio_id: destination.folio.id, label: destination.label, balance_before: round2(dstAfter.balance - transferAmount), balance_after: dstAfter.balance }
  };
}

async function reverseTransfer(conn, {
  propertyId, groupId, transferId, reason = null, userId = null
}) {
  const group = await getGroup(conn, groupId, propertyId);
  const transfer = await conn.get(
    'SELECT * FROM folio_transfers WHERE id = ? AND property_id = ? AND group_id = ?',
    [transferId, propertyId, groupId]
  );
  if (!transfer) throw fail('Transfer not found', 404);
  if (transfer.status === 'reversed') throw fail('This transfer is already reversed.');
  const amount = round2(transfer.amount);
  const source = await conn.get('SELECT * FROM folios WHERE id = ? AND property_id = ?', [transfer.source_folio_id, propertyId]);
  const destination = await conn.get('SELECT * FROM folios WHERE id = ? AND property_id = ?', [transfer.destination_folio_id, propertyId]);
  if (!source || !destination) throw fail('Transfer folios not found');
  if (source.status === 'closed' || destination.status === 'closed') {
    throw fail('A transfer involving a closed folio cannot be reversed.');
  }
  const dstRecalc = await recalcFolio(conn, destination.id);
  if (round2(dstRecalc.balance) + 0.004 < amount) throw fail('The destination folio no longer holds enough outstanding balance to reverse this transfer.');
  const ref = `${transfer.transfer_reference}-REV`;
  await conn.run(
    `INSERT INTO folio_entries
     (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount,
      total_amount, reference_id, reference_type, created_by, idempotency_key)
     VALUES (?, ?, ?, 'transfer', ?, 1, ?, 0, 0, ?, ?, 'folio_transfer_reversal', ?, ?)`,
    [uuidv4(), transfer.destination_folio_id, today(), `Reversal of balance transfer ${transfer.transfer_reference}`,
      -amount, -amount, transfer.id, userId || null, `folio-transfer-reversal:${transfer.id}:dest`]
  );
  await conn.run(
    `INSERT INTO folio_entries
     (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount,
      total_amount, reference_id, reference_type, created_by, idempotency_key)
     VALUES (?, ?, ?, 'transfer', ?, 1, ?, 0, 0, ?, ?, 'folio_transfer_reversal', ?, ?)`,
    [uuidv4(), transfer.source_folio_id, today(), `Reversal of balance transfer ${transfer.transfer_reference}`,
      amount, amount, transfer.id, userId || null, `folio-transfer-reversal:${transfer.id}:source`]
  );
  await conn.run(
    `UPDATE folio_transfers SET status = 'reversed', reversed_by = ?, reversed_at = CURRENT_TIMESTAMP, reversal_reason = ?
     WHERE id = ?`,
    [userId || null, reason ? String(reason).slice(0, 500) : 'Transfer reversed', transfer.id]
  );
  await recalcFolio(conn, source.id);
  const dstAfter = await recalcFolio(conn, destination.id);
  try {
    await accounting.postJournal(conn, {
      propertyId, voucherType: 'journal', date: today(), reference: ref,
      narration: `Reverse group balance transfer ${transfer.transfer_reference}`,
      sourceModule: 'groups', sourceType: 'folio_transfer_reversal', sourceId: transfer.id,
      userId: userId || null,
      lines: [
        { code: '1100', debit: amount, description: 'Receivable transfer reversed (source)' },
        { code: '1100', credit: amount, description: 'Receivable transfer reversed (destination)' }
      ]
    });
  } catch (err) {
    console.warn(`Accounting: transfer reversal ${ref} was saved but not posted: ${err.message}`);
  }
  const updated = await conn.get('SELECT * FROM folio_transfers WHERE id = ?', [transfer.id]);
  return { transfer: updated, destination_balance: dstAfter.balance };
}

function emptyBreakdown() {
  return { room: 0, restaurant: 0, laundry: 0, room_service: 0, other: 0, discounts: 0, tax: 0 };
}

function addEntryToBreakdown(bd, entry) {
  const dept = String(entry.department || 'other');
  const amount = Number(entry.total_amount || 0);
  if (entry.reference_type === 'folio_transfer' || entry.reference_type === 'folio_transfer_reversal' || dept === 'transfer') return bd;
  if (dept === 'room_rent') bd.room = round2(bd.room + amount);
  else if (dept === 'restaurant' || dept === 'bar') bd.restaurant = round2(bd.restaurant + amount);
  else if (dept === 'laundry') bd.laundry = round2(bd.laundry + amount);
  else if (dept === 'room_service') bd.room_service = round2(bd.room_service + amount);
  else if (dept === 'discount') bd.discounts = round2(bd.discounts + Math.abs(amount));
  else bd.other = round2(bd.other + amount);
  bd.tax = round2(bd.tax + Number(entry.tax_amount || 0));
  return bd;
}

async function folioSummary(conn, folio, options = {}) {
  if (!folio) return null;
  const recalc = await recalcFolio(conn, folio.id);
  const rawEntries = await conn.all('SELECT * FROM folio_entries WHERE folio_id = ? ORDER BY date ASC, created_at ASC', [folio.id]);
  const existingWithout = hasWithoutGstAdjustment(rawEntries);
  const existingIncluding = hasIncludingGstAdjustment(rawEntries);
  let mode = 'with_gst';
  if (existingWithout) mode = 'without_gst';
  else if (existingIncluding) mode = 'including_gst';
  else if (options.billing_mode === 'without_gst' || options.billing_mode === 'including_gst') mode = options.billing_mode;
  // Preview entries follow the chosen bill type; posted adjustment rows are
  // replaced by the same transformation so preview, invoice and ledger agree.
  const entries = mode === 'with_gst' ? rawEntries : entriesForBillingMode(rawEntries, mode);
  const breakdown = emptyBreakdown();
  for (const entry of entries) addEntryToBreakdown(breakdown, entry);
  const payments = await conn.all(
    `SELECT p.*, u.full_name AS cashier_name FROM payments p
     LEFT JOIN users u ON u.id = p.cashier_id
     WHERE p.folio_id = ? AND COALESCE(p.status, 'posted') = 'posted'
     ORDER BY p.created_at ASC, p.rowid ASC`,
    [folio.id]
  );
  const refunds = await conn.all(
    'SELECT * FROM payment_refunds WHERE folio_id = ? ORDER BY created_at ASC',
    [folio.id]
  ).catch(() => []);
  const transferRows = await conn.all(
    `SELECT * FROM folio_transfers
     WHERE (source_folio_id = ? OR destination_folio_id = ?) AND status = 'posted'
     ORDER BY created_at ASC`,
    [folio.id, folio.id]
  ).catch(() => []);
  const totalCharges = round2(entries.reduce((sum, entry) => sum + Number(entry.total_amount || 0), 0));
  const totalPayments = round2(payments.reduce((sum, p) => sum + Number(p.amount || 0), 0) - refunds.reduce((sum, r) => sum + Number(r.amount || 0), 0));
  const balance = round2(totalCharges - totalPayments);
  const advancePayments = round2(payments.filter(p => p.payment_type === 'advance_deposit').reduce((sum, p) => sum + Number(p.amount || 0), 0));
  const transfersIn = round2(transferRows.filter(t => t.destination_folio_id === folio.id).reduce((sum, t) => sum + Number(t.amount || 0), 0));
  const transfersOut = round2(transferRows.filter(t => t.source_folio_id === folio.id).reduce((sum, t) => sum + Number(t.amount || 0), 0));
  return {
    folio_id: folio.id,
    folio_number: folio.folio_number,
    status: folio.status,
    invoice_id: folio.invoice_id || null,
    total_charges: totalCharges,
    total_payments: totalPayments,
    advance_payments: advancePayments,
    refunds: round2(refunds.reduce((sum, r) => sum + Number(r.amount || 0), 0)),
    balance,
    outstanding: balance > 0.004 ? balance : 0,
    refund_due: balance < -0.004 ? Math.abs(balance) : 0,
    transfers_in: transfersIn,
    transfers_out: transfersOut,
    breakdown,
    without_gst: mode === 'without_gst',
    including_gst: mode === 'including_gst',
    billing_mode: mode,
    payments,
    refunds
  };
}

async function buildGroupSettlement(conn, groupId, propertyId, options = {}) {
  const group = await getGroup(conn, groupId, propertyId);
  const property = await conn.get('SELECT * FROM properties WHERE id = ?', [propertyId]);
  const requestedMode = requestedBillingMode(options.billing_mode);
  const previewMode = requestedMode === 'without_gst' && Number((property && property.without_gst_billing_enabled) ?? 1) === 0
    ? 'with_gst'
    : requestedMode;
  let hasWithoutGst = previewMode === 'without_gst';
  let hasIncludingGst = previewMode === 'including_gst';
  const summaryOptions = { billing_mode: previewMode };
  const rooms = await conn.all(
    `SELECT gr.*, rt.name AS room_type_name, rt.tax_rate AS room_tax_rate, r.room_number
     FROM group_room_reservations gr
     JOIN room_types rt ON gr.room_type_id = rt.id
     LEFT JOIN rooms r ON gr.assigned_room_id = r.id
     WHERE gr.group_id = ?
     ORDER BY r.room_number ASC, gr.planned_check_in ASC`,
    [groupId]
  );
  const masterFolio = await getMasterFolio(conn, group, propertyId);
  const master = masterFolio ? await folioSummary(conn, masterFolio, summaryOptions) : null;
  if (master && master.without_gst) hasWithoutGst = true;
  if (master && master.including_gst) hasIncludingGst = true;
  const allocationSummary = await getAdvanceSummary(conn, groupId, propertyId);
  const allocMap = new Map(allocationSummary.rooms.map(r => [r.room_slot_id, r.advance_allocated]));
  const transfers = await conn.all(
    `SELECT t.*, sf.folio_number AS source_folio_number, df.folio_number AS destination_folio_number
     FROM folio_transfers t
     LEFT JOIN folios sf ON sf.id = t.source_folio_id
     LEFT JOIN folios df ON df.id = t.destination_folio_id
     WHERE t.property_id = ? AND t.group_id = ?
     ORDER BY t.created_at ASC, t.rowid ASC`,
    [propertyId, groupId]
  ).catch(() => []);
  const roomStatements = [];
  let roomsCharges = 0;
  let roomsPayments = 0;
  let roomsBalance = 0;
  let roomsRefunds = 0;
  let roomsAdvances = 0;
  let reservedEstimate = 0;

  for (const room of rooms) {
    const baseRow = {
      room_slot_id: room.id,
      room_number: room.room_number || null,
      guest_name: room.guest_name || null,
      room_type_name: room.room_type_name,
      status: room.status,
      planned_check_in: room.planned_check_in,
      planned_check_out: room.planned_check_out,
      actual_check_in: room.actual_check_in,
      actual_check_out: room.actual_check_out,
      stay_id: room.stay_id || null,
      folio_id: null,
      invoice_id: null,
      invoice_number: null,
      bill_number: null,
      charges: 0,
      total_charges: 0,
      tax: 0,
      discount: 0,
      breakdown: emptyBreakdown(),
      payments: 0,
      advance_allocated: round2(allocMap.get(room.id) || 0),
      transfer_in: 0,
      transfer_out: 0,
      outstanding: 0,
      refund_due: 0,
      payment_methods: {}
    };
    if (room.status === 'cancelled') {
      roomStatements.push(baseRow);
      continue;
    }
    const folio = room.stay_id
      ? await conn.get(
        'SELECT f.* FROM folios f JOIN stays s ON s.id = f.stay_id WHERE f.stay_id = ? AND f.property_id = ? ORDER BY f.created_at DESC LIMIT 1',
        [room.stay_id, propertyId]
      )
      : null;
    if (folio) {
      const fs = await folioSummary(conn, folio, summaryOptions);
      if (fs.without_gst) hasWithoutGst = true;
      if (fs.including_gst) hasIncludingGst = true;
      const invoice = folio.invoice_id
        ? await conn.get('SELECT id, invoice_number FROM invoices WHERE id = ?', [folio.invoice_id])
        : await conn.get("SELECT id, invoice_number FROM invoices WHERE folio_id = ? AND status != 'cancelled' ORDER BY created_at DESC LIMIT 1", [folio.id]);
      const methods = {};
      for (const p of fs.payments || []) {
        const key = cleanMethod(p.payment_method, 'cash');
        methods[key] = round2((methods[key] || 0) + Number(p.amount || 0));
      }
      // True room charge for this room, without internal balance transfers.
      const roomCharges = round2(fs.total_charges + fs.transfers_out - fs.transfers_in);
      Object.assign(baseRow, {
        folio_id: fs.folio_id,
        folio_number: fs.folio_number,
        folio_status: fs.status,
        invoice_id: invoice ? invoice.id : null,
        invoice_number: invoice ? invoice.invoice_number : null,
        bill_number: fs.folio_number,
        charges: roomCharges,
        total_charges: roomCharges,
        breakdown: fs.breakdown,
        tax: fs.breakdown.tax,
        discount: fs.breakdown.discounts,
        payments: fs.total_payments,
        advance_allocated: fs.advance_payments > 0 ? fs.advance_payments : baseRow.advance_allocated,
        transfer_in: fs.transfers_in,
        transfer_out: fs.transfers_out,
        outstanding: fs.outstanding,
        refund_due: fs.refund_due,
        payment_methods: methods
      });
      roomsCharges = round2(roomsCharges + fs.total_charges);
      roomsPayments = round2(roomsPayments + fs.total_payments);
      roomsBalance = round2(roomsBalance + fs.balance);
      roomsRefunds = round2(roomsRefunds + fs.refunds);
      roomsAdvances = round2(roomsAdvances + fs.advance_payments);
    } else {
      const estimate = await roomChargeEstimate(conn, room);
      if (previewMode === 'without_gst') {
        estimate.gross = estimate.base;
        estimate.tax = 0;
      } else if (previewMode === 'including_gst') {
        estimate.tax = includedTaxOn(estimate.base, Number(room.room_tax_rate) || 0);
        estimate.gross = estimate.base;
      }
      baseRow.charges = estimate.gross;
      baseRow.total_charges = estimate.gross;
      baseRow.tax = estimate.tax;
      baseRow.breakdown.room = estimate.gross;
      baseRow.breakdown.tax = estimate.tax;
      baseRow.outstanding = round2(Math.max(0, estimate.gross));
      if (room.status === 'reserved') reservedEstimate = round2(reservedEstimate + estimate.gross);
      roomStatements.push(baseRow);
    }
    if (folio) roomStatements.push(baseRow);
  }

  let masterCharges = 0;
  let masterPayments = 0;
  let masterBalance = 0;
  let masterAdvances = 0;
  let masterRefunds = 0;
  let masterMethods = {};
  if (master) {
    masterCharges = master.total_charges;
    masterPayments = master.total_payments;
    masterBalance = master.balance;
    masterAdvances = master.advance_payments;
    masterRefunds = master.refunds;
    for (const p of master.payments || []) {
      const key = cleanMethod(p.payment_method, 'cash');
      masterMethods[key] = round2((masterMethods[key] || 0) + Number(p.amount || 0));
    }
  }
  const totalCharges = round2(roomsCharges + masterCharges + reservedEstimate);
  const totalPayments = round2(roomsPayments + masterPayments);
  const outstandingRaw = round2(roomsBalance + masterBalance + reservedEstimate);
  const outstanding = outstandingRaw > 0.004 ? outstandingRaw : 0;
  const refundDue = outstandingRaw < -0.004 ? Math.abs(outstandingRaw) : 0;
  const totalAdvance = round2(roomsAdvances + masterAdvances);
  const transferredBalance = round2(transfers.filter(t => t.status === 'posted').reduce((sum, t) => sum + Number(t.amount || 0), 0));
  const methods = {};
  for (const [key, value] of [...Object.entries(masterMethods), ...roomStatements.flatMap(r => Object.entries(r.payment_methods || {}))]) {
    methods[key] = round2((methods[key] || 0) + value);
  }
  const allPayments = await conn.all(
    `SELECT COALESCE(SUM(p.amount), 0) AS total FROM payments p
     WHERE p.property_id = ? AND p.group_id = ? AND COALESCE(p.status, 'posted') = 'posted'`,
    [propertyId, groupId]
  );
  const paymentRows = await conn.all(
    `SELECT p.id, p.receipt_number, p.payment_method, p.payment_type, p.amount, p.created_at
     FROM payments p
     WHERE p.property_id = ? AND p.group_id = ? AND COALESCE(p.status, 'posted') = 'posted'
     ORDER BY p.created_at ASC, p.rowid ASC`,
    [propertyId, groupId]
  );
  const allRefunds = await conn.get(
    'SELECT COALESCE(SUM(amount), 0) AS total FROM payment_refunds WHERE property_id = ? AND group_id = ?',
    [propertyId, groupId]
  ).catch(() => ({ total: 0 }));
  return {
    group: {
      id: group.id,
      group_booking_number: group.group_booking_number,
      group_name: group.group_name,
      contact_name: group.contact_name,
      contact_phone: group.contact_phone,
      contact_email: group.contact_email,
      booking_source: group.booking_source,
      planned_start_date: group.planned_start_date,
      planned_end_date: group.planned_end_date,
      status: group.status,
      master_folio_id: group.master_folio_id || null,
      deposit_amount: round2(Number(group.deposit_amount) || 0),
      total_rooms: Number(group.total_rooms) || rooms.filter(r => r.status !== 'cancelled').length,
      billing: {
        name: group.billing_name || group.group_name || group.contact_name || null,
        gstin: group.billing_gstin || null,
        address: group.billing_address || group.address || null,
        city: group.billing_city || group.city || null,
        state: group.billing_state || group.state || null,
        email: group.billing_email || group.contact_email || null,
        phone: group.billing_phone || group.contact_phone || null
      }
    },
    property: property ? {
      id: property.id,
      name: property.name,
      address: property.address,
      city: property.city,
      state: property.state,
      gstin: property.gstin,
      phone: property.phone,
      email: property.email,
      website_name: property.website_name || null,
      website_url: property.website_url || null,
      logo_url: property.logo_url,
      currency_symbol: property.currency_symbol || '₹',
      bank_name: property.bank_name,
      bank_account_number: property.bank_account_number,
      bank_ifsc: property.bank_ifsc,
      upi_id: property.upi_id
    } : null,
    rooms: roomStatements,
    master_folio: master,
    transfers: transfers.map(t => ({
      id: t.id,
      transfer_reference: t.transfer_reference,
      amount: round2(t.amount),
      reason: t.reason,
      status: t.status,
      source_folio_id: t.source_folio_id,
      destination_folio_id: t.destination_folio_id,
      source_folio_number: t.source_folio_number || null,
      destination_folio_number: t.destination_folio_number || null,
      created_by: t.created_by,
      created_at: t.created_at,
      reversed_at: t.reversed_at,
      reversal_reason: t.reversal_reason
    })),
    advance_allocation: allocationSummary,
    payments: paymentRows,
    billing_mode: hasWithoutGst ? 'without_gst' : (hasIncludingGst ? 'including_gst' : 'with_gst'),
    totals: {
      billing_mode: hasWithoutGst ? 'without_gst' : (hasIncludingGst ? 'including_gst' : 'with_gst'),
      total_charges: totalCharges,
      room_charges: roomsCharges,
      master_charges: masterCharges,
      reserved_estimate: reservedEstimate,
      total_payments: totalPayments,
      payments_recorded: round2(Number(allPayments.total) - Number(allRefunds.total)),
      total_advance: totalAdvance,
      total_advances: masterAdvances,
      transferred_balance: transferredBalance,
      outstanding,
      refund_due: refundDue,
      balance_raw: outstandingRaw,
      payment_methods: methods
    }
  };
}

async function ensureSettlementDocument(conn, { propertyId, groupId, userId = null, statement = null }) {
  const existing = await conn.get(
    `SELECT s.*, bd.document_number AS bd_number, bd.id AS bd_id
     FROM group_settlement_snapshots s
     LEFT JOIN booking_documents bd ON bd.id = s.document_id
     WHERE s.property_id = ? AND s.group_id = ?
     ORDER BY s.created_at ASC, s.rowid ASC LIMIT 1`,
    [propertyId, groupId]
  );
  if (existing) {
    return {
      snapshot: existing,
      document_id: existing.document_id || existing.bd_id || null,
      document_number: existing.document_number || existing.bd_number || null
    };
  }
  const data = statement || await buildGroupSettlement(conn, groupId, propertyId);
  // Follow the hotel invoice prefix from Settings, like tax invoices. GSS is
  // used only when no custom invoice prefix is set.
  const number = await nextDocumentNumber(conn, propertyId, 'group_settlement');
  const payload = buildSettlementPayload(data, number);
  const documentId = await insertDocument(conn, {
    propertyId, groupId, folioId: data.group.master_folio_id || null,
    documentType: 'group_settlement', documentNumber: number,
    payload, totalAmount: data.totals.total_charges, balanceAmount: data.totals.outstanding,
    issuedBy: userId || null
  });
  const id = uuidv4();
  await conn.run(
    `INSERT INTO group_settlement_snapshots
     (id, property_id, group_id, document_id, document_number, total_charges, total_payments,
      total_advance, transferred_balance, outstanding, snapshot_data, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, propertyId, groupId, documentId, number, data.totals.total_charges, data.totals.total_payments,
      data.totals.total_advance, data.totals.transferred_balance, data.totals.outstanding,
      JSON.stringify(data), userId || null]
  );
  const snapshot = await conn.get('SELECT * FROM group_settlement_snapshots WHERE id = ?', [id]);
  return { snapshot, document_id: documentId, document_number: number };
}

function settlementTax(statement) {
  return round2((statement.rooms || []).reduce((sum, r) => sum + Number(r.tax || 0), 0));
}

function buildSettlementPayload(statement, documentNumber) {
  const group = statement.group || {};
  const withoutGst = statement.billing_mode === 'without_gst'
    || (statement.totals && statement.totals.billing_mode === 'without_gst');
  const includingGst = !withoutGst && (statement.billing_mode === 'including_gst'
    || (statement.totals && statement.totals.billing_mode === 'including_gst'));
  const customer = group.billing || {};
  const property = statement.property || {};
  const items = [];
  const statementItem = (description, gross, tax) => {
    const grossAmount = round2(gross);
    const taxAmount = round2(tax);
    const taxable = round2(Math.max(0, grossAmount - taxAmount));
    return {
      description,
      hsn_sac: '996311',
      quantity: 1,
      unit_price: taxable,
      tax_rate: taxable > 0.004 ? round2((taxAmount / taxable) * 100) : 0,
      tax_amount: taxAmount,
      total_amount: grossAmount
    };
  };
  // The discount prints once in the bill summary, never inside a room line.
  // Each room line shows the full rent before discount, so the GST rate on the
  // line is the rate on the full rent.
  let totalDiscount = 0;
  for (const room of statement.rooms || []) {
    if (room.status === 'cancelled') continue;
    const bd = room.breakdown || {};
    const pieces = [];
    if (bd.restaurant) pieces.push(`Restaurant ${round2(bd.restaurant)}`);
    if (bd.laundry) pieces.push(`Laundry ${round2(bd.laundry)}`);
    if (bd.room_service) pieces.push(`Room service ${round2(bd.room_service)}`);
    if (bd.other) pieces.push(`Other ${round2(bd.other)}`);
    const discount = round2(bd.discounts || 0);
    totalDiscount = round2(totalDiscount + discount);
    const netGross = room.charges !== undefined ? room.charges : room.total_charges;
    const gross = round2(Number(netGross || 0) + discount);
    items.push(statementItem(
      `Room ${room.room_number || 'Unassigned'} - ${room.guest_name || 'Guest'} (${String(room.status || '').replace(/_/g, ' ')})${pieces.length ? `: ${pieces.join(', ')}` : ''}`,
      gross,
      withoutGst ? 0 : room.tax
    ));
  }
  // Extra charges posted directly on the group master folio (for example a
  // restaurant bill). Internal balance transfers are not sale lines.
  const masterBreakdown = (statement.master_folio && statement.master_folio.breakdown) || {};
  const masterDiscount = round2(Number(masterBreakdown.discounts) || 0);
  totalDiscount = round2(totalDiscount + masterDiscount);
  const masterGross = round2(
    (Number(masterBreakdown.room) || 0) + (Number(masterBreakdown.restaurant) || 0)
    + (Number(masterBreakdown.laundry) || 0) + (Number(masterBreakdown.room_service) || 0)
    + (Number(masterBreakdown.other) || 0)
  );
  if (masterGross > 0.004) {
    items.push(statementItem('Group master folio charges', masterGross, withoutGst ? 0 : masterBreakdown.tax));
  }
  const totals = statement.totals || {};
  const statementTax = withoutGst ? 0 : settlementTax(statement);
  const methods = totals.payment_methods || {};
  return {
    invoice_number: documentNumber,
    booking_reference: group.group_booking_number,
    date: today(),
    document_label: withoutGst
      ? 'GROUP CHECKOUT INVOICE (WITHOUT GST)'
      : (includingGst ? 'GROUP CHECKOUT INVOICE (INCLUDING GST)' : 'GROUP CHECKOUT INVOICE'),
    is_tax_invoice: false,
    billing_mode: withoutGst ? 'without_gst' : (includingGst ? 'including_gst' : 'with_gst'),
    disclaimer: withoutGst
      ? 'Consolidated Without GST group checkout invoice. No GST is charged on this invoice.'
      : (includingGst
        ? 'Consolidated Including GST group checkout invoice. Room rent is inclusive of GST; GST shown is included in the room rent and is not added on top.'
        : 'Consolidated group checkout invoice. Individual room GST tax invoices are issued separately.'),
    property,
    customer: {
      name: customer.name || group.group_name,
      company: null,
      gstin: customer.gstin || null,
      phone: customer.phone || null,
      email: customer.email || null,
      address: customer.address || null,
      city: customer.city || null,
      state: customer.state || null
    },
    group: {
      group_booking_number: group.group_booking_number,
      group_name: group.group_name,
      contact_name: group.contact_name,
      contact_phone: group.contact_phone,
      planned_start_date: group.planned_start_date,
      planned_end_date: group.planned_end_date
    },
    rooms: (statement.rooms || []).map(r => ({
      room_number: r.room_number,
      guest_name: r.guest_name,
      status: r.status,
      planned_check_in: r.planned_check_in,
      planned_check_out: r.planned_check_out,
      actual_check_in: r.actual_check_in,
      actual_check_out: r.actual_check_out,
      charges: r.total_charges,
      tax: withoutGst ? 0 : r.tax,
      discount: r.discount,
      advance: r.advance_allocated,
      payments: r.payments,
      transfer_in: r.transfer_in,
      transfer_out: r.transfer_out,
      outstanding: r.outstanding,
      invoice_number: r.invoice_number,
      folio_number: r.folio_number
    })),
    transfers: statement.transfers || [],
    // The group settlement prints charges and totals only. Receipt-level
    // payment history stays in the app, not on the settlement PDF.
    payments: [],
    payment_summary: {},
    totals,
    items,
    // Pre-discount taxable charges, printed before the Discount summary line.
    room_rent: round2(Math.max(0, Number(totals.total_charges || 0) - statementTax + totalDiscount)),
    room_rent_label: 'Total Charges',
    discount: totalDiscount,
    subtotal: round2(Math.max(0, Number(totals.total_charges || 0) - statementTax)),
    taxable_value: round2(Math.max(0, Number(totals.total_charges || 0) - statementTax)),
    total_tax: statementTax,
    cgst: round2(statementTax / 2),
    sgst: round2(statementTax / 2),
    grand_total: totals.total_charges,
    paid_amount: totals.total_payments,
    advance_paid: totals.total_advance,
    balance_due: totals.outstanding,
    refund_due: totals.refund_due || 0,
    currency_symbol: '₹'
  };
}

async function collectGroupPayments(conn, {
  propertyId, groupId, payments = [], userId = null, idempotencyKey = null, notes = null
}) {
  const group = await getGroup(conn, groupId, propertyId);
  const master = await getMasterFolio(conn, group, propertyId);
  if (!master) throw fail('Group master folio not found', 404);
  if (group.status === 'cancelled') throw fail('A cancelled group cannot collect payment.');
  const list = Array.isArray(payments) ? payments : [];
  if (!list.length) throw fail('Enter at least one payment amount.');
  const cleanRows = list.map((row, index) => {
    const amount = Number(row && row.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw fail(`Payment row ${index + 1} must have an amount greater than zero.`);
    return {
      amount: round2(amount),
      method: cleanMethod(row.payment_method || row.method, 'cash'),
      transaction_ref: row.transaction_ref ? String(row.transaction_ref).slice(0, 120) : null,
      notes: row.notes ? String(row.notes).slice(0, 300) : null
    };
  });
  const total = round2(cleanRows.reduce((sum, row) => sum + row.amount, 0));
  if (idempotencyKey) {
    const prior = await conn.get(
      'SELECT * FROM payments WHERE property_id = ? AND idempotency_key = ? ORDER BY created_at ASC',
      [propertyId, `${String(idempotencyKey)}:0`]
    );
    if (prior) {
      const rows = await conn.all(
        `SELECT * FROM payments WHERE property_id = ? AND idempotency_key LIKE ?
         ORDER BY created_at ASC, rowid ASC`,
        [propertyId, `${String(idempotencyKey)}:%`]
      );
      return { payments: rows, duplicate: true, total: round2(rows.reduce((sum, p) => sum + Number(p.amount), 0)), group_id: groupId };
    }
  }
  const statementBefore = await buildGroupSettlement(conn, groupId, propertyId);
  const outstanding = round2(statementBefore.totals.outstanding);
  if (outstanding <= 0.004) throw fail('This group has no outstanding balance to collect.');
  if (total > outstanding + 0.004) {
    throw fail(`Payment of ₹${total.toFixed(2)} exceeds the group outstanding balance of ₹${outstanding.toFixed(2)}.`);
  }
  const recorded = [];
  for (let i = 0; i < cleanRows.length; i += 1) {
    const row = cleanRows[i];
    const key = idempotencyKey ? `${String(idempotencyKey)}:${i}` : null;
    const receipt = await recordPayment(conn, {
      propertyId, folioId: master.id, groupId, amount: row.amount,
      paymentMethod: row.method, paymentType: 'settlement', cashierId: userId,
      transactionRef: row.transaction_ref, notes: row.notes || notes || `Group payment ${group.group_booking_number}`,
      idempotencyKey: key, receiptPayload: {
        document_label: 'GROUP PAYMENT RECEIPT',
        is_tax_invoice: false,
        disclaimer: 'This document acknowledges money received toward the group booking. It is not a tax invoice.',
        group_booking_number: group.group_booking_number,
        group_name: group.group_name,
        amount: row.amount,
        payment_method: row.method,
        transaction_ref: row.transaction_ref,
        notes: row.notes || notes || null,
        received_at: new Date().toISOString()
      }
    });
    if (!receipt.duplicate) await updateCashierShift(conn, { userId, method: row.method, amount: row.amount });
    recorded.push(receipt.payment);
  }
  await recalcFolio(conn, master.id);
  const statementAfter = await buildGroupSettlement(conn, groupId, propertyId);
  return {
    payments: recorded,
    duplicate: false,
    total_received: total,
    previous_total_received: statementBefore.totals.total_payments,
    remaining_outstanding: statementAfter.totals.outstanding,
    refund_due: statementAfter.totals.refund_due,
    totals: statementAfter.totals,
    master_folio_id: master.id
  };
}

async function updateCashierShift(conn, { userId, method, amount }) {
  if (!userId) return;
  const shift = await conn.get(
    "SELECT id FROM cashier_shifts WHERE user_id = ? AND status = 'open' ORDER BY opening_time DESC LIMIT 1",
    [userId]
  );
  if (!shift) return;
  let field = null;
  if (method === 'cash') field = 'total_cash';
  else if (method === 'card') field = 'total_card';
  else if (method === 'upi') field = 'total_upi';
  if (!field) return;
  await conn.run(`UPDATE cashier_shifts SET ${field} = ${field} + ? WHERE id = ?`, [round2(amount), shift.id]);
}

async function refundGroup(conn, {
  propertyId, groupId, amount, refundMethod = 'cash', reason = null, transactionRef = null, userId = null
}) {
  const group = await getGroup(conn, groupId, propertyId);
  const master = await getMasterFolio(conn, group, propertyId);
  if (!master) throw fail('Group master folio not found', 404);
  const value = round2(amount);
  if (!Number.isFinite(value) || value <= 0) throw fail('Refund amount must be greater than zero.');
  await recalcFolio(conn, master.id);
  const current = await conn.get('SELECT balance FROM folios WHERE id = ?', [master.id]);
  const credit = round2(-Number(current.balance || 0));
  if (credit <= 0.004) throw fail('The master folio has no refundable credit balance.');
  if (value > credit + 0.004) throw fail(`Refund cannot exceed the available credit of ₹${credit.toFixed(2)}.`);
  const method = cleanMethod(refundMethod, 'cash');
  const receiptNo = await nextDocumentNumber(conn, propertyId, 'credit_note');
  const id = uuidv4();
  await conn.run(
    `INSERT INTO payment_refunds
     (id, receipt_number, property_id, group_id, folio_id, amount, refund_method, reason,
      transaction_ref, approved_by, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, receiptNo, propertyId, groupId, master.id, value, method, reason || 'Group payment refund',
      transactionRef || null, userId || null, userId || null]
  );
  await recalcFolio(conn, master.id);
  return {
    refund: await conn.get('SELECT * FROM payment_refunds WHERE id = ?', [id]),
    master_folio_id: master.id,
    balance: (await conn.get('SELECT balance FROM folios WHERE id = ?', [master.id])).balance
  };
}

async function removeRoomSlot(conn, {
  propertyId, groupId, roomReservationId, userId = null, reason = null, redistribute = true
}) {
  const group = await getGroup(conn, groupId, propertyId);
  const room = await getGroupRoom(conn, groupId, roomReservationId);
  if (room.status === 'cancelled') throw fail('This room is already removed from the group.');
  if (room.status === 'checked_in') throw fail('An occupied room cannot be removed. Complete its checkout or an authorized transfer first.');
  if (room.status === 'checked_out') throw fail('A checked-out room is historical and cannot be removed.');
  if (room.stay_id || room.actual_check_in) throw fail('This room has stay activity and cannot be removed.');
  const folio = await conn.get(
    `SELECT f.id FROM folios f JOIN stays s ON s.id = f.stay_id
     WHERE s.group_room_reservation_id = ? LIMIT 1`,
    [room.id]
  );
  if (folio) throw fail('This room has folio activity and cannot be removed directly.');
  const pay = await conn.get(
    `SELECT p.id FROM payments p
     JOIN folios f ON f.id = p.folio_id
     JOIN stays s ON s.id = f.stay_id
     WHERE s.group_room_reservation_id = ? LIMIT 1`,
    [room.id]
  );
  if (pay) throw fail('This room has payment activity and cannot be removed directly.');
  const inv = await conn.get(
    `SELECT i.id FROM invoices i JOIN folios f ON f.id = i.folio_id
     JOIN stays s ON s.id = f.stay_id
     WHERE s.group_room_reservation_id = ? LIMIT 1`,
    [room.id]
  );
  if (inv) throw fail('This room has invoice history and cannot be removed.');

  const advanceBefore = await getAdvanceSummary(conn, groupId, propertyId);
  await reverseUnappliedRoomAllocations(conn, {
    propertyId, groupId, roomId: room.id, userId,
    reason: reason || `Room ${room.room_number || ''} removed from group`
  });
  const noteSuffix = `Removed from group${reason ? `: ${String(reason).slice(0, 200)}` : ''}`;
  const nextNotes = room.notes ? `${room.notes}\n${noteSuffix}` : noteSuffix;
  await conn.run(
    "UPDATE group_room_reservations SET status = 'cancelled', notes = ? WHERE id = ? AND group_id = ?",
    [nextNotes, room.id, groupId]
  );
  // Release any room allocation record for this group room (normally none
  // before check-in). The room becomes available because cancelled slots no
  // longer count as active conflicts.
  await conn.run(
    `UPDATE room_allocations SET allocation_status = 'cancelled', released_at = CURRENT_TIMESTAMP,
       released_by = ?, release_reason = ?
     WHERE property_id = ? AND allocation_status IN ('assigned', 'checked_in')
       AND stay_id IN (SELECT stay_id FROM group_room_reservations WHERE id = ? AND group_id = ?)`,
    [userId || null, 'Group room removed', propertyId, room.id, groupId]
  ).catch(() => null);
  const counts = await conn.get(
    "SELECT COUNT(*) AS n FROM group_room_reservations WHERE group_id = ? AND status != 'cancelled'",
    [groupId]
  );
  const totalRooms = Number(counts && counts.n) || 0;
  await conn.run('UPDATE group_reservations SET total_rooms = ? WHERE id = ? AND property_id = ?', [totalRooms, groupId, propertyId]);
  await updateDepositAllocated(conn, groupId);
  if (redistribute) {
    await redistributeAdvance(conn, {
      propertyId, groupId, userId, type: 'redistribution',
      notes: `Redistribution after removing Room ${room.room_number || ''}`.trim()
    });
  }
  const advanceAfter = await getAdvanceSummary(conn, groupId, propertyId);
  const status = await refreshGroupStatusConn(conn, groupId, propertyId);
  await recalcFolio(conn, group.master_folio_id).catch(() => null);
  return {
    room: { ...room, status: 'cancelled', notes: nextNotes },
    total_rooms: totalRooms,
    group_status: status,
    advance_before: advanceBefore,
    advance_after: advanceAfter
  };
}

async function refreshGroupStatusConn(conn, groupId, propertyId) {
  const rooms = await conn.all('SELECT status FROM group_room_reservations WHERE group_id = ?', [groupId]);
  if (!rooms.length) return 'confirmed';
  const total = rooms.length;
  const checkedIn = rooms.filter(r => r.status === 'checked_in').length;
  const checkedOut = rooms.filter(r => r.status === 'checked_out').length;
  const cancelled = rooms.filter(r => r.status === 'cancelled' || r.status === 'no_show').length;
  const reserved = rooms.filter(r => r.status === 'reserved').length;
  let status = 'confirmed';
  if (checkedIn > 0 && (reserved > 0 || cancelled > 0 || checkedOut > 0)) status = 'partially_checked_in';
  else if (checkedIn > 0 && checkedIn + checkedOut + cancelled === total) status = 'fully_checked_in';
  if (checkedOut > 0 && (checkedIn > 0 || reserved > 0)) status = 'partially_checked_out';
  else if (checkedOut > 0 && checkedOut + cancelled === total) status = 'partially_checked_out';
  else if (checkedIn === 0 && checkedOut === 0 && cancelled === total) status = 'cancelled';
  else if (checkedOut > 0) status = 'partially_checked_out';
  await conn.run('UPDATE group_reservations SET status = ? WHERE id = ? AND property_id = ?', [status, groupId, propertyId]);
  return status;
}

module.exports = {
  METHODS,
  ROOM_METHODS,
  cleanMethod,
  getGroup,
  getGroupRoom,
  masterAdvanceAvailable,
  activeRoomAllocation,
  allocateAdvanceToFolio,
  initializeGroupAdvances,
  redistributeAdvance,
  allocateManual,
  applyRoomAdvanceOnCheckin,
  getAdvanceSummary,
  updateDepositAllocated,
  transferBalance,
  reverseTransfer,
  buildGroupSettlement,
  ensureSettlementDocument,
  buildSettlementPayload,
  collectGroupPayments,
  updateCashierShift,
  refundGroup,
  removeRoomSlot,
  refreshGroupStatusConn,
  folioSummary
};
