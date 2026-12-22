const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const secretBox = require(path.join(root, 'server/services/secret-box'));
const mailer = require(path.join(root, 'server/services/mailer'));

function read(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

// 1. Secret-box seals and opens values, and legacy plaintext still reads.
const sealed = secretBox.seal('app-password-123');
assert.ok(sealed.startsWith('enc:v1:'), 'sealed value must carry the version prefix');
assert.ok(!sealed.includes('app-password-123'), 'sealed value must not contain plaintext');
assert.strictEqual(secretBox.open(sealed), 'app-password-123', 'sealed value round-trips');
assert.strictEqual(secretBox.open('legacy-plain'), 'legacy-plain', 'legacy plaintext value still reads');
assert.ok(secretBox.seal(sealed) === sealed, 'sealing twice must not double-encrypt');

// 2. SMTP config stores the password sealed and keeps host/user readable.
const serialized = mailer.serializeSmtpConfig({
  host: 'smtp.example.com', port: 587, secure: false, user: 'front@example.com',
  pass: 'mail-secret', from_email: 'front@example.com'
});
const stored = JSON.parse(serialized);
assert.strictEqual(stored.host, 'smtp.example.com');
assert.ok(stored.pass.startsWith('enc:v1:'), 'SMTP password is sealed at rest');
assert.strictEqual(secretBox.open(stored.pass), 'mail-secret', 'SMTP password opens when loaded');

// 3. Google Drive config encrypts its service account private key at rest.
const gdrive = read('server/services/gdrive.js');
assert.ok(gdrive.includes("require('./secret-box')"), 'gdrive uses the secret box');
assert.ok(gdrive.includes('secretBox.seal(String(config.private_key'), 'gdrive seals the private key');
assert.ok(gdrive.includes('secretBox.open(String(config.private_key'), 'gdrive opens the private key');
assert.strictEqual(mailer.serializeSmtpConfig({ host: 'smtp.example.com', user: 'a@b.com', pass: 'x' }).includes('"pass":"x"'), false);

// 4. Cancelling a website booking in PMS sends the refund to the website.
const reservations = read('server/modules/reservations/routes.js');
assert.ok(reservations.includes("'payment.refunded'"), 'separate PMS refunds push payment.refunded');
assert.ok(reservations.includes('websiteRefundExtra'), 'refund payload helper exists');
assert.ok(reservations.includes("refund_amount: amount"), 'refund payload includes the amount');
assert.ok(reservations.includes('refund_reference'), 'refund payload includes a stable reference');
assert.ok(reservations.includes('refunded_amount'), 'refund payload includes the cumulative refunded total');
const cancelBlock = reservations.slice(reservations.indexOf("router.post('/:id/cancel'"));
assert.ok(cancelBlock.includes('result.refund') && cancelBlock.includes('websiteRefundExtra'), 'cancel with refund includes refund fields');

// 5. Website receives both events and marks the booking refunded.
const pms = read('booking-website/app/Services/PmsService.php');
assert.ok(pms.includes("case 'payment.refunded':"), 'website handles payment.refunded');
assert.ok(pms.includes("$payload['refund_amount']"), 'website reads refund amount from booking.cancelled');
const refundService = read('booking-website/app/Services/RefundService.php');
assert.ok(refundService.includes('function recordPmsRefund'), 'website records PMS refunds');
assert.ok(refundService.includes("'gateway_refund_id' => $gatewayId"), 'PMS refund is idempotent');
const view = read('booking-website/resources/views/booking/show.php');
assert.ok(view.includes('Refunds') && view.includes('Refunded'), 'booking page shows the refund');

// 6. Website sends security headers from every response.
const response = read('booking-website/app/Core/Response.php');
assert.ok(response.includes("'X-Frame-Options' => 'SAMEORIGIN'"));
assert.ok(response.includes('Strict-Transport-Security'));

console.log('ALL v1.4.0 SECURITY AND REFUND TESTS PASSED');
