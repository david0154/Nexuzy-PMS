<?php
/**
 * Nexuzy Booking — one-click installer.
 *
 * Works on shared cPanel hosting without SSH, Composer or a build step. The
 * wizard checks the server, collects the hotel and database details, creates the
 * schema, seeds the hotel profile, creates the administrator account and writes
 * an installation lock so this folder can never run twice.
 *
 * Developed by Nexuzy Lab · Powered by Nexuzy PMS · https://nexuzy.in
 */

declare(strict_types=1);

require dirname(__DIR__) . '/app/bootstrap.php';

use App\Services\InstallerService;
use App\Core\Session;

if (session_status() !== PHP_SESSION_ACTIVE) {
    @session_start();
}

$errors = [];
$summary = null;
$installed = InstallerService::isInstalled();
$step = (int) ($_GET['step'] ?? 1);
$requirements = InstallerService::requirements();
$blocking = array_filter($requirements, static fn (array $check): bool => $check['required'] && !$check['ok']);
// Detect the application base URL from the installer's own script path.
// The public installer is served from .../install/ (or .../public/install/ on a
// document root that points at the project root). The internal /public segment
// is never part of the application URL, and only the trailing installer
// directory itself is stripped — subdirectory installs keep their prefix.
$scriptName = str_replace('\\', '/', (string) ($_SERVER['SCRIPT_NAME'] ?? '/'));
$scriptDir = rtrim(dirname($scriptName), '/');
$segments = $scriptDir === '' ? [] : explode('/', trim($scriptDir, '/'));
// Strip a trailing installer entry directory (install / installer).
if (!empty($segments) && in_array((string) end($segments), ['install', 'installer'], true)) {
    array_pop($segments);
}
// Strip an internal public/ document-root segment if it became the tail.
if (!empty($segments) && (string) end($segments) === 'public') {
    array_pop($segments);
}
$urlBase = '/' . implode('/', $segments);
$urlBase = rtrim($urlBase, '/');
$guessedUrl = ((!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') ? 'https://' : 'http://')
    . ($_SERVER['HTTP_HOST'] ?? 'localhost')
    . $urlBase;

if (!isset($_SESSION['nxb_install_token'])) {
    $_SESSION['nxb_install_token'] = bin2hex(random_bytes(24));
}
$token = (string) $_SESSION['nxb_install_token'];

if (!$installed && $_SERVER['REQUEST_METHOD'] === 'POST') {
    if (!hash_equals($token, (string) ($_POST['_token'] ?? ''))) {
        $errors[] = 'Your session expired. Reload the page and try again.';
    } else {
        $data = $_POST;
        $data['app_url'] = rtrim((string) ($data['app_url'] ?? ''), '/');
        $data['db_port'] = (int) ($data['db_port'] ?? 3306);
        $result = InstallerService::install($data);
        if ($result['ok']) {
            $installed = true;
            $summary = $result['summary'] ?? [];
            unset($_SESSION['nxb_install_token']);
        } else {
            $errors = $result['errors'] ?? ['The installation could not be completed.'];
            $step = 2;
        }
    }
}

if ($installed && $summary === null) {
    $summary = ['website' => App\Core\Config::get('app.url', $guessedUrl)];
}

$values = static function (string $key, string $default = '') use ($errors): string {
    return (string) ($_POST[$key] ?? $default);
};
$tzList = ['Asia/Kolkata' => 'Asia/Kolkata (IST)', 'Asia/Dubai' => 'Asia/Dubai', 'Asia/Singapore' => 'Asia/Singapore', 'Europe/London' => 'Europe/London', 'America/New_York' => 'America/New_York', 'Australia/Sydney' => 'Australia/Sydney', 'UTC' => 'UTC'];
$currencies = ['INR' => 'INR — Indian Rupee (₹)', 'USD' => 'USD — US Dollar ($)', 'EUR' => 'EUR — Euro (€)', 'GBP' => 'GBP — Pound (£)', 'AED' => 'AED — UAE Dirham', 'SGD' => 'SGD — Singapore Dollar'];
?>
<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex, nofollow">
    <title>Install Nexuzy Booking</title>
    <style>
        :root {
            --ink: #12201e; --muted: #64726f; --line: #e1e7e4; --surface: #fff;
            --teal: #0f766e; --teal-dark: #0a5a54; --gold: #b08636;
            --bg: #f3f6f5; --danger: #b42318; --danger-soft: #fdecea; --ok: #067647;
        }
        * { box-sizing: border-box; }
        body {
            margin: 0; background: radial-gradient(1200px 600px at 50% -10%, #e6f2f0, var(--bg));
            font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
            color: var(--ink); font-size: 15px; line-height: 1.55; padding: 2.5rem 1rem 4rem;
        }
        .wrap { max-width: 860px; margin: 0 auto; }
        .brand { display: flex; align-items: center; gap: .8rem; margin-bottom: 1.6rem; }
        .mark {
            width: 44px; height: 44px; border-radius: 12px; display: grid; place-items: center;
            background: linear-gradient(135deg, #1c8c81, #0a5a54); color: #fff;
            font-family: Georgia, serif; font-size: 1.5rem; font-weight: 700;
            box-shadow: 0 6px 18px rgba(10, 90, 84, .25);
        }
        .brand h1 { font-size: 1.25rem; margin: 0; letter-spacing: -.01em; }
        .brand p { margin: 0; font-size: .78rem; color: var(--muted); }
        .card { background: var(--surface); border: 1px solid var(--line); border-radius: 16px; box-shadow: 0 10px 30px rgba(18, 32, 30, .07); overflow: hidden; }
        .card__head { padding: 1.1rem 1.4rem; border-bottom: 1px solid var(--line); background: #fafcfb; }
        .card__head h2 { margin: 0; font-size: 1.05rem; }
        .card__head p { margin: .2rem 0 0; font-size: .82rem; color: var(--muted); }
        .card__body { padding: 1.4rem; }
        .steps { display: flex; gap: .4rem; margin-bottom: 1rem; flex-wrap: wrap; font-size: .74rem; }
        .steps span { padding: .3rem .6rem; border-radius: 999px; background: #eef2f0; color: var(--muted); font-weight: 600; }
        .steps span.on { background: var(--teal); color: #fff; }
        h3 { font-size: .82rem; text-transform: uppercase; letter-spacing: .08em; color: var(--muted); margin: 1.6rem 0 .7rem; }
        h3:first-child { margin-top: 0; }
        .grid { display: grid; grid-template-columns: 1fr 1fr; gap: .9rem 1rem; }
        .field { display: grid; gap: .3rem; }
        .field.full { grid-column: 1 / -1; }
        label { font-size: .78rem; font-weight: 600; color: #3f4a47; }
        input, select, textarea {
            width: 100%; padding: .62rem .75rem; border: 1px solid #cfd6d2; border-radius: 9px;
            font: inherit; font-size: .9rem; color: var(--ink); background: #fff;
        }
        textarea { min-height: 90px; resize: vertical; }
        input:focus, select:focus { border-color: var(--teal); outline: 2px solid rgba(15, 118, 110, .18); outline-offset: 1px; }
        .hint { font-size: .72rem; color: var(--muted); }
        .checks { list-style: none; margin: 0; padding: 0; display: grid; gap: .35rem; }
        .checks li { display: flex; justify-content: space-between; gap: 1rem; padding: .5rem .7rem; border: 1px solid var(--line); border-radius: 9px; font-size: .84rem; background: #fbfcfc; }
        .checks .ok { color: var(--ok); font-weight: 700; }
        .checks .bad { color: var(--danger); font-weight: 700; }
        .checks .warn { color: var(--gold); font-weight: 700; }
        .btn {
            display: inline-flex; align-items: center; justify-content: center; gap: .4rem;
            border: 1px solid transparent; border-radius: 10px; padding: .7rem 1.3rem;
            font: inherit; font-size: .92rem; font-weight: 650; cursor: pointer; text-decoration: none;
        }
        .btn--primary { background: var(--teal); color: #fff; box-shadow: 0 6px 16px rgba(15, 118, 110, .22); }
        .btn--primary:hover { background: var(--teal-dark); }
        .btn--ghost { background: #fff; border-color: #cfd6d2; color: #3f4a47; }
        .btn[disabled] { opacity: .5; cursor: not-allowed; }
        .actions { display: flex; gap: .6rem; flex-wrap: wrap; align-items: center; margin-top: 1.4rem; }
        .alert { padding: .8rem 1rem; border-radius: 10px; font-size: .85rem; margin-bottom: 1rem; }
        .alert--error { background: var(--danger-soft); border: 1px solid #f3c9c4; color: #7e1a12; }
        .alert--warn { background: #fdf3e2; border: 1px solid #f2ddbb; color: #7a3a06; }
        .alert--ok { background: #e7f6ee; border: 1px solid #bfe6d1; color: #05543a; }
        .alert ul { margin: .4rem 0 0; padding-left: 1.1rem; }
        .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: .84em; }
        .cred { display: grid; gap: .5rem; }
        .cred div { display: flex; justify-content: space-between; gap: 1rem; border-bottom: 1px dashed var(--line); padding-bottom: .45rem; font-size: .88rem; }
        .cred a { color: var(--teal-dark); word-break: break-all; }
        .foot { margin-top: 1.2rem; text-align: center; font-size: .74rem; color: var(--muted); }
        .foot a { color: var(--teal-dark); }
        @media (max-width: 640px) { .grid { grid-template-columns: 1fr; } body { padding: 1.4rem .8rem 3rem; } }
    </style>
</head>
<body>
<div class="wrap">
    <div class="brand">
        <span class="mark" aria-hidden="true">N</span>
        <div>
            <h1>Nexuzy Booking</h1>
            <p>Hotel booking website installer · v<?= e(NXB_VERSION) ?></p>
        </div>
    </div>

    <div class="steps">
        <span class="<?= $installed ? '' : ($step === 1 ? 'on' : '') ?>">1. Server check</span>
        <span class="<?= $installed ? '' : ($step === 2 ? 'on' : '') ?>">2. Hotel &amp; database</span>
        <span class="<?= $installed ? 'on' : '' ?>">3. Installed</span>
    </div>

    <?php if ($errors): ?>
        <div class="alert alert--error">
            <strong>The installation needs attention.</strong>
            <ul>
                <?php foreach ($errors as $error): ?><li><?= e($error) ?></li><?php endforeach; ?>
            </ul>
        </div>
    <?php endif; ?>

    <?php if ($installed): ?>
        <div class="card">
            <div class="card__head">
                <h2>Installation complete</h2>
                <p>Nexuzy Booking is ready. Keep the details below and then lock the installer.</p>
            </div>
            <div class="card__body">
                <div class="alert alert--ok">
                    <strong>Your booking website is live.</strong> The installer has written the configuration,
                    created the database schema, seeded the hotel profile and created your administrator account.
                </div>
                <div class="cred">
                    <div><span>Website</span><a href="<?= e((string) ($summary['website'] ?? $guessedUrl)) ?>"><?= e((string) ($summary['website'] ?? $guessedUrl)) ?></a></div>
                    <div><span>Admin panel</span><a href="<?= e((string) ($summary['admin'] ?? ($guessedUrl . '/admin/login'))) ?>"><?= e((string) ($summary['admin'] ?? ($guessedUrl . '/admin/login'))) ?></a></div>
                    <?php if (!empty($summary['admin_email'])): ?>
                        <div><span>Administrator</span><span class="mono"><?= e((string) $summary['admin_email']) ?></span></div>
                    <?php endif; ?>
                    <div><span>Install lock</span><span class="mono">storage/installed.lock</span></div>
                </div>

                <h3>Now do these three things</h3>
                <ol style="font-size:.88rem;padding-left:1.2rem;margin:0">
                    <li><strong>Delete the <span class="mono">installer/</span> folder</strong> (or rename it). It refuses to run again, but deleting it removes the surface entirely.</li>
                    <li>Sign in to the admin panel and open <strong>Settings</strong>: confirm your hotel details, add room photographs and configure SMTP and Razorpay.</li>
                    <li>Connect Nexuzy PMS from <strong>Settings → Nexuzy PMS</strong>, then paste the generated key into your PMS under <em>Settings → Integrations</strong>.</li>
                </ol>

                <h3>Schedule these cPanel cron jobs</h3>
                <div class="hint" style="line-height:1.9">
                    <div class="mono">*/5 * * * * php <?= e(dirname(NXB_ROOT)) ?>/cron/expire-bookings.php</div>
                    <div class="mono">*/5 * * * * php <?= e(dirname(NXB_ROOT)) ?>/cron/process-booking-queue.php</div>
                    <div class="mono">*/5 * * * * php <?= e(dirname(NXB_ROOT)) ?>/cron/send-booking-emails.php</div>
                    <div class="mono">*/15 * * * * php <?= e(dirname(NXB_ROOT)) ?>/cron/reconcile-payments.php</div>
                    <div class="mono">0 */6 * * * php <?= e(dirname(NXB_ROOT)) ?>/cron/backup-database.php</div>
                    <div class="mono">0 2 * * * php <?= e(dirname(NXB_ROOT)) ?>/cron/backup-files.php</div>
                </div>

                <div class="actions">
                    <a class="btn btn--primary" href="<?= e((string) ($summary['admin'] ?? ($guessedUrl . '/admin/login'))) ?>">Open the admin panel</a>
                    <a class="btn btn--ghost" href="<?= e((string) ($summary['website'] ?? $guessedUrl)) ?>">View the website</a>
                </div>
            </div>
        </div>
    <?php elseif ($step === 1): ?>
        <div class="card">
            <div class="card__head">
                <h2>Server requirements</h2>
                <p>These checks run on your hosting account. Nothing is written yet.</p>
            </div>
            <div class="card__body">
                <ul class="checks">
                    <?php foreach ($requirements as $check): ?>
                        <li>
                            <span><?= e($check['label']) ?><br><span class="hint"><?= e($check['detail']) ?></span></span>
                            <span class="<?= $check['ok'] ? 'ok' : ($check['required'] ? 'bad' : 'warn') ?>">
                                <?= $check['ok'] ? 'Ready' : ($check['required'] ? 'Required' : 'Optional') ?>
                            </span>
                        </li>
                    <?php endforeach; ?>
                </ul>

                <?php if ($blocking): ?>
                    <div class="alert alert--error" style="margin-top:1rem">
                        <strong>Fix the required items above before continuing.</strong>
                        Most cPanel hosts can enable the missing PHP extensions from “Select PHP Version → Extensions”.
                    </div>
                <?php endif; ?>

                <div class="alert alert--warn" style="margin-top:1rem">
                    <strong>Before you start:</strong> create an empty MySQL database and user in cPanel → MySQL® Databases,
                    and grant that user all privileges on the database. Keep the name, user and password handy.
                </div>

                <div class="actions">
                    <a class="btn btn--primary <?= $blocking ? 'disabled' : '' ?>" href="<?= $blocking ? '#' : '?step=2' ?>" <?= $blocking ? 'aria-disabled="true" onclick="return false"' : '' ?>>Continue to setup</a>
                    <a class="btn btn--ghost" href="?step=1">Re-check server</a>
                </div>
            </div>
        </div>
    <?php else: ?>
        <form method="post" action="?step=2">
            <input type="hidden" name="_token" value="<?= e($token) ?>">
            <div class="card">
                <div class="card__head">
                    <h2>Hotel &amp; database setup</h2>
                    <p>Everything here can be changed later in the admin panel.</p>
                </div>
                <div class="card__body">
                    <h3>Website</h3>
                    <div class="grid">
                        <div class="field">
                            <label for="app_name">Website name</label>
                            <input type="text" id="app_name" name="app_name" value="<?= e($values('app_name', 'Nexuzy Booking')) ?>" required maxlength="120">
                        </div>
                        <div class="field">
                            <label for="app_url">Website URL</label>
                            <input type="url" id="app_url" name="app_url" value="<?= e($values('app_url', $guessedUrl)) ?>" required>
                            <span class="hint">Include https:// and no trailing slash.</span>
                        </div>
                        <div class="field">
                            <label for="currency">Currency</label>
                            <select id="currency" name="currency">
                                <?php foreach ($currencies as $code => $label): ?>
                                    <option value="<?= e($code) ?>" <?= $values('currency', 'INR') === $code ? 'selected' : '' ?>><?= e($label) ?></option>
                                <?php endforeach; ?>
                            </select>
                        </div>
                        <div class="field">
                            <label for="timezone">Time zone</label>
                            <select id="timezone" name="timezone">
                                <?php foreach ($tzList as $tz => $label): ?>
                                    <option value="<?= e($tz) ?>" <?= $values('timezone', 'Asia/Kolkata') === $tz ? 'selected' : '' ?>><?= e($label) ?></option>
                                <?php endforeach; ?>
                            </select>
                        </div>
                    </div>

                    <h3>Hotel profile</h3>
                    <div class="grid">
                        <div class="field">
                            <label for="hotel_name">Hotel name</label>
                            <input type="text" id="hotel_name" name="hotel_name" value="<?= e($values('hotel_name')) ?>" required maxlength="160">
                        </div>
                        <div class="field">
                            <label for="tagline">Tagline</label>
                            <input type="text" id="tagline" name="tagline" value="<?= e($values('tagline', 'A calm, comfortable stay — book direct with us.')) ?>" maxlength="240">
                        </div>
                        <div class="field full">
                            <label for="hotel_address">Address</label>
                            <input type="text" id="hotel_address" name="hotel_address" value="<?= e($values('hotel_address')) ?>" maxlength="200">
                        </div>
                        <div class="field">
                            <label for="hotel_city">City</label>
                            <input type="text" id="hotel_city" name="hotel_city" value="<?= e($values('hotel_city')) ?>" maxlength="120">
                        </div>
                        <div class="field">
                            <label for="hotel_state">State</label>
                            <input type="text" id="hotel_state" name="hotel_state" value="<?= e($values('hotel_state')) ?>" maxlength="120">
                        </div>
                        <div class="field">
                            <label for="hotel_pincode">PIN code</label>
                            <input type="text" id="hotel_pincode" name="hotel_pincode" value="<?= e($values('hotel_pincode')) ?>" maxlength="20">
                        </div>
                        <div class="field">
                            <label for="hotel_phone">Phone</label>
                            <input type="tel" id="hotel_phone" name="hotel_phone" value="<?= e($values('hotel_phone')) ?>" maxlength="40">
                        </div>
                        <div class="field">
                            <label for="hotel_email">Reservations email</label>
                            <input type="email" id="hotel_email" name="hotel_email" value="<?= e($values('hotel_email')) ?>" maxlength="160">
                        </div>
                        <div class="field">
                            <label for="hotel_gstin">GSTIN (optional)</label>
                            <input type="text" id="hotel_gstin" name="hotel_gstin" value="<?= e($values('hotel_gstin')) ?>" maxlength="20">
                        </div>
                        <div class="field">
                            <label for="checkin_time">Check-in time</label>
                            <input type="time" id="checkin_time" name="checkin_time" value="<?= e($values('checkin_time', '14:00')) ?>">
                        </div>
                        <div class="field">
                            <label for="checkout_time">Check-out time</label>
                            <input type="time" id="checkout_time" name="checkout_time" value="<?= e($values('checkout_time', '11:00')) ?>">
                        </div>
                    </div>

                    <h3>Database</h3>
                    <div class="grid">
                        <div class="field">
                            <label for="db_host">Database host</label>
                            <input type="text" id="db_host" name="db_host" value="<?= e($values('db_host', 'localhost')) ?>" required>
                        </div>
                        <div class="field">
                            <label for="db_port">Port</label>
                            <input type="number" id="db_port" name="db_port" value="<?= e($values('db_port', '3306')) ?>" min="1" max="65535">
                        </div>
                        <div class="field">
                            <label for="db_name">Database name</label>
                            <input type="text" id="db_name" name="db_name" value="<?= e($values('db_name')) ?>" required>
                        </div>
                        <div class="field">
                            <label for="db_user">Database user</label>
                            <input type="text" id="db_user" name="db_user" value="<?= e($values('db_user')) ?>" required>
                        </div>
                        <div class="field">
                            <label for="db_pass">Database password</label>
                            <input type="password" id="db_pass" name="db_pass" value="<?= e($values('db_pass')) ?>" autocomplete="off">
                        </div>
                    </div>

                    <h3>Administrator account</h3>
                    <div class="grid">
                        <div class="field">
                            <label for="admin_name">Your name</label>
                            <input type="text" id="admin_name" name="admin_name" value="<?= e($values('admin_name')) ?>" required maxlength="160">
                        </div>
                        <div class="field">
                            <label for="admin_email">Admin email</label>
                            <input type="email" id="admin_email" name="admin_email" value="<?= e($values('admin_email')) ?>" required maxlength="190">
                        </div>
                        <div class="field">
                            <label for="admin_password">Password</label>
                            <input type="password" id="admin_password" name="admin_password" required minlength="8" autocomplete="new-password">
                            <span class="hint">At least 8 characters. Stored with Argon2id or bcrypt.</span>
                        </div>
                        <div class="field">
                            <label for="admin_password_confirm">Confirm password</label>
                            <input type="password" id="admin_password_confirm" name="admin_password_confirm" required minlength="8" autocomplete="new-password">
                        </div>
                    </div>

                    <h3>Email (optional — can be added later)</h3>
                    <div class="grid">
                        <div class="field">
                            <label for="smtp_host">SMTP host</label>
                            <input type="text" id="smtp_host" name="smtp_host" value="<?= e($values('smtp_host')) ?>" placeholder="mail.yourhotel.com">
                        </div>
                        <div class="field">
                            <label for="smtp_port">Port</label>
                            <input type="number" id="smtp_port" name="smtp_port" value="<?= e($values('smtp_port', '587')) ?>" min="1" max="65535">
                        </div>
                        <div class="field">
                            <label for="smtp_secure">Encryption</label>
                            <select id="smtp_secure" name="smtp_secure">
                                <option value="tls">STARTTLS (587)</option>
                                <option value="ssl">SSL (465)</option>
                                <option value="none">None</option>
                            </select>
                        </div>
                        <div class="field">
                            <label for="smtp_username">Username</label>
                            <input type="text" id="smtp_username" name="smtp_username" value="<?= e($values('smtp_username')) ?>" autocomplete="off">
                        </div>
                        <div class="field">
                            <label for="smtp_password">Password</label>
                            <input type="password" id="smtp_password" name="smtp_password" autocomplete="new-password">
                        </div>
                        <div class="field">
                            <label for="smtp_from_email">From email</label>
                            <input type="email" id="smtp_from_email" name="smtp_from_email" value="<?= e($values('smtp_from_email')) ?>">
                        </div>
                    </div>

                    <h3>Google sign-in (optional)</h3>
                    <div class="grid">
                        <div class="field">
                            <label for="google_client_id">Client ID</label>
                            <input type="text" id="google_client_id" name="google_client_id" value="<?= e($values('google_client_id')) ?>">
                        </div>
                        <div class="field">
                            <label for="google_client_secret">Client secret</label>
                            <input type="password" id="google_client_secret" name="google_client_secret" autocomplete="new-password">
                        </div>
                    </div>

                    <h3>Razorpay (optional)</h3>
                    <div class="grid">
                        <div class="field">
                            <label for="razorpay_key_id">Key ID</label>
                            <input type="text" id="razorpay_key_id" name="razorpay_key_id" value="<?= e($values('razorpay_key_id')) ?>">
                        </div>
                        <div class="field">
                            <label for="razorpay_key_secret">Key secret</label>
                            <input type="password" id="razorpay_key_secret" name="razorpay_key_secret" autocomplete="new-password">
                        </div>
                        <div class="field">
                            <label for="razorpay_webhook_secret">Webhook secret</label>
                            <input type="password" id="razorpay_webhook_secret" name="razorpay_webhook_secret" autocomplete="new-password">
                        </div>
                        <div class="field">
                            <label for="razorpay_mode">Mode</label>
                            <select id="razorpay_mode" name="razorpay_mode">
                                <option value="test">Test</option>
                                <option value="live">Live</option>
                            </select>
                        </div>
                    </div>

                    <div class="alert alert--warn" style="margin-top:1.4rem">
                        <strong>Nexuzy PMS is connected after installation.</strong>
                        Finish this wizard first, then open <em>Admin → Settings → Nexuzy PMS</em> to generate your
                        integration credentials. No Nexuzy account, licence or developer key is involved.
                    </div>

                    <div class="actions">
                        <button class="btn btn--primary" type="submit">Install Nexuzy Booking</button>
                        <a class="btn btn--ghost" href="?step=1">Back to server check</a>
                    </div>
                    <p class="hint" style="margin-top:.8rem">
                        The installer creates tables in the database you entered, writes <span class="mono">config/config.php</span>
                        and creates <span class="mono">storage/installed.lock</span>.
                    </p>
                </div>
            </div>
        </form>
    <?php endif; ?>

    <p class="foot">
        Nexuzy Booking v<?= e(NXB_VERSION) ?> · Developed by <a href="https://nexuzy.in" target="_blank" rel="noopener">Nexuzy Lab</a> · Powered by Nexuzy PMS
    </p>
</div>
</body>
</html>
