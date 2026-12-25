// Hotel header layout on bill PDFs.
// Long hotel addresses must wrap without overlapping the phone/email line or
// the GSTIN line. The shared PDF service builds every PMS bill, receipt,
// invoice and group settlement document.
const assert = require('assert');
const zlib = require('zlib');
const { generateInvoicePdf } = require('../server/services/pdf');

function pdfContent(pdf) {
  const raw = pdf.toString('latin1');
  const streams = [];
  let cursor = 0;
  while ((cursor = raw.indexOf('stream', cursor)) !== -1) {
    const start = cursor + 6;
    const end = raw.indexOf('endstream', start);
    if (end === -1) break;
    const data = raw.slice(start, end).replace(/^\r?\n/, '').replace(/\r?\n$/, '');
    try {
      streams.push(zlib.inflateSync(Buffer.from(data, 'latin1')).toString('latin1'));
    } catch (err) {
      // Not a compressed content stream.
    }
    cursor = end + 9;
  }
  return streams.join('\n');
}

function decodedText(tjArray) {
  let text = '';
  const pattern = /<([0-9a-fA-F]+)>/g;
  let match;
  while ((match = pattern.exec(tjArray)) !== null) {
    text += Buffer.from(match[1], 'hex').toString('latin1');
  }
  return text;
}

function textRows(content) {
  const rows = [];
  const pattern = /1 0 0 1 ([\d.-]+) ([\d.-]+) Tm\s*\/F\d+ [\d.]+ Tf\s*\[([^\]]*)\] TJ/g;
  let match;
  while ((match = pattern.exec(content)) !== null) {
    rows.push({ x: Number(match[1]), y: Number(match[2]), text: decodedText(match[3]) });
  }
  return rows;
}

async function run() {
  const pdf = await generateInvoicePdf({
    invoice_number: 'INV-HEADER-TEST',
    date: '2026-12-22',
    is_tax_invoice: true,
    property: {
      name: 'HOTEL RAJ SONIA',
      address: 'OLD DIGHA, NEAR DIGHA POLICE STATION,WB -721428',
      city: 'Purba Medinipur',
      state: 'West Bengal',
      phone: '9831143330/8001132208',
      email: 'reservations@hotelrajsonia.example',
      website_name: 'Hotel Raj Sonia Official Website',
      website_url: 'https://www.hotelrajsonia.example/rooms-and-offers',
      gstin: '19BAEPS7949M2ZN'
    },
    customer: { name: 'Header Test Guest' },
    items: [{ description: 'Room charge', department: 'room_rent', quantity: 1, unit_price: 1000, tax_rate: 12, tax_amount: 120, total_amount: 1120 }],
    subtotal: 1000, cgst: 60, sgst: 60, total_tax: 120, grand_total: 1120, paid_amount: 0, balance_due: 1120
  });
  assert.ok(Buffer.isBuffer(pdf) && pdf.slice(0, 5).toString() === '%PDF-', 'bill must be a PDF');

  const rows = textRows(pdfContent(pdf));
  assert.ok(rows.length > 0, 'PDF content text is readable');

  const nameRow = rows.find(row => row.text === 'HOTEL RAJ SONIA');
  assert.ok(nameRow, 'hotel name is printed in the header');

  const contactRow = rows.find(row => row.text.includes('Phone:') && row.text.includes('Email:'));
  assert.ok(contactRow, 'phone and email are printed together in the header');

  const gstinRow = rows.find(row => row.text.includes('GSTIN: 19BAEPS7949M2ZN'));
  assert.ok(gstinRow, 'hotel GSTIN is printed in the header');

  const addressRows = rows.filter(row =>
    row.y < nameRow.y && row.y > contactRow.y &&
    /OLD DIGHA|NEAR DIGHA|721428|Purba|West|Bengal/.test(row.text)
  );
  assert.ok(addressRows.length >= 2, 'long hotel address wraps to more than one line');

  const lastAddressY = Math.min(...addressRows.map(row => row.y));
  assert.ok(nameRow.y > Math.max(...addressRows.map(row => row.y)), 'address stays below the hotel name');
  assert.ok(lastAddressY - contactRow.y >= 10, 'phone/email line stays clear of the wrapped address');
  assert.ok(contactRow.y - gstinRow.y >= 10, 'GSTIN line stays clear of the contact line');

  const websiteNameRow = rows.find(row => row.text.includes('Website: Hotel Raj Sonia Official Website'));
  const websiteUrlRow = rows.find(row => row.text.trim() === 'https://www.hotelrajsonia.example/rooms-and-offers');
  assert.ok(websiteNameRow, 'website name is printed in the header');
  assert.ok(websiteUrlRow, 'website URL is printed in the header');
  assert.ok(websiteNameRow.y < contactRow.y && websiteNameRow.y > websiteUrlRow.y, 'website name sits below contact and above the URL');
  assert.ok(websiteUrlRow.y > gstinRow.y, 'website URL sits above the GSTIN line');
  assert.ok(websiteNameRow.y - websiteUrlRow.y >= 10, 'website lines stay clear of each other');
  assert.ok(websiteUrlRow.y - gstinRow.y >= 10, 'GSTIN line stays clear of the website URL');

  console.log('✔ Bill PDF hotel header wraps long address and website lines without overlapping contact or GSTIN');
}

run().then(() => {
  process.exit(0);
}).catch(err => {
  console.error('✗ Bill header test failed:', err && (err.stack || err.message || err));
  process.exit(1);
});
