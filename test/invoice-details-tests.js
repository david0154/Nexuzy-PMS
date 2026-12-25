// Invoice details: the guest address on a booking advance bill and the
// Settings switch that hides the room number on advance bills only.

process.env.NODE_ENV = 'test';
process.env.DB_PATH = process.env.DB_PATH || 'data/test-invoice-details.db';

const assert = require('assert');
const { buildBookingBillInvoice } = require('../server/modules/reservations/routes');

let passCount = 0;
function pass(label) {
  passCount += 1;
  console.log(`✔ ${label}`);
}

function context(overrides = {}) {
  return {
    nights: 2,
    payments: [],
    totals: { total_amount: 2240 },
    reservation: {
      bill_number: 'INV-14122026-001',
      booking_reference: 'RES-1001',
      guest_name: 'Asha Rao',
      guest_phone: '9876500011',
      guest_email: 'asha@example.com',
      guest_address: '12 MG Road, Indiranagar',
      guest_city: 'Bengaluru',
      guest_state: 'Karnataka',
      guest_gstin: null,
      guest_company: null,
      property_name: 'Test Hotel',
      property_address: '1 Station Road',
      property_city: 'Bengaluru',
      property_state: 'Karnataka',
      property_gstin: '29ABCDE1234F1Z5',
      property_phone: '08012345678',
      property_email: 'desk@example.com',
      check_in_date: '2026-12-20',
      check_out_date: '2026-12-22',
      rate_per_night: 1000,
      room_count: 1,
      room_type_name: 'Deluxe',
      room_tax_rate: 12,
      room_number: '101',
      room_numbers: '101',
      ac_label: 'AC',
      advance_bill_show_room: 1,
      ...overrides
    }
  };
}

function run() {
  console.log('======================================================');
  console.log('  Nexuzy PMS — Invoice Detail Tests                  ');
  console.log('======================================================\n');
  try {
    // 1. Guest address reaches the booking advance bill.
    const invoice = buildBookingBillInvoice(context());
    assert.strictEqual(invoice.customer.address, '12 MG Road, Indiranagar');
    assert.strictEqual(invoice.customer.city, 'Bengaluru');
    assert.strictEqual(invoice.customer.state, 'Karnataka');
    pass('The booking advance bill carries the guest address');

    // 2. The room number prints by default.
    assert.strictEqual(invoice.room_number, '101');
    pass('The room number prints on an advance bill by default');

    // 3. Settings can hide the room number on the advance bill.
    const hidden = buildBookingBillInvoice(context({ advance_bill_show_room: 0 }));
    assert.strictEqual(hidden.room_number, null);
    pass('The room number can be hidden on a reservation advance bill');

    // 4. A hidden room number also leaves the bill lines anonymous.
    const multi = buildBookingBillInvoice(context({
      advance_bill_show_room: 0,
      room_count: 2,
      room_details: [
        { room_number: '201', ac_label: 'AC' },
        { room_number: '202', ac_label: 'Non-AC' }
      ]
    }));
    assert.strictEqual(multi.room_number, null);
    assert.ok(!multi.items.some(item => /Room 20[12]/.test(item.description)),
      JSON.stringify(multi.items.map(item => item.description)));
    pass('Hidden room numbers stay off the bill lines too');

    // 5. The same bill without the switch still lists every room.
    const shown = buildBookingBillInvoice(context({
      room_count: 2,
      room_details: [
        { room_number: '201', ac_label: 'AC' },
        { room_number: '202', ac_label: 'Non-AC' }
      ]
    }));
    assert.ok(shown.items.some(item => /Room 201/.test(item.description)));
    assert.ok(shown.items.some(item => /Room 202/.test(item.description)));
    pass('A multi-room advance bill lists every assigned room');

    // 6. A website booking's date-adjusted price and GST appear on the bill.
    // 2 nights x 2,250 = 4,500 room rent, 4% GST = 180, total 4,680.
    const websiteContext = context({
      rate_per_night: 2250,
      room_tax_rate: 4,
      tax_snapshot: JSON.stringify({
        source: 'website', room_total: 4500, gst_amount: 180, discount: 0,
        rate_per_night: 2250, total: 4680, website_price_adjustment: 500
      })
    });
    websiteContext.totals = { total_amount: 4680, net_advance: 500 };
    const websiteBill = buildBookingBillInvoice(websiteContext);
    assert.strictEqual(websiteBill.items.length, 1);
    assert.strictEqual(websiteBill.items[0].unit_price, 2250);
    assert.strictEqual(websiteBill.items[0].quantity, 2);
    assert.strictEqual(websiteBill.items[0].tax_amount, 180);
    assert.strictEqual(websiteBill.items[0].total_amount, 4680);
    assert.strictEqual(websiteBill.taxable_value, 4500);
    assert.strictEqual(websiteBill.total_tax, 180);
    assert.strictEqual(websiteBill.grand_total, 4680);
    assert.strictEqual(websiteBill.paid_amount, 500);
    assert.strictEqual(websiteBill.balance_due, 4180);
    pass('Website date-adjusted room rent, GST, total, paid and balance match on the bill');

    console.log(`\n  ALL ${passCount} INVOICE DETAIL TESTS PASSED\n`);
  } catch (err) {
    console.error('\n✖ Invoice detail test failed:', err.message);
    process.exitCode = 1;
  } finally {
    setTimeout(() => process.exit(process.exitCode || 0), 50);
  }
}

run();
