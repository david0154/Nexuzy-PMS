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

module.exports = {};
