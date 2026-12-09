// Job handlers registered at boot.
//
// Keeping them in one place makes the set of background work visible, and lets
// the runner stay independent of the modules that enqueue jobs (no cycles).

const jobs = require('./jobs');
const mailer = require('./mailer');

// Sends a plain mail with the SMTP settings that are current when the job runs,
// so a job queued before the administrator fixed the mail server still works
// after the fix instead of replaying an old, broken configuration.
jobs.register('mail.send', async (payload) => {
  const config = await mailer.getSmtpConfig();
  if (!config) throw new Error('SMTP is not configured.');
  if (!payload || !payload.to) throw new Error('The job has no recipient.');
  await mailer.sendMail(config, {
    from_name: payload.from_name || 'Nexuzy PMS',
    to: payload.to,
    subject: payload.subject || 'Nexuzy PMS',
    text: payload.text || '',
    ...(payload.html ? { html: payload.html } : {})
  });
});

// Automatic guest confirmation mail after a booking is confirmed. A booking
// without a guest email, or one that is no longer confirmed, is a normal end of
// the job: it is not retried. A mail server problem is retried with backoff.
jobs.register('mail.booking_confirmation', async (payload) => {
  const bookingMail = require('./booking-mail');
  const result = await bookingMail.sendNow(payload && payload.reservation_id);
  if (result.sent) return;
  if (result.retry) throw new Error(result.reason || 'The confirmation email was not sent.');
  console.info(`Confirmation mail skipped: ${result.reason}`);
});

// Outbound status push to the hotel's own booking website. Queued instead of
// awaited so a slow or offline website never delays the front desk, and a
// failed push is retried with backoff instead of being lost.
jobs.register('website.push_booking_status', async (payload) => {
  const websiteSync = require('./website-sync');
  if (!payload || !payload.property_id || !payload.reservation) {
    throw new Error('The website push job has no reservation.');
  }
  await websiteSync.pushBookingStatus(
    payload.property_id,
    payload.reservation,
    payload.type,
    payload.reason || null,
    payload.assigned_room || null,
    payload.extra || {}
  );
});

module.exports = {};
