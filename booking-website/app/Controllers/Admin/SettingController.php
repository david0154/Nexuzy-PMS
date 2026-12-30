<?php

declare(strict_types=1);

namespace App\Controllers\Admin;

use App\Controllers\Controller;
use App\Core\App;
use App\Core\Auth;
use App\Core\Crypto;
use App\Core\DB;
use App\Core\Logger;
use App\Core\Request;
use App\Core\Response;
use App\Core\Session;
use App\Core\Settings;
use App\Services\AiService;
use App\Services\CashfreeService;
use App\Services\GoogleReviewsService;
use App\Services\GoogleService;
use App\Services\HtmlSanitizer;
use App\Services\MailService;
use App\Services\PmsService;
use App\Services\PaytmService;
use App\Services\PolicyService;
use App\Services\RazorpayService;
use App\Services\Scheduler;
use App\Services\UploadService;

final class SettingController extends Controller
{
    public function index(Request $request): Response
    {
        return $this->adminView('admin/settings/index', [
            'title' => 'Settings — ' . App::hotel()['name'],
            'metaDescription' => '',
            'hotel' => App::hotel(),
            'settings' => Settings::all(),
            'pms' => PmsService::connectionStatus(),
            'connection' => PmsService::connection(),
            'connections' => PmsService::connections(),
            'apiBaseUrl' => App::baseUrl(),
            'detectedBaseUrl' => App::detectedBaseUrl(),
            'policyPages' => self::policyPages(),
            'googleReviewsCache' => GoogleReviewsService::cached(),
            'mailSummary' => MailService::deliverySummary(),
            'mailFailure' => MailService::lastFailure(),
            'smtpStatus' => MailService::smtpStatus(),
            'scheduler' => Scheduler::status(),
            'active' => 'settings',
        ]);
    }

    /**
     * The legal pages edited from the Policies tab. They are stored as CMS
     * pages so the public footer, checkout and PDFs share one source.
     *
     * @return array<string, array<string, mixed>>
     */
    private static function policyPages(): array
    {
        $slugs = ['privacy', 'terms', 'refund', 'cancellation', 'cookie', 'payment-policy', 'booking-policy'];
        $pages = [];
        foreach ($slugs as $slug) {
            $row = DB::fetch('SELECT * FROM pages WHERE slug = ?', [$slug]);
            if ($row) {
                $pages[$slug] = $row;
            }
        }
        return $pages;
    }

    public function hotel(Request $request): Response
    {
        $data = [
            'name' => mb_substr(trim((string) $request->input('name', '')), 0, 160),
            'legal_name' => mb_substr(trim((string) $request->input('legal_name', '')), 0, 200) ?: null,
            'tagline' => mb_substr(trim((string) $request->input('tagline', '')), 0, 240) ?: null,
            'description' => (string) $request->input('description', ''),
            'address_line1' => mb_substr(trim((string) $request->input('address_line1', '')), 0, 200) ?: null,
            'address_line2' => mb_substr(trim((string) $request->input('address_line2', '')), 0, 200) ?: null,
            'city' => mb_substr(trim((string) $request->input('city', '')), 0, 120) ?: null,
            'state' => mb_substr(trim((string) $request->input('state', '')), 0, 120) ?: null,
            'pincode' => mb_substr(trim((string) $request->input('pincode', '')), 0, 20) ?: null,
            'country' => mb_substr(trim((string) $request->input('country', 'India')), 0, 80),
            'phone' => mb_substr(trim((string) $request->input('phone', '')), 0, 40) ?: null,
            'alternate_phone' => mb_substr(trim((string) $request->input('alternate_phone', '')), 0, 40) ?: null,
            'email' => mb_substr(trim((string) $request->input('email', '')), 0, 160) ?: null,
            'website' => mb_substr(trim((string) $request->input('website', '')), 0, 255) ?: null,
            'gstin' => mb_substr(strtoupper(trim((string) $request->input('gstin', ''))), 0, 20) ?: null,
            'checkin_time' => (string) $request->input('checkin_time', '14:00'),
            'checkout_time' => (string) $request->input('checkout_time', '11:00'),
            'whatsapp_number' => mb_substr(trim((string) $request->input('whatsapp_number', '')), 0, 40) ?: null,
            'facebook_url' => mb_substr(trim((string) $request->input('facebook_url', '')), 0, 255) ?: null,
            'instagram_url' => mb_substr(trim((string) $request->input('instagram_url', '')), 0, 255) ?: null,
            'twitter_url' => mb_substr(trim((string) $request->input('twitter_url', '')), 0, 255) ?: null,
            'map_embed' => HtmlSanitizer::clean((string) $request->input('map_embed', ''), true) ?: null,
            'latitude' => $request->input('latitude') !== '' ? (float) $request->input('latitude') : null,
            'longitude' => $request->input('longitude') !== '' ? (float) $request->input('longitude') : null,
            'updated_at' => gmdate('Y-m-d H:i:s'),
        ];
        if ($data['name'] === '') {
            Session::flash('error', 'The hotel name is required.');
            return Response::redirect('/admin/settings');
        }
        foreach (['website', 'facebook_url', 'instagram_url', 'twitter_url'] as $urlKey) {
            if ($data[$urlKey] !== null && preg_match('#^https?://#i', (string) $data[$urlKey]) !== 1) {
                $data[$urlKey] = null;
            }
        }

        $hotel = App::hotel();
        $oldName = trim((string) ($hotel['name'] ?? ''));
        DB::update('hotels', $data, 'id = ?', [(int) $hotel['id']]);
        Settings::setMany([
            'hotel_name' => $data['name'],
            'hotel_email' => (string) $data['email'],
            'hotel_phone' => (string) $data['phone'],
            'hotel_address' => trim(implode(', ', array_filter([$data['address_line1'], $data['address_line2'], $data['city'], $data['state'], $data['pincode']]))),
            'admin_notification_email' => (string) $request->input('admin_notification_email', $data['email']),
            'maintenance_mode' => $request->boolean('maintenance_mode') ? '1' : '0',
            'policy_hotel_name' => $data['name'],
        ]);
        if ($oldName !== '' && $oldName !== $data['name']) {
            // Keep saved legal pages in step with the new hotel name.
            PolicyService::renameHotelInPolicies($oldName, $data['name']);
        }
        App::forgetHotel();
        Logger::activity('settings.hotel', 'settings');
        Session::flash('success', 'Hotel information saved.');
        return Response::redirect('/admin/settings');
    }

    public function branding(Request $request): Response
    {
        $hotel = App::hotel();
        $data = ['updated_at' => gmdate('Y-m-d H:i:s')];

        foreach (['logo' => 'logo_path', 'favicon' => 'favicon_path', 'hero_image' => 'hero_image'] as $field => $column) {
            $file = $request->file($field);
            if ($file) {
                $upload = UploadService::image($file, 'branding');
                if ($upload['ok']) {
                    if (!empty($hotel[$column])) {
                        UploadService::delete((string) $hotel[$column]);
                    }
                    $data[$column] = $upload['path'];
                } else {
                    Session::flash('error', ucfirst($field) . ': ' . $upload['error']);
                }
            }
        }

        if (count($data) > 1) {
            DB::update('hotels', $data, 'id = ?', [(int) $hotel['id']]);
            App::forgetHotel();
        }
        // Website theme shown to every visitor until they pick one themselves.
        $themeStyle = (string) $request->input('theme_style', 'luxe');
        if (!in_array($themeStyle, ['house', 'classic', 'flat', 'professional', '3d', 'glass', 'v2', 'luxe'], true)) {
            $themeStyle = 'house';
        }
        $brandingSettings = ['theme_style' => $themeStyle];
        // Admin-managed section images used on the homepage, About and Restaurant pages.
        foreach (['lobby_image' => 'remove_lobby_image', 'restaurant_image' => 'remove_restaurant_image'] as $field => $removeField) {
            $current = trim((string) Settings::get($field, ''));
            if ($request->boolean($removeField)) {
                if (str_starts_with($current, 'uploads/')) {
                    UploadService::delete($current);
                }
                $brandingSettings[$field] = '';
                $current = '';
            }
            $file = $request->file($field);
            if ($file) {
                $upload = UploadService::image($file, 'branding');
                if ($upload['ok']) {
                    if (str_starts_with($current, 'uploads/')) {
                        UploadService::delete($current);
                    }
                    $brandingSettings[$field] = $upload['path'];
                } else {
                    Session::flash('error', ucfirst(str_replace('_', ' ', $field)) . ': ' . $upload['error']);
                }
            }
        }
        Settings::setMany($brandingSettings);
        Logger::activity('settings.branding', 'settings');
        Session::flash('success', 'Branding updated.');
        return Response::redirect('/admin/settings');
    }

    public function booking(Request $request): Response
    {
        $advanceType = (string) $request->input('advance_type', 'percent') === 'fixed' ? 'fixed' : 'percent';
        $expiry = (int) $request->input('pending_expiry_hours', 72);
        $allowed = [24, 48, 72, 96];
        $custom = (int) $request->input('pending_expiry_custom', 0);
        if (!in_array($expiry, $allowed, true)) {
            $expiry = $custom >= 1 && $custom <= 720 ? $custom : 72;
        }

        Settings::setMany([
            'advance_type' => $advanceType,
            'advance_value' => (string) max(0, (float) $request->input('advance_value', 30)),
            'pending_expiry_hours' => (string) $expiry,
            'hold_enabled' => $request->boolean('hold_enabled') ? '1' : '0',
            'hold_minutes' => (string) max(15, (int) $request->input('hold_minutes', 240)),
            'guest_cancel_enabled' => $request->boolean('guest_cancel_enabled') ? '1' : '0',
            'balance_payment_mode' => in_array($request->input('balance_payment_mode'), ['at_hotel', 'online', 'both'], true) ? (string) $request->input('balance_payment_mode') : 'at_hotel',
            'round_total' => $request->boolean('round_total') ? '1' : '0',
            'checkin_instructions' => (string) $request->input('checkin_instructions', ''),
            'cancellation_policy_summary' => (string) $request->input('cancellation_policy_summary', ''),
        ]);
        Logger::activity('settings.booking', 'settings', null, ['expiry_hours' => $expiry]);
        Session::flash('success', 'Booking rules saved.');
        return Response::redirect('/admin/settings');
    }

    public function payments(Request $request): Response
    {
        Settings::setMany([
            // The on/off switches are their own actions; this form carries the
            // current state in hidden fields, so a settings save never changes it.
            'razorpay_enabled' => $request->boolean('razorpay_enabled') ? '1' : '0',
            'razorpay_mode' => (string) $request->input('razorpay_mode', 'test') === 'live' ? 'live' : 'test',
            'razorpay_key_id' => trim((string) $request->input('razorpay_key_id', '')),
            'cashfree_enabled' => $request->boolean('cashfree_enabled') ? '1' : '0',
            'cashfree_mode' => (string) $request->input('cashfree_mode', 'test') === 'live' ? 'live' : 'test',
            'cashfree_client_id' => trim((string) $request->input('cashfree_client_id', '')),
            'paytm_enabled' => $request->boolean('paytm_enabled') ? '1' : '0',
            'paytm_mode' => (string) $request->input('paytm_mode', 'test') === 'live' ? 'live' : 'test',
            'paytm_merchant_id' => trim((string) $request->input('paytm_merchant_id', '')),
            'paytm_website' => mb_substr(trim((string) $request->input('paytm_website', '')), 0, 60),
            'currency_code' => strtoupper(substr(trim((string) $request->input('currency_code', 'INR')), 0, 3)),
            'currency_symbol' => mb_substr(trim((string) $request->input('currency_symbol', '₹')), 0, 6),
        ]);

        $secret = trim((string) $request->input('razorpay_key_secret', ''));
        if ($secret !== '') {
            if (strlen($secret) < 8) {
                Session::flash('error', 'The Razorpay key secret looks too short.');
                return Response::redirect('/admin/settings');
            }
            Settings::set('razorpay_key_secret', Crypto::encrypt($secret));
        }
        $webhook = trim((string) $request->input('razorpay_webhook_secret', ''));
        if ($webhook !== '') {
            Settings::set('razorpay_webhook_secret', Crypto::encrypt($webhook));
        }
        $cashfreeSecret = trim((string) $request->input('cashfree_secret_key', ''));
        if ($cashfreeSecret !== '') {
            if (strlen($cashfreeSecret) < 8) {
                Session::flash('error', 'The Cashfree secret key looks too short.');
                return Response::redirect('/admin/settings');
            }
            Settings::set('cashfree_secret_key', Crypto::encrypt($cashfreeSecret));
        }
        $paytmKey = trim((string) $request->input('paytm_merchant_key', ''));
        if ($paytmKey !== '') {
            if (strlen($paytmKey) < 8) {
                Session::flash('error', 'The Paytm merchant key looks too short.');
                return Response::redirect('/admin/settings');
            }
            Settings::set('paytm_merchant_key', Crypto::encrypt($paytmKey));
        }
        Logger::activity('settings.payments', 'settings');
        Session::flash('success', 'Payment settings saved.');
        foreach (array_merge(RazorpayService::configProblems(), CashfreeService::configProblems(), PaytmService::configProblems()) as $problem) {
            Session::flash('error', $problem);
        }
        return Response::redirect('/admin/settings');
    }

    /**
     * One-press on/off switch for Cashfree. It changes nothing else, so the
     * hotel can stop taking Cashfree payments without re-entering keys.
     */
    public function toggleCashfree(Request $request): Response
    {
        $enable = (string) $request->input('enable', '0') === '1';
        if ($enable && (CashfreeService::clientId() === '' || !CashfreeService::secretKeyIsStored())) {
            Settings::set('cashfree_enabled', '0');
            Session::flash('error', 'Add the Cashfree Client ID and secret key below first, then switch Cashfree on.');
            return Response::redirect('/admin/settings#payments');
        }
        Settings::set('cashfree_enabled', $enable ? '1' : '0');
        Logger::activity('settings.cashfree_toggle', 'settings', null, ['enabled' => $enable]);
        Session::flash('success', $enable
            ? 'Cashfree is ON — guests can pay online with Cashfree on the payment page.'
            : 'Cashfree is OFF — other enabled gateways and pay at the hotel keep working.');
        return Response::redirect('/admin/settings#payments');
    }

    /**
     * One-press on/off switch for Paytm.
     */
    public function togglePaytm(Request $request): Response
    {
        $enable = (string) $request->input('enable', '0') === '1';
        if ($enable && (PaytmService::merchantId() === '' || !PaytmService::merchantKeyIsStored())) {
            Settings::set('paytm_enabled', '0');
            Session::flash('error', 'Add the Paytm Merchant ID and merchant key below first, then switch Paytm on.');
            return Response::redirect('/admin/settings#payments');
        }
        Settings::set('paytm_enabled', $enable ? '1' : '0');
        Logger::activity('settings.paytm_toggle', 'settings', null, ['enabled' => $enable]);
        Session::flash('success', $enable
            ? 'Paytm is ON — guests can pay online with Paytm on the payment page.'
            : 'Paytm is OFF — other enabled gateways and pay at the hotel keep working.');
        return Response::redirect('/admin/settings#payments');
    }

    public function razorpay(Request $request): Response
    {
        return $this->payments($request);
    }

    /**
     * One-press on/off switch for online payments. It changes nothing else, so
     * the hotel can stop taking money instantly without re-entering keys.
     */
    public function toggleRazorpay(Request $request): Response
    {
        $enable = (string) $request->input('enable', '0') === '1';
        if ($enable && (RazorpayService::keyId() === '' || !RazorpayService::keySecretIsStored())) {
            Settings::set('razorpay_enabled', '0');
            Session::flash('error', 'Add the Razorpay Key ID and Key secret below first, then switch online payments on.');
            return Response::redirect('/admin/settings#payments');
        }
        Settings::set('razorpay_enabled', $enable ? '1' : '0');
        Logger::activity('settings.razorpay_toggle', 'settings', null, ['enabled' => $enable]);
        Session::flash('success', $enable
            ? 'Razorpay is ON — guests can pay in full or pay an advance online.'
            : 'Razorpay is OFF — guests can only reserve and pay at the hotel.');
        return Response::redirect('/admin/settings#payments');
    }

    public function smtp(Request $request): Response
    {
        $secure = (string) $request->input('smtp_secure', 'tls');
        if (!in_array($secure, ['tls', 'ssl', 'none'], true)) {
            $secure = 'tls';
        }
        Settings::setMany([
            'smtp_host' => trim((string) $request->input('smtp_host', '')),
            'smtp_port' => (string) max(1, (int) $request->input('smtp_port', 587)),
            'smtp_secure' => $secure,
            'smtp_username' => trim((string) $request->input('smtp_username', '')),
            'smtp_from_email' => trim((string) $request->input('smtp_from_email', '')),
            'smtp_from_name' => mb_substr(trim((string) $request->input('smtp_from_name', App::hotel()['name'])), 0, 120),
        ]);
        $password = (string) $request->input('smtp_password', '');
        if ($password !== '') {
            Settings::set('smtp_password', Crypto::encrypt($password));
        }
        Logger::activity('settings.smtp', 'settings');
        Session::flash('success', 'Email settings saved.');
        return Response::redirect('/admin/settings');
    }

    public function testEmail(Request $request): Response
    {
        $to = trim((string) $request->input('test_email', Auth::user()['email'] ?? ''));
        if (!filter_var($to, FILTER_VALIDATE_EMAIL)) {
            Session::flash('error', 'Enter a valid email address for the test.');
            return Response::redirect('/admin/settings');
        }
        $result = MailService::sendNow('test_email', $to, [], true);
        $identity = MailService::sendingIdentity();
        if ($result['ok']) {
            $message = 'Test email sent to ' . $to . ' as ' . $identity['from'] . '.';
            if ($identity['switched']) {
                $message .= ' ' . $identity['reason'];
            }
            Session::flash('success', $message);
        } else {
            Session::flash('error', 'Test failed: ' . $result['error']);
        }
        return Response::redirect('/admin/settings');
    }

    /**
     * Verifies the saved SMTP settings without sending a message.
     */
    public function testSmtp(Request $request): Response
    {
        $result = MailService::testSaved();
        Logger::activity('settings.smtp.check', 'settings', null, ['ok' => $result['ok']]);
        if ($result['ok']) {
            $message = 'Mail server reachable — the SMTP settings were accepted. Use “Send test email” to confirm delivery.';
            foreach (($result['warnings'] ?? []) as $warning) {
                $message .= ' ' . $warning;
            }
            Session::flash('success', $message);
        } else {
            $message = 'SMTP check failed: ' . $result['error'];
            if (!empty($result['hint'])) {
                $message .= ' — ' . $result['hint'];
            }
            Session::flash('error', $message);
        }
        return Response::redirect('/admin/settings');
    }

    /**
     * Sends everything waiting in the queue straight away. The cron job normally
     * does this; a hotel whose cron entry is not scheduled yet can flush the
     * queue here and see the SMTP reason instead of waiting for a message that
     * never arrives.
     */
    public function sendQueuedEmails(Request $request): Response
    {
        if (!MailService::isConfigured()) {
            $summary = MailService::deliverySummary();
            Session::flash('error', 'Nothing was sent — email is not set up yet. Fill in the SMTP host and From email below, save, then send the queue again. ' . (int) $summary['queued'] . ' message(s) are still waiting.');
            return Response::redirect('/admin/settings#email');
        }
        $sent = MailService::sendQueued(40);
        $summary = MailService::deliverySummary();
        $failure = MailService::lastFailure();
        if ((int) $summary['queued'] > 0 && $failure) {
            Session::flash('error', $sent . ' email(s) sent. ' . (int) $summary['queued'] . ' still queued — delivery failed: ' . $failure['error']);
        } elseif ($sent > 0) {
            Session::flash('success', $sent . ' email(s) sent.' . ((int) $summary['queued'] > 0 ? ' ' . (int) $summary['queued'] . ' still queued.' : ''));
        } else {
            Session::flash('success', 'Nothing was waiting to be sent.');
        }
        Logger::activity('settings.smtp.send_queue', 'settings', null, ['sent' => $sent]);
        return Response::redirect('/admin/settings#email');
    }

    /**
     * Runs the recurring jobs immediately and reports what each one did, so the
     * automatic scheduler can be checked without waiting for a page view or a
     * cron entry.
     */
    public function runJobs(Request $request): Response
    {
        $results = Scheduler::run();
        $parts = [];
        if (isset($results['emails_sent'])) {
            $parts[] = (int) $results['emails_sent'] . ' email(s) sent';
        }
        if (isset($results['holds_released'])) {
            $parts[] = (int) $results['holds_released'] . ' hold(s) released';
        }
        if (isset($results['bookings_expired'])) {
            $parts[] = (int) $results['bookings_expired'] . ' booking(s) expired';
        }
        if (isset($results['emails_error'])) {
            Session::flash('error', 'Background jobs ran, but email failed: ' . (string) $results['emails_error']);
        } elseif (!MailService::isConfigured()) {
            Session::flash('info', 'Background jobs ran. No email was sent because the SMTP settings are still empty.');
        } else {
            Session::flash('success', 'Background jobs ran — ' . ($parts ? implode(', ', $parts) : 'nothing needed doing') . '.');
        }
        Logger::activity('settings.jobs.run', 'settings', null, $results);
        return Response::redirect('/admin/settings#email');
    }

    public function google(Request $request): Response
    {
        Settings::setMany([
            'google_login_enabled' => $request->boolean('google_login_enabled') ? '1' : '0',
            'google_client_id' => trim((string) $request->input('google_client_id', '')),
            'google_redirect_uri' => trim((string) $request->input('google_redirect_uri', '')),
        ]);
        $secret = trim((string) $request->input('google_client_secret', ''));
        if ($secret !== '') {
            Settings::set('google_client_secret', Crypto::encrypt($secret));
        }
        Logger::activity('settings.google', 'settings');
        Session::flash('success', 'Google sign-in settings saved.');
        return Response::redirect('/admin/settings');
    }

    public function testGoogle(Request $request): Response
    {
        $result = GoogleService::testCredentials();
        Session::flash($result['ok'] ? 'success' : 'error', $result['ok'] ? 'Google credentials are valid. Add this redirect URL: ' . GoogleService::redirectUri() : 'Google test failed: ' . ($result['error'] ?? 'unknown error'));
        return Response::redirect('/admin/settings');
    }

    public function seo(Request $request): Response
    {
        Settings::setMany([
            'seo_title' => mb_substr(trim((string) $request->input('seo_title', '')), 0, 190),
            'seo_description' => mb_substr(trim((string) $request->input('seo_description', '')), 0, 400),
            'seo_keywords' => mb_substr(trim((string) preg_replace('/\s+/', ' ', (string) $request->input('seo_keywords', ''))), 0, 300),
            'google_analytics_id' => mb_substr(trim((string) $request->input('google_analytics_id', '')), 0, 40),
            'search_console_verification' => mb_substr(trim((string) $request->input('search_console_verification', '')), 0, 120),
            'og_image' => trim((string) $request->input('og_image', '')),
        ]);
        Logger::activity('settings.seo', 'settings');
        Session::flash('success', 'SEO settings saved.');
        return Response::redirect('/admin/settings');
    }

    public function appearance(Request $request): Response
    {
        Settings::setMany([
            'theme_default' => in_array($request->input('theme_default'), ['light', 'dark', 'system'], true) ? (string) $request->input('theme_default') : 'light',
            'show_testimonials' => $request->boolean('show_testimonials') ? '1' : '0',
            'show_restaurant' => $request->boolean('show_restaurant') ? '1' : '0',
            'show_gallery' => $request->boolean('show_gallery') ? '1' : '0',
        ]);
        Session::flash('success', 'Appearance saved.');
        return Response::redirect('/admin/settings');
    }

    public function policies(Request $request): Response
    {
        Settings::setMany([
            'cancellation_policy_summary' => (string) $request->input('cancellation_policy_summary', ''),
            'checkin_instructions' => (string) $request->input('checkin_instructions', ''),
            'refund_policy_summary' => (string) $request->input('refund_policy_summary', ''),
        ]);

        // Long-form legal pages are edited here too, so an administrator never
        // has to hunt through the CMS to change the privacy or refund policy.
        $labels = [
            'privacy' => 'Privacy Policy',
            'terms' => 'Terms and Conditions',
            'refund' => 'Refund Policy',
            'cancellation' => 'Cancellation Policy',
            'cookie' => 'Cookie Policy',
            'payment-policy' => 'Payment Policy',
            'booking-policy' => 'Booking Policy',
        ];
        foreach ($labels as $slug => $label) {
            $content = $request->input('policy_' . str_replace('-', '_', $slug));
            if ($content === null) {
                continue;
            }
            $content = trim((string) $content);
            $existing = DB::fetch('SELECT id FROM pages WHERE slug = ?', [$slug]);
            $payload = [
                'title' => $label,
                'content' => HtmlSanitizer::clean($content),
                'is_published' => $content !== '' ? 1 : 0,
                'updated_at' => gmdate('Y-m-d H:i:s'),
            ];
            if ($existing) {
                DB::update('pages', $payload, 'id = ?', [(int) $existing['id']]);
            } else {
                DB::insert('pages', array_merge($payload, [
                    'slug' => $slug,
                    'created_at' => gmdate('Y-m-d H:i:s'),
                ]));
            }
        }

        Settings::setMany(['policy_hotel_name' => trim((string) (App::hotel()['name'] ?? ''))]);
        Logger::activity('settings.policies', 'settings');
        Session::flash('success', 'Policies saved. They appear in the website footer and on booking documents.');
        return Response::redirect('/admin/settings#policies');
    }

    /**
     * Rebuild the Indian-law policy pages with placeholders that always show
     * the current hotel name, address, phone, email and GSTIN.
     */
    public function generatePolicies(Request $request): Response
    {
        $changed = PolicyService::ensureDefaults(true);
        Logger::activity('settings.policies.generated', 'settings', null, ['pages' => $changed]);
        Session::flash('success', 'Legal pages refreshed with the current hotel details (' . $changed . ' page' . ($changed === 1 ? '' : 's') . ').');
        return Response::redirect('/admin/settings#policies');
    }

    public function googleReviews(Request $request): Response
    {
        $existingKey = (string) Settings::get('google_places_api_key', '');
        $keyInput = trim((string) $request->input('google_places_api_key', ''));
        $key = $existingKey;
        if ($request->boolean('clear_google_places_api_key')) {
            $key = '';
        }
        if ($keyInput !== '') {
            $key = Crypto::encrypt($keyInput);
        }
        Settings::setMany([
            'google_reviews_enabled' => $request->boolean('google_reviews_enabled') ? '1' : '0',
            'google_place_id' => mb_substr(trim((string) $request->input('google_place_id', '')), 0, 200),
            'google_places_api_key' => $key,
        ]);
        GoogleReviewsService::clearCache();
        Logger::activity('settings.google_reviews', 'settings');
        Session::flash('success', 'Google reviews settings saved.');
        return Response::redirect('/admin/settings#google-reviews');
    }

    public function testGoogleReviews(Request $request): Response
    {
        $result = GoogleReviewsService::reviews(5, true);
        if ($result['ok']) {
            $count = count($result['reviews']);
            $rating = $result['rating'] !== null ? number_format((float) $result['rating'], 1) . ' / 5' : 'no rating';
            Session::flash('success', 'Google reviews loaded: ' . $count . ' review' . ($count === 1 ? '' : 's') . ' · ' . $rating . ($result['total'] > 0 ? ' from ' . $result['total'] . ' ratings' : '') . '. Google Places API returns up to 5 reviews.');
        } else {
            Session::flash('error', 'Google reviews test failed: ' . ($result['error'] ?? 'unknown error'));
        }
        return Response::redirect('/admin/settings#google-reviews');
    }

    public function pms(Request $request): Response
    {
        $connection = PmsService::connection();
        if (!$connection) {
            Session::flash('error', 'Generate the integration credentials first.');
            return Response::redirect('/admin/settings');
        }
        $interval = max(5, min(60, (int) $request->input('sync_interval', 10)));
        $days = max(14, min(365, (int) $request->input('availability_days', 90)));
        $settings = json_decode((string) $connection['settings'], true) ?: [];
        $settings['sync_interval'] = $interval;
        $settings['availability_days'] = $days;
        $settings['availability_enabled'] = $request->boolean('availability_enabled');
        $settings['reservation_enabled'] = $request->boolean('reservation_enabled');
        $settings['payment_enabled'] = $request->boolean('payment_enabled');

        // pms_connections tracks its own timestamps (created_at, last_sync_at,
        // last_heartbeat_at); it has no updated_at column, so the save must not
        // write one or the request fails with a SQL error.
        DB::run('UPDATE pms_connections SET settings = ? WHERE id = ?', [
            json_encode($settings), (int) $connection['id'],
        ]);
        Settings::setMany([
            'pms_sync_interval' => (string) $interval,
            'pms_availability_days' => (string) $days,
        ]);
        Logger::activity('settings.pms', 'settings', null, $settings);
        Session::flash('success', 'Integration settings saved.');
        return Response::redirect('/admin/settings');
    }

    public function generatePmsCredentials(Request $request): Response
    {
        // Each generated key is its own hotel/PMS connection. A hotel group can
        // add as many as it needs, and every room category is linked to one.
        $credentials = PmsService::createConnection(
            (string) $request->input('label', ''),
            (string) $request->input('hotel_name', ''),
            (string) $request->input('hotel_email', '')
        );
        Session::put('pms_new_secret', $credentials);
        Session::put('pms_secret_shown_at', time());
        Logger::activity('settings.pms.generate', 'pms_connection', (int) $credentials['id'], ['key_id' => $credentials['key_id']]);
        Session::flash('success', 'New API created. Copy the website URL, API key and secret into Nexuzy PMS → Settings → API & Integrations.');
        return Response::redirect('/admin/settings');
    }

    public function revokePms(Request $request): Response
    {
        $id = (int) $request->input('connection_id', 0);
        if ($id > 0) {
            PmsService::revokeConnection($id);
            DB::run("UPDATE sync_events SET status = 'cancelled' WHERE status = 'pending' AND connection_id = ?", [$id]);
        } else {
            PmsService::revokeConnection();
            DB::run("UPDATE sync_events SET status = 'cancelled' WHERE status = 'pending'");
        }
        Logger::activity('settings.pms.revoke', 'pms_connection', $id > 0 ? $id : null);
        Session::flash('success', 'The API connection has been revoked. The website keeps its bookings and stops syncing with that hotel.');
        return Response::redirect('/admin/settings');
    }

    public function website(Request $request): Response
    {
        $homePriceMode = (string) $request->input('home_price_mode', 'both');
        if (!in_array($homePriceMode, ['both', 'ac', 'non_ac'], true)) {
            $homePriceMode = 'both';
        }
        Settings::setMany([
            'show_room_numbers' => $request->boolean('show_room_numbers') ? '1' : '0',
            'show_reviews_home' => $request->boolean('show_reviews_home') ? '1' : '0',
            'home_price_mode' => $homePriceMode,
        ]);
        Logger::activity('settings.website', 'settings', null, ['show_room_numbers' => $request->boolean('show_room_numbers'), 'home_price_mode' => $homePriceMode]);
        Session::flash('success', 'Website display settings saved.');
        return Response::redirect('/admin/settings#website');
    }

    /**
     * Custom CSS the hotel adds to its public website. The value is cleaned
     * so it cannot close the style tag or inject script, and it is printed
     * only inside a <style> element in the public layout.
     */
    public static function cleanCustomCss(string $css): string
    {
        $css = str_replace(["\r\n", "\r"], "\n", $css);
        // A closing style tag, PHP tags and script URLs are never valid CSS
        // for this field and could break out of the style element.
        $css = preg_replace('#</?\s*(style|script)#i', '', $css) ?? '';
        $css = str_replace('<!--', '', $css);
        $css = preg_replace('/<\?.*?(\?>|$)/s', '', $css) ?? '';
        $css = str_replace(['<?', '?>'], '', $css);
        $css = preg_replace('/expression\s*\(/i', '', $css) ?? '';
        $css = preg_replace('/javascript\s*:/i', '', $css) ?? '';
        $css = preg_replace('/@import[^;]+;/i', '', $css) ?? '';
        // Drop control characters except tab and newline.
        $css = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/', '', $css) ?? '';
        if (mb_strlen($css) > 30000) {
            $css = mb_substr($css, 0, 30000);
        }
        return trim($css);
    }

    public function customCss(Request $request): Response
    {
        if (!Auth::isAdmin()) {
            Session::flash('error', 'Only an administrator can change the website design.');
            return Response::redirect('/admin/settings');
        }
        $css = self::cleanCustomCss((string) $request->input('custom_css', ''));
        Settings::set('custom_css', $css);
        Logger::activity('settings.custom_css', 'settings', null, ['bytes' => strlen($css)]);
        Session::flash('success', $css === '' ? 'Custom CSS removed. The website uses its normal theme again.' : 'Custom CSS saved. Open the website to see the new design.');
        return Response::redirect('/admin/settings#custom-css');
    }

    public function documents(Request $request): Response
    {
        $current = (string) Settings::get('signature_image', '');
        $file = $request->file('signature_image');
        if ($file) {
            $upload = UploadService::image($file, 'branding', 2097152);
            if (!$upload['ok']) {
                Session::flash('error', 'Signature: ' . (string) ($upload['error'] ?? 'Upload failed.'));
                return Response::redirect('/admin/settings#documents');
            }
            if ($current !== '') {
                UploadService::delete($current);
            }
            Settings::set('signature_image', (string) $upload['path']);
        } elseif ($request->boolean('remove_signature')) {
            if ($current !== '') {
                UploadService::delete($current);
            }
            Settings::set('signature_image', '');
        }

        Settings::setMany([
            'signature_name' => mb_substr(trim((string) $request->input('signature_name', '')), 0, 160),
            'signature_title' => mb_substr(trim((string) $request->input('signature_title', '')), 0, 160),
        ]);
        Logger::activity('settings.documents', 'settings');
        Session::flash('success', 'Document signature settings saved.');
        return Response::redirect('/admin/settings#documents');
    }

    public function ai(Request $request): Response
    {
        $key = trim((string) $request->input('gemini_api_key', ''));
        if ($key !== '' && strlen($key) < 12) {
            Session::flash('error', 'The AI API key looks too short.');
            return Response::redirect('/admin/settings#ai');
        }
        if ($key !== '') {
            Settings::set('gemini_api_key', Crypto::encrypt($key));
        } elseif ($request->boolean('clear_gemini_key')) {
            Settings::set('gemini_api_key', '');
        }

        $provider = trim((string) $request->input('ai_provider', AiService::DEFAULT_PROVIDER));
        if (!array_key_exists($provider, AiService::PROVIDERS)) {
            $provider = AiService::DEFAULT_PROVIDER;
        }
        $baseUrl = trim((string) $request->input('ai_base_url', ''));
        if ($provider === 'custom') {
            $cleanBase = AiService::sanitizeBaseUrl($baseUrl);
            if ($cleanBase === '') {
                Session::flash('error', 'Enter a valid Custom base URL. Use https://… or a localhost URL such as http://localhost:11434/v1.');
                return Response::redirect('/admin/settings#ai');
            }
            $baseUrl = $cleanBase;
        } else {
            $baseUrl = '';
        }

        $model = trim((string) $request->input('gemini_model', ''));
        if ($model === '' || preg_match('/^[A-Za-z0-9._:\/-]{2,120}$/', $model) !== 1) {
            $model = AiService::defaultModelFor($provider);
        }
        $limit = max(1, min(200, (int) $request->input('gemini_rate_limit', 20)));
        $enabled = $request->boolean('gemini_enabled');
        $chatEnabled = $request->boolean('support_chat_enabled');
        Settings::setMany([
            'ai_provider' => $provider,
            'ai_base_url' => $baseUrl,
            'gemini_enabled' => $enabled ? '1' : '0',
            'support_chat_enabled' => $chatEnabled ? '1' : '0',
            'gemini_model' => $model,
            'gemini_rate_limit' => (string) $limit,
        ]);
        if ($enabled && !AiService::apiKeyIsStored()) {
            Session::flash('error', 'AI assistant is switched on, but no API key is saved yet. Paste the key and save again.');
        } else {
            Session::flash('success', 'AI support settings saved.');
        }
        Logger::activity('settings.ai', 'settings', null, ['enabled' => $enabled, 'chat_enabled' => $chatEnabled, 'provider' => $provider, 'model' => $model, 'limit' => $limit]);
        return Response::redirect('/admin/settings#ai');
    }

    public function testAi(Request $request): Response
    {
        if (!AiService::enabled()) {
            Session::flash('error', 'Save an AI API key and switch AI assistant on before testing.');
            return Response::redirect('/admin/settings#ai');
        }
        $result = AiService::ask('Reply with the single word OK.');
        if ($result['ok']) {
            Session::flash('success', 'AI replied: ' . mb_substr(trim((string) $result['text']), 0, 160));
        } else {
            Session::flash('error', 'AI test failed: ' . (string) ($result['error'] ?? 'Unknown error') . ' The local support bot still works for guests.');
        }
        return Response::redirect('/admin/settings#ai');
    }

    public function generateAi(Request $request): Response
    {
        if (!AiService::enabled()) {
            return $this->json(['success' => false, 'error' => 'Enable AI and save the API key first.'], 400);
        }
        $prompt = trim((string) $request->input('prompt', ''));
        if ($prompt === '' || mb_strlen($prompt) > 1200) {
            return $this->json(['success' => false, 'error' => 'Write a short topic first.'], 422);
        }
        $hotelName = (string) (App::hotel()['name'] ?? 'the hotel');
        $instruction = 'Write short, clear promotional copy for a hotel offer at ' . $hotelName . '. '
            . 'Return plain text only, 2 to 4 sentences, no markdown and no emoji. Topic: ' . $prompt;
        $result = AiService::ask($instruction);
        if (!$result['ok']) {
            return $this->json(['success' => false, 'error' => (string) ($result['error'] ?? 'AI could not write this right now.')], 502);
        }
        return $this->json(['success' => true, 'text' => mb_substr(trim((string) $result['text']), 0, 1500)]);
    }
}
