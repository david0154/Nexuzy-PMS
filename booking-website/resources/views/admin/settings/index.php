<?php
/**
 * Hotel settings. Each module posts to its own controller action so a mistake in
 * one section never discards unsaved work in another.
 *
 * @var array<string, mixed> $hotel
 * @var array<string, mixed> $settings
 * @var array<string, mixed> $pms
 * @var array<string, mixed>|null $connection
 * @var string $csrf
 * @var bool $isAdmin
 */
$newSecret = \App\Core\Session::get('pms_new_secret');
$shownAt = (int) \App\Core\Session::get('pms_secret_shown_at', 0);
if ($newSecret && (time() - $shownAt) > 900) {
    $newSecret = null;
}
$val = static fn (string $key, $default = '') => $settings[$key] ?? $default;
$pmsSettings = $connection ? (json_decode((string) $connection['settings'], true) ?: []) : [];
$cronToken = (string) ($settings['cron_token'] ?? '');
?>
<nav class="tabs settings-tabs" data-settings-tabs role="tablist" aria-label="Settings sections">
    <a href="#hotel" role="tab">Hotel</a>
    <a href="#branding" role="tab">Branding</a>
    <a href="#custom-css" role="tab">Custom CSS</a>
    <a href="#booking" role="tab">Booking rules</a>
    <a href="#payments" role="tab">Payments</a>
    <a href="#email" role="tab">Email</a>
    <a href="#google" role="tab">Google login</a>
    <a href="#api" role="tab">API &amp; integrations</a>
    <a href="#pms" role="tab">Nexuzy PMS</a>
    <a href="#seo" role="tab">SEO</a>
    <a href="#google-reviews" role="tab">Google reviews</a>
    <a href="#website" role="tab">Website display</a>
    <a href="#documents" role="tab">Documents &amp; signature</a>
    <a href="#ai" role="tab">AI support</a>
    <a href="#policies" role="tab">Policies</a>
</nav>
<noscript><p class="hint" style="margin-bottom:1rem">All settings sections are shown below because JavaScript is off.</p></noscript>

<!-- ------------------------------------------------------------- hotel -->
<div class="a-card" id="hotel">
    <div class="a-card__head"><h2>Hotel information</h2><span class="badge badge--outline">Shown across the website and on every PDF</span></div>
    <form method="post" action="<?= e(url('admin/settings/hotel')) ?>">
        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
        <div class="a-card__body">
            <div class="form-grid">
                <div class="field">
                    <label for="name">Hotel name</label>
                    <input type="text" id="name" name="name" value="<?= e($hotel['name']) ?>" required maxlength="160">
                </div>
                <div class="field">
                    <label for="legal_name">Legal entity name</label>
                    <input type="text" id="legal_name" name="legal_name" value="<?= e((string) $hotel['legal_name']) ?>" maxlength="200">
                </div>
                <div class="field field--full">
                    <label for="tagline">Tagline</label>
                    <input type="text" id="tagline" name="tagline" value="<?= e((string) $hotel['tagline']) ?>" maxlength="240" placeholder="A calm, comfortable stay in the heart of the city">
                </div>
                <div class="field field--full">
                    <label for="description">Description</label>
                    <textarea id="description" name="description" rows="5"><?= e((string) $hotel['description']) ?></textarea>
                </div>
                <div class="field">
                    <label for="address_line1">Address line 1</label>
                    <input type="text" id="address_line1" name="address_line1" value="<?= e((string) $hotel['address_line1']) ?>" maxlength="200">
                </div>
                <div class="field">
                    <label for="address_line2">Address line 2</label>
                    <input type="text" id="address_line2" name="address_line2" value="<?= e((string) $hotel['address_line2']) ?>" maxlength="200">
                </div>
                <div class="field">
                    <label for="city">City</label>
                    <input type="text" id="city" name="city" value="<?= e((string) $hotel['city']) ?>" maxlength="120">
                </div>
                <div class="field">
                    <label for="state">State</label>
                    <input type="text" id="state" name="state" value="<?= e((string) $hotel['state']) ?>" maxlength="120">
                </div>
                <div class="field">
                    <label for="pincode">PIN code</label>
                    <input type="text" id="pincode" name="pincode" value="<?= e((string) $hotel['pincode']) ?>" maxlength="20">
                </div>
                <div class="field">
                    <label for="country">Country</label>
                    <input type="text" id="country" name="country" value="<?= e((string) $hotel['country']) ?>" maxlength="80">
                </div>
                <div class="field">
                    <label for="phone">Phone</label>
                    <input type="tel" id="phone" name="phone" value="<?= e((string) $hotel['phone']) ?>" maxlength="40">
                </div>
                <div class="field">
                    <label for="alternate_phone">Alternate phone</label>
                    <input type="tel" id="alternate_phone" name="alternate_phone" value="<?= e((string) $hotel['alternate_phone']) ?>" maxlength="40">
                </div>
                <div class="field">
                    <label for="email">Reservations email</label>
                    <input type="email" id="email" name="email" value="<?= e((string) $hotel['email']) ?>" maxlength="160">
                </div>
                <div class="field">
                    <label for="admin_notification_email">Staff notification email</label>
                    <input type="email" id="admin_notification_email" name="admin_notification_email" value="<?= e((string) $val('admin_notification_email', $hotel['email'])) ?>" maxlength="160">
                    <span class="hint">New requests, cancellations and reconciliation alerts are sent here.</span>
                </div>
                <div class="field">
                    <label for="website">Website</label>
                    <input type="url" id="website" name="website" value="<?= e((string) $hotel['website']) ?>" maxlength="255">
                </div>
                <div class="field">
                    <label for="gstin">GSTIN</label>
                    <input type="text" id="gstin" name="gstin" value="<?= e((string) $hotel['gstin']) ?>" maxlength="20">
                </div>
                <div class="field">
                    <label for="checkin_time">Check-in time</label>
                    <input type="time" id="checkin_time" name="checkin_time" value="<?= e((string) $hotel['checkin_time']) ?>">
                </div>
                <div class="field">
                    <label for="checkout_time">Check-out time</label>
                    <input type="time" id="checkout_time" name="checkout_time" value="<?= e((string) $hotel['checkout_time']) ?>">
                </div>
                <div class="field">
                    <label for="whatsapp_number">WhatsApp number</label>
                    <input type="tel" id="whatsapp_number" name="whatsapp_number" value="<?= e((string) $hotel['whatsapp_number']) ?>" maxlength="40">
                </div>
                <div class="field">
                    <label for="facebook_url">Facebook URL</label>
                    <input type="url" id="facebook_url" name="facebook_url" value="<?= e((string) $hotel['facebook_url']) ?>">
                </div>
                <div class="field">
                    <label for="instagram_url">Instagram URL</label>
                    <input type="url" id="instagram_url" name="instagram_url" value="<?= e((string) $hotel['instagram_url']) ?>">
                </div>
                <div class="field">
                    <label for="twitter_url">X / Twitter URL</label>
                    <input type="url" id="twitter_url" name="twitter_url" value="<?= e((string) $hotel['twitter_url']) ?>">
                </div>
                <div class="field field--full">
                    <label for="map_embed">Google Maps embed code</label>
                    <textarea id="map_embed" name="map_embed" rows="3" placeholder="Paste the iframe embed from Google Maps"><?= e((string) $hotel['map_embed']) ?></textarea>
                </div>
                <div class="field">
                    <label for="latitude">Latitude</label>
                    <input type="text" id="latitude" name="latitude" value="<?= e((string) $hotel['latitude']) ?>">
                </div>
                <div class="field">
                    <label for="longitude">Longitude</label>
                    <input type="text" id="longitude" name="longitude" value="<?= e((string) $hotel['longitude']) ?>">
                </div>
            </div>
            <label class="checkbox" style="margin-top:1rem">
                <input type="checkbox" name="maintenance_mode" value="1" <?= \App\Core\Settings::bool('maintenance_mode') ? 'checked' : '' ?>>
                <span>Maintenance mode — hide the public website from guests (staff can still sign in)</span>
            </label>
        </div>
        <div class="a-card__foot"><button class="btn btn--primary" type="submit">Save hotel information</button></div>
    </form>
</div>

<!-- ---------------------------------------------------------- branding -->
<div class="a-card" id="branding">
    <div class="a-card__head"><h2>Branding</h2><span class="badge badge--outline">Logo, favicon, hero and section images</span></div>
    <form method="post" action="<?= e(url('admin/settings/branding')) ?>" enctype="multipart/form-data">
        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
        <div class="a-card__body">
            <div class="form-grid form-grid--3">
                <div class="field">
                    <label for="logo">Hotel logo</label>
                    <input type="file" id="logo" name="logo" accept="image/png,image/jpeg,image/webp,image/svg+xml">
                    <?php if (!empty($hotel['logo_path'])): ?><img src="<?= e(media_url($hotel['logo_path'])) ?>" alt="" style="max-height:60px;margin-top:.4rem"><?php endif; ?>
                </div>
                <div class="field">
                    <label for="favicon">Favicon</label>
                    <input type="file" id="favicon" name="favicon" accept="image/png,image/x-icon,image/svg+xml">
                    <?php if (!empty($hotel['favicon_path'])): ?><img src="<?= e(media_url($hotel['favicon_path'])) ?>" alt="" style="max-height:32px;margin-top:.4rem"><?php endif; ?>
                </div>
                <div class="field">
                    <label for="hero_image">Homepage hero</label>
                    <input type="file" id="hero_image" name="hero_image" accept="image/png,image/jpeg,image/webp">
                    <?php if (!empty($hotel['hero_image'])): ?><img src="<?= e(media_url($hotel['hero_image'])) ?>" alt="" style="max-height:60px;margin-top:.4rem"><?php endif; ?>
                </div>
                <div class="field">
                    <label for="lobby_image">Lobby / About image</label>
                    <input type="file" id="lobby_image" name="lobby_image" accept="image/png,image/jpeg,image/webp">
                    <img src="<?= e(media_url((string) $val('lobby_image', ''), 'img/lobby.jpg')) ?>" alt="Current lobby image" style="max-height:70px;margin-top:.4rem;border-radius:6px">
                    <span class="hint">Shown on the homepage welcome section and the About page. Default file: img/lobby.jpg.</span>
                    <label class="checkbox" style="margin-top:.35rem"><input type="checkbox" name="remove_lobby_image" value="1"> <span>Use the default lobby image</span></label>
                </div>
                <div class="field">
                    <label for="restaurant_image">Restaurant image</label>
                    <input type="file" id="restaurant_image" name="restaurant_image" accept="image/png,image/jpeg,image/webp">
                    <img src="<?= e(media_url((string) $val('restaurant_image', ''), 'img/restaurant.jpg')) ?>" alt="Current restaurant image" style="max-height:70px;margin-top:.4rem;border-radius:6px">
                    <span class="hint">Shown on the homepage dining section and the Restaurant page. Default file: img/restaurant.jpg.</span>
                    <label class="checkbox" style="margin-top:.35rem"><input type="checkbox" name="remove_restaurant_image" value="1"> <span>Use the default restaurant image</span></label>
                </div>
                <div class="field">
                    <label for="theme_style">Website theme</label>
                    <select id="theme_style" name="theme_style">
                        <?php foreach (['house' => 'House style (default)', 'classic' => 'Classic', 'flat' => '2D Flat', 'professional' => 'Professional', '3d' => '3D', 'glass' => 'Glass', 'v2' => 'Nexuzy v2.0', 'luxe' => 'Nexuzy Sea'] as $value => $label): ?>
                            <option value="<?= e($value) ?>" <?= (string) $val('theme_style', 'luxe') === $value ? 'selected' : '' ?>><?= e($label) ?></option>
                        <?php endforeach; ?>
                    </select>
                    <small class="hint">One theme for the whole hotel. Every visitor and staff member sees it, and only an administrator can change it here.</small>
                </div>
            </div>
        </div>
        <div class="a-card__foot"><button class="btn btn--primary" type="submit">Save branding</button></div>
    </form>
</div>

<!-- ---------------------------------------------------------- custom css -->
<div class="a-card" id="custom-css">
    <div class="a-card__head"><h2>Custom CSS design</h2><span class="badge badge--outline">Extra styles for the public website</span></div>
    <form method="post" action="<?= e(url('admin/settings/css')) ?>">
        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
        <div class="a-card__body">
            <div class="field">
                <label for="custom_css">Your CSS</label>
                <textarea id="custom_css" name="custom_css" rows="12" maxlength="30000" spellcheck="false" style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.86rem" placeholder="/* Example */\n:root { --teal: #8a1c1c; --gold: #c9a227; }\n.btn--primary { border-radius: 6px; }"><?= e((string) $val('custom_css', '')) ?></textarea>
                <span class="hint">This CSS is added to every public website page after the theme, so it can change colours, fonts, spacing and layout. Use the theme variables such as <span class="inline-code">--teal</span>, <span class="inline-code">--gold</span>, <span class="inline-code">--bg</span> and <span class="inline-code">--radius</span>, or target classes such as <span class="inline-code">.btn--primary</span>, <span class="inline-code">.room-card</span>, <span class="inline-code">.search-form</span> and <span class="inline-code">.site-footer</span>. Closing style tags, PHP tags, <span class="inline-code">@import</span> and script links are removed for safety. Maximum 30,000 characters.</span>
            </div>
            <div class="alert alert--info" style="margin-top:1rem">
                Leave this box empty to remove the custom design. The normal hotel theme still works underneath.
            </div>
        </div>
        <div class="a-card__foot">
            <button class="btn btn--primary" type="submit">Save custom CSS</button>
            <a class="btn btn--outline" href="<?= e(url('/')) ?>" target="_blank" rel="noopener">Open website</a>
        </div>
    </form>
</div>

<!-- ------------------------------------------------------------ booking -->
<div class="a-card" id="booking">
    <div class="a-card__head">
        <h2>Booking rules</h2>
        <span class="badge badge--outline">Advance amount, expiry and holds</span>
    </div>
    <form method="post" action="<?= e(url('admin/settings/booking')) ?>">
        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
        <div class="a-card__body">
            <div class="form-section">
                <h3>Advance payment</h3>
                <div class="form-grid form-grid--3">
                    <div class="field">
                        <label for="advance_type">Advance type</label>
                        <select id="advance_type" name="advance_type">
                            <option value="percent" <?= (string) $val('advance_type', 'percent') === 'percent' ? 'selected' : '' ?>>Percentage of total</option>
                            <option value="fixed" <?= (string) $val('advance_type') === 'fixed' ? 'selected' : '' ?>>Fixed amount</option>
                        </select>
                    </div>
                    <div class="field">
                        <label for="advance_value">Advance value</label>
                        <input type="number" id="advance_value" name="advance_value" step="0.01" min="0" value="<?= e((string) $val('advance_value', '30')) ?>">
                        <span class="hint">Percent (10–50 typical) or a fixed amount in <?= e((string) $val('currency_code', 'INR')) ?>.</span>
                    </div>
                    <div class="field">
                        <label for="balance_payment_mode">Balance collection</label>
                        <select id="balance_payment_mode" name="balance_payment_mode">
                            <?php foreach (['at_hotel' => 'At the hotel', 'online' => 'Online, later', 'both' => 'Either online or at the hotel'] as $value => $label): ?>
                                <option value="<?= e($value) ?>" <?= (string) $val('balance_payment_mode', 'at_hotel') === $value ? 'selected' : '' ?>><?= e($label) ?></option>
                            <?php endforeach; ?>
                        </select>
                    </div>
                </div>
            </div>

            <div class="form-section">
                <h3>Unpaid request expiry</h3>
                <div class="form-grid form-grid--3">
                    <div class="field">
                        <label for="pending_expiry_hours">Expire unconfirmed requests after</label>
                        <select id="pending_expiry_hours" name="pending_expiry_hours">
                            <?php foreach ([24, 48, 72, 96] as $hours): ?>
                                <option value="<?= e((string) $hours) ?>" <?= (int) $val('pending_expiry_hours', 72) === $hours ? 'selected' : '' ?>><?= e((string) $hours) ?> hours</option>
                            <?php endforeach; ?>
                            <?php if (!in_array((int) $val('pending_expiry_hours', 72), [24, 48, 72, 96], true)): ?>
                                <option value="<?= e((string) (int) $val('pending_expiry_hours')) ?>" selected><?= e((string) (int) $val('pending_expiry_hours')) ?> hours (custom)</option>
                            <?php endif; ?>
                        </select>
                    </div>
                    <div class="field">
                        <label for="pending_expiry_custom">Custom duration (hours)</label>
                        <input type="number" id="pending_expiry_custom" name="pending_expiry_custom" min="1" max="720" placeholder="Leave blank to use the option above">
                    </div>
                    <div class="field">
                        <label for="hold_minutes">Temporary hold length (minutes)</label>
                        <input type="number" id="hold_minutes" name="hold_minutes" min="15" max="1440" value="<?= e((string) $val('hold_minutes', 240)) ?>">
                    </div>
                </div>
                <div class="field-row" style="margin-top:.8rem;gap:1.4rem">
                    <label class="checkbox"><input type="checkbox" name="hold_enabled" value="1" <?= (string) $val('hold_enabled', '1') === '1' ? 'checked' : '' ?>> <span>Hold inventory while a request waits for confirmation</span></label>
                    <label class="checkbox"><input type="checkbox" name="guest_cancel_enabled" value="1" <?= (string) $val('guest_cancel_enabled', '1') === '1' ? 'checked' : '' ?>> <span>Let guests request cancellation online</span></label>
                    <label class="checkbox"><input type="checkbox" name="round_total" value="1" <?= (string) $val('round_total', '0') === '1' ? 'checked' : '' ?>> <span>Round the total to the nearest rupee</span></label>
                </div>
                <p class="hint" style="margin-top:.5rem">
                    Confirmed full-payment and advance-paid bookings are <strong>never</strong> expired by this worker.
                    Paid but unconfirmed bookings move to reconciliation instead of expiring silently.
                </p>
            </div>

            <div class="form-section">
                <h3>Guest instructions</h3>
                <div class="form-grid form-grid--full">
                    <div class="field">
                        <label for="checkin_instructions">Check-in instructions (shown on vouchers)</label>
                        <textarea id="checkin_instructions" name="checkin_instructions" rows="3"><?= e((string) $val('checkin_instructions')) ?></textarea>
                    </div>
                    <div class="field">
                        <label for="cancellation_policy_summary">Cancellation policy summary</label>
                        <textarea id="cancellation_policy_summary" name="cancellation_policy_summary" rows="3"><?= e((string) $val('cancellation_policy_summary')) ?></textarea>
                    </div>
                </div>
            </div>
        </div>
        <div class="a-card__foot"><button class="btn btn--primary" type="submit">Save booking rules</button></div>
    </form>
</div>

<!-- ----------------------------------------------------------- payments -->
<div class="a-card" id="payments">
    <?php
    $rzpOn = \App\Core\Settings::bool('razorpay_enabled');
    $cfOn = \App\Core\Settings::bool('cashfree_enabled');
    $paytmOn = \App\Core\Settings::bool('paytm_enabled');
    ?>
    <div class="a-card__head">
        <h2>Payments &amp; gateways</h2>
        <span class="badge badge--outline">Razorpay · Cashfree · Paytm</span>
    </div>
    <div class="a-card__body">
        <div class="alert alert--info">
            <p>Use the hotel's own gateway accounts. Keys and secrets are stored encrypted; a secret is never shown again or sent to the browser. Guest can choose any gateway that is switched ON. A booking is confirmed only after the server verifies the payment with the gateway <em>and</em> Nexuzy PMS confirms availability.</p>
        </div>
        <div class="gateway-switches">
            <form method="post" action="<?= e(url('admin/settings/razorpay/toggle')) ?>" class="gateway-switch">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <input type="hidden" name="enable" value="<?= $rzpOn ? '0' : '1' ?>">
                <span class="badge badge--<?= $rzpOn ? 'success' : 'muted' ?>">Razorpay <?= $rzpOn ? 'ON' : 'OFF' ?></span>
                <button class="btn btn--<?= $rzpOn ? 'ghost' : 'primary' ?> btn--sm" type="submit"><?= $rzpOn ? 'Turn off Razorpay' : 'Turn on Razorpay' ?></button>
            </form>
            <form method="post" action="<?= e(url('admin/settings/cashfree/toggle')) ?>" class="gateway-switch">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <input type="hidden" name="enable" value="<?= $cfOn ? '0' : '1' ?>">
                <span class="badge badge--<?= $cfOn ? 'success' : 'muted' ?>">Cashfree <?= $cfOn ? 'ON' : 'OFF' ?></span>
                <button class="btn btn--<?= $cfOn ? 'ghost' : 'primary' ?> btn--sm" type="submit"><?= $cfOn ? 'Turn off Cashfree' : 'Turn on Cashfree' ?></button>
            </form>
            <form method="post" action="<?= e(url('admin/settings/paytm/toggle')) ?>" class="gateway-switch">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <input type="hidden" name="enable" value="<?= $paytmOn ? '0' : '1' ?>">
                <span class="badge badge--<?= $paytmOn ? 'success' : 'muted' ?>">Paytm <?= $paytmOn ? 'ON' : 'OFF' ?></span>
                <button class="btn btn--<?= $paytmOn ? 'ghost' : 'primary' ?> btn--sm" type="submit"><?= $paytmOn ? 'Turn off Paytm' : 'Turn on Paytm' ?></button>
            </form>
        </div>
    </div>
    <form method="post" action="<?= e(url('admin/settings/payments')) ?>">
        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
        <input type="hidden" name="razorpay_enabled" value="<?= $rzpOn ? '1' : '0' ?>">
        <input type="hidden" name="cashfree_enabled" value="<?= $cfOn ? '1' : '0' ?>">
        <input type="hidden" name="paytm_enabled" value="<?= $paytmOn ? '1' : '0' ?>">
        <div class="a-card__body">
            <?php foreach (array_merge(\App\Services\RazorpayService::configProblems(), \App\Services\CashfreeService::configProblems(), \App\Services\PaytmService::configProblems()) as $problem): ?>
                <div class="alert alert--warning" style="margin-top:.8rem">
                    <strong>Gateway keys and mode do not match.</strong>
                    <p><?= e($problem) ?></p>
                </div>
            <?php endforeach; ?>
            <div class="form-grid">
                <div class="field">
                    <label for="currency_code">Currency code</label>
                    <input type="text" id="currency_code" name="currency_code" value="<?= e((string) $val('currency_code', 'INR')) ?>" maxlength="3" style="text-transform:uppercase">
                </div>
                <div class="field">
                    <label for="currency_symbol">Currency symbol</label>
                    <input type="text" id="currency_symbol" name="currency_symbol" value="<?= e((string) $val('currency_symbol', '₹')) ?>" maxlength="6">
                </div>
            </div>

            <div class="form-section">
                <h3>Razorpay</h3>
                <div class="form-grid">
                    <div class="field">
                        <label for="razorpay_mode">Mode</label>
                        <select id="razorpay_mode" name="razorpay_mode">
                            <option value="test" <?= (string) $val('razorpay_mode', 'test') === 'test' ? 'selected' : '' ?>>Test</option>
                            <option value="live" <?= (string) $val('razorpay_mode') === 'live' ? 'selected' : '' ?>>Live</option>
                        </select>
                    </div>
                    <div class="field">
                        <label for="razorpay_key_id">Key ID</label>
                        <input type="text" id="razorpay_key_id" name="razorpay_key_id" value="<?= e((string) $val('razorpay_key_id')) ?>" maxlength="80" autocomplete="off">
                    </div>
                    <div class="field">
                        <label for="razorpay_key_secret">Key secret</label>
                        <input type="password" id="razorpay_key_secret" name="razorpay_key_secret" autocomplete="new-password" placeholder="<?= $val('razorpay_key_secret') ? 'Saved — leave blank to keep' : 'Enter key secret' ?>">
                    </div>
                    <div class="field">
                        <label for="razorpay_webhook_secret">Webhook secret</label>
                        <input type="password" id="razorpay_webhook_secret" name="razorpay_webhook_secret" autocomplete="new-password" placeholder="<?= $val('razorpay_webhook_secret') ? 'Saved — leave blank to keep' : 'Enter webhook secret' ?>">
                        <span class="hint">Webhook URL: <?= e(url('webhooks/razorpay')) ?></span>
                    </div>
                </div>
            </div>

            <div class="form-section">
                <h3>Cashfree</h3>
                <p class="hint">Cashfree sandbox client IDs start with TEST. Webhook URL: <span class="inline-code"><?= e(url('webhooks/cashfree')) ?></span></p>
                <div class="form-grid">
                    <div class="field">
                        <label for="cashfree_mode">Mode</label>
                        <select id="cashfree_mode" name="cashfree_mode">
                            <option value="test" <?= (string) $val('cashfree_mode', 'test') === 'test' ? 'selected' : '' ?>>Test (sandbox)</option>
                            <option value="live" <?= (string) $val('cashfree_mode') === 'live' ? 'selected' : '' ?>>Live</option>
                        </select>
                    </div>
                    <div class="field">
                        <label for="cashfree_client_id">Client ID (App ID)</label>
                        <input type="text" id="cashfree_client_id" name="cashfree_client_id" value="<?= e((string) $val('cashfree_client_id')) ?>" maxlength="120" autocomplete="off">
                    </div>
                    <div class="field">
                        <label for="cashfree_secret_key">Secret key</label>
                        <input type="password" id="cashfree_secret_key" name="cashfree_secret_key" autocomplete="new-password" placeholder="<?= $val('cashfree_secret_key') ? 'Saved — leave blank to keep' : 'Enter secret key' ?>">
                    </div>
                </div>
            </div>

            <div class="form-section">
                <h3>Paytm</h3>
                <p class="hint">Use the Merchant ID and Merchant Key from the Paytm dashboard. For test mode website name is usually WEBSTAGING.</p>
                <div class="form-grid">
                    <div class="field">
                        <label for="paytm_mode">Mode</label>
                        <select id="paytm_mode" name="paytm_mode">
                            <option value="test" <?= (string) $val('paytm_mode', 'test') === 'test' ? 'selected' : '' ?>>Test (staging)</option>
                            <option value="live" <?= (string) $val('paytm_mode') === 'live' ? 'selected' : '' ?>>Live</option>
                        </select>
                    </div>
                    <div class="field">
                        <label for="paytm_merchant_id">Merchant ID (MID)</label>
                        <input type="text" id="paytm_merchant_id" name="paytm_merchant_id" value="<?= e((string) $val('paytm_merchant_id')) ?>" maxlength="60" autocomplete="off">
                    </div>
                    <div class="field">
                        <label for="paytm_merchant_key">Merchant key</label>
                        <input type="password" id="paytm_merchant_key" name="paytm_merchant_key" autocomplete="new-password" placeholder="<?= $val('paytm_merchant_key') ? 'Saved — leave blank to keep' : 'Enter merchant key' ?>">
                    </div>
                    <div class="field">
                        <label for="paytm_website">Website name <span class="muted">(optional)</span></label>
                        <input type="text" id="paytm_website" name="paytm_website" value="<?= e((string) $val('paytm_website')) ?>" maxlength="60" placeholder="WEBSTAGING (test) / DEFAULT (live)">
                    </div>
                </div>
            </div>

            <p class="hint" style="margin-top:.9rem">
                Online payments are currently
                <strong>Razorpay <?= $rzpOn ? 'ON' : 'OFF' ?></strong>,
                <strong>Cashfree <?= $cfOn ? 'ON' : 'OFF' ?></strong>,
                <strong>Paytm <?= $paytmOn ? 'ON' : 'OFF' ?></strong>.
                Use the switches above to turn a gateway on or off at any time — the keys are kept, and the website keeps taking reservations either way.
            </p>
        </div>
        <div class="a-card__foot"><button class="btn btn--primary" type="submit">Save payment settings</button></div>
    </form>
</div>

<!-- -------------------------------------------------------------- email -->
<div class="a-card" id="email">
    <?php
    $smtpHost = trim((string) $val('smtp_host'));
    $mailSummary = $mailSummary ?? [];
    $mailFailure = $mailFailure ?? null;
    $smtpStatus = $smtpStatus ?? ['configured' => $smtpHost !== '', 'missing' => [], 'host' => $smtpHost, 'from' => ''];
    $scheduler = $scheduler ?? ['last_run' => null, 'last_attempt' => null, 'last_result' => [], 'last_error' => null, 'enabled' => true];
    ?>
    <div class="a-card__head">
        <h2>Email (SMTP)</h2>
        <span class="badge badge--<?= $smtpHost !== '' ? 'success' : 'muted' ?>"><?= $smtpHost !== '' ? 'Configured' : 'Not configured' ?></span>
    </div>
    <div class="a-card__body">
        <?php if (!$smtpStatus['configured']): ?>
            <div class="alert alert--warning" style="margin-bottom:1rem">
                <span aria-hidden="true">!</span>
                <div>
                    <p><strong>Email is not set up yet.</strong> No message — booking confirmations, vouchers, guest replies — can leave the site until this is filled in.</p>
                    <p class="hint">Missing: <?= e(implode(', ', $smtpStatus['missing'] ?: ['SMTP host'])) ?>. Enter the mailbox your host gave you below (for example <span class="inline-code">mail.yourdomain.com</span>, port 587, STARTTLS), save, then press <strong>Check mail server</strong> and <strong>Send test email</strong>.</p>
                    <?php if ((int) ($mailSummary['queued'] ?? 0) > 0): ?>
                        <p class="hint"><?= (int) $mailSummary['queued'] ?> message(s) are waiting. They stay queued — nothing is lost — and go out as soon as email works.</p>
                    <?php endif; ?>
                </div>
            </div>
        <?php endif; ?>
        <form method="post" action="<?= e(url('admin/settings/smtp')) ?>">
            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
            <div class="form-grid form-grid--3">
                <div class="field">
                    <label for="smtp_host">SMTP host</label>
                    <input type="text" id="smtp_host" name="smtp_host" value="<?= e((string) $val('smtp_host')) ?>" maxlength="190" placeholder="mail.yourhotel.com">
                </div>
                <div class="field">
                    <label for="smtp_port">Port</label>
                    <input type="number" id="smtp_port" name="smtp_port" value="<?= e((string) $val('smtp_port', '587')) ?>" min="1" max="65535">
                </div>
                <div class="field">
                    <label for="smtp_secure">Encryption</label>
                    <select id="smtp_secure" name="smtp_secure">
                        <option value="tls" <?= (string) $val('smtp_secure', 'tls') === 'tls' ? 'selected' : '' ?>>STARTTLS (587)</option>
                        <option value="ssl" <?= (string) $val('smtp_secure') === 'ssl' ? 'selected' : '' ?>>SSL (465)</option>
                        <option value="none" <?= (string) $val('smtp_secure') === 'none' ? 'selected' : '' ?>>None</option>
                    </select>
                </div>
                <div class="field">
                    <label for="smtp_username">Username</label>
                    <input type="text" id="smtp_username" name="smtp_username" value="<?= e((string) $val('smtp_username')) ?>" maxlength="190" autocomplete="off">
                </div>
                <div class="field">
                    <label for="smtp_password">Password</label>
                    <input type="password" id="smtp_password" name="smtp_password" autocomplete="new-password" placeholder="<?= $val('smtp_password') ? 'Saved — leave blank to keep' : 'Enter SMTP password' ?>">
                </div>
                <div class="field">
                    <label for="smtp_from_email">From email</label>
                    <input type="email" id="smtp_from_email" name="smtp_from_email" value="<?= e((string) $val('smtp_from_email', (string) $hotel['email'])) ?>">
                </div>
                <div class="field">
                    <label for="smtp_from_name">From name</label>
                    <input type="text" id="smtp_from_name" name="smtp_from_name" value="<?= e((string) $val('smtp_from_name', (string) $hotel['name'])) ?>" maxlength="120">
                </div>
            </div>
            <div class="form-actions"><button class="btn btn--primary" type="submit">Save email settings</button></div>
        </form>
        <?php if (trim((string) ($smtpStatus['from'] ?? '')) !== ''): ?>
            <p class="hint" style="margin:.6rem 0 0">
                Every email is sent as <strong><?= e((string) $smtpStatus['from']) ?></strong><?php if (!empty($smtpStatus['reply_to'])): ?> — guest replies go to <strong><?= e((string) $smtpStatus['reply_to']) ?></strong><?php endif; ?>.
            </p>
            <?php if (!empty($smtpStatus['switched'])): ?>
                <div class="alert alert--warning" style="margin-top:.8rem">
                    <span aria-hidden="true">!</span>
                    <div><p><?= e((string) $smtpStatus['identity_note']) ?></p></div>
                </div>
            <?php endif; ?>
        <?php endif; ?>
        <hr>
        <form method="post" action="<?= e(url('admin/settings/smtp/test')) ?>" class="filters">
            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
            <div class="field field--grow">
                <label for="test_email">Send a test email to</label>
                <input type="email" id="test_email" name="test_email" value="<?= e((string) ($user['email'] ?? '')) ?>">
            </div>
            <button class="btn btn--ghost" type="submit">Send test email</button>
        </form>
        <form method="post" action="<?= e(url('admin/settings/smtp/check')) ?>" class="filters">
            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
            <div class="field field--grow">
                <span class="hint">Connects to the saved mail server and reports what the provider said. Nothing is sent.</span>
            </div>
            <button class="btn btn--ghost" type="submit">Check mail server</button>
        </form>
        <form method="post" action="<?= e(url('admin/settings/smtp/send-queue')) ?>" class="filters">
            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
            <div class="field field--grow">
                <span class="hint">Sends everything waiting in the queue now, without waiting for the cron job.</span>
            </div>
            <button class="btn btn--ghost" type="submit">Send queued emails</button>
        </form>
        <dl class="kv kv--tight" style="margin-top:1rem">
            <div><dt>Sent (7 days)</dt><dd><?= (int) ($mailSummary['sent'] ?? 0) ?></dd></div>
            <div><dt>Waiting in queue</dt><dd><?= (int) ($mailSummary['queued'] ?? 0) ?></dd></div>
            <div><dt>Failed</dt><dd><?= (int) ($mailSummary['failed'] ?? 0) ?></dd></div>
        </dl>
        <?php
        $jobBits = [];
        foreach (['emails_sent' => 'email(s) sent', 'holds_released' => 'hold(s) released', 'bookings_expired' => 'booking(s) expired'] as $key => $text) {
            if (isset($scheduler['last_result'][$key])) {
                $jobBits[] = (int) $scheduler['last_result'][$key] . ' ' . $text;
            }
        }
        ?>
        <div class="alert <?= $scheduler['last_error'] ? 'alert--danger' : 'alert--success' ?>" style="margin-top:.8rem">
            <div>
                <p><strong>Background jobs are always on</strong> — queued email, expired requests and released holds run automatically after any page of the website is loaded, at most once a minute. Nothing has to be enabled here and no cron entry is required.</p>
                <p class="hint">
                    <?php if ($scheduler['last_run']): ?>
                        Last run <?= e(dt_local((string) $scheduler['last_run'])) ?><?= $jobBits ? ' — ' . e(implode(', ', $jobBits)) : ' — nothing needed doing' ?>.
                    <?php elseif ($scheduler['last_attempt']): ?>
                        Started <?= e(dt_local((string) $scheduler['last_attempt'])) ?> but did not finish.
                    <?php else: ?>
                        Not run yet — open any page of the website (or press the button below) to start it.
                    <?php endif; ?>
                    <?php if ($scheduler['last_error']): ?>
                        <br><strong>Last error:</strong> <?= e(mb_substr((string) $scheduler['last_error'], 0, 300)) ?>
                    <?php endif; ?>
                </p>
                <p class="hint">If you prefer a real scheduled task, point it at <span class="inline-code">cron/send-booking-emails.php</span>; it shares the same lock, so jobs never run twice.</p>
                <form method="post" action="<?= e(url('admin/settings/jobs/run')) ?>" style="margin-top:.6rem">
                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                    <button class="btn btn--ghost btn--sm" type="submit">Run background jobs now</button>
                </form>
            </div>
        </div>
        <?php if ($mailFailure): ?>
            <div class="alert alert--warning" style="margin-top:.8rem">
                <div>
                    <p><strong>Last delivery failed</strong> — <?= e(dt_local((string) $mailFailure['created_at'])) ?> to <?= e((string) $mailFailure['to_email']) ?></p>
                    <p class="hint"><?= e(mb_substr((string) $mailFailure['error'], 0, 300)) ?></p>
                    <?php if (!$smtpStatus['configured']): ?>
                        <p class="hint">That failure is from before email was configured. Fill in the SMTP settings above and save; the messages still waiting are sent automatically, or immediately with <strong>Send queued emails</strong>.</p>
                    <?php else: ?>
                        <p class="hint">Fix the reason above, then press <strong>Send queued emails</strong> — it retries failed messages from the last 7 days as well as the queue.</p>
                    <?php endif; ?>
                </div>
            </div>
        <?php endif; ?>
    </div>
</div>

<!-- ------------------------------------------------------------- google -->
<div class="a-card" id="google">
    <div class="a-card__head"><h2>Google sign-in</h2><span class="badge badge--<?= \App\Core\Settings::bool('google_login_enabled') ? 'success' : 'muted' ?>"><?= \App\Core\Settings::bool('google_login_enabled') ? 'Enabled' : 'Disabled' ?></span></div>
    <form method="post" action="<?= e(url('admin/settings/google')) ?>">
        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
        <div class="a-card__body">
            <div class="form-grid">
                <div class="field">
                    <label for="google_client_id">Client ID</label>
                    <input type="text" id="google_client_id" name="google_client_id" value="<?= e((string) $val('google_client_id')) ?>" maxlength="190" autocomplete="off">
                </div>
                <div class="field">
                    <label for="google_client_secret">Client secret</label>
                    <input type="password" id="google_client_secret" name="google_client_secret" autocomplete="new-password" placeholder="<?= $val('google_client_secret') ? 'Saved — leave blank to keep' : 'Enter client secret' ?>">
                </div>
                <div class="field field--full">
                    <label for="google_redirect_uri">Authorised redirect URI</label>
                    <input type="url" id="google_redirect_uri" name="google_redirect_uri" value="<?= e((string) $val('google_redirect_uri', url('auth/google/callback'))) ?>">
                    <span class="hint">Add exactly this URI in Google Cloud Console. Google sign-in can never grant staff access.</span>
                </div>
            </div>
            <label class="checkbox" style="margin-top:.9rem">
                <input type="checkbox" name="google_login_enabled" value="1" <?= \App\Core\Settings::bool('google_login_enabled') ? 'checked' : '' ?>>
                <span>Offer “Continue with Google” to guests</span>
            </label>
        </div>
        <div class="a-card__foot">
            <div class="row-actions">
                <button class="btn btn--primary" type="submit">Save Google settings</button>
            </div>
        </div>
    </form>
    <div class="a-card__body" style="border-top:1px solid var(--line)">
        <form method="post" action="<?= e(url('admin/settings/google/test')) ?>">
            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
            <button class="btn btn--ghost" type="submit">Test Google credentials</button>
        </form>
    </div>
</div>

<!-- ---------------------------------------------------------------- pms -->
<!-- --------------------------------------------------------------- api -->
<div class="a-card" id="api">
    <div class="a-card__head">
        <h2>API &amp; integrations</h2>
        <span class="badge badge--outline"><?= count($connections) ?> API key<?= count($connections) === 1 ? '' : 's' ?></span>
    </div>
    <div class="a-card__body">
        <p>Create one API for each hotel or Nexuzy PMS installation. Any number of hotels can be added; each room category is linked to the hotel that owns it, and a booking is sent only to that hotel's PMS.</p>

        <div class="field">
            <label for="nxb-base-url">Website API base URL (detected automatically)</label>
            <div class="secret-box">
                <input type="text" id="nxb-base-url" value="<?= e($apiBaseUrl) ?>" readonly onclick="this.select()">
                <button class="btn btn--ghost btn--sm" type="button" data-copy="#nxb-base-url">Copy URL</button>
            </div>
            <span class="hint">Detected from this request: <?= e($detectedBaseUrl) ?>. Set <code>app.url</code> in <code>config/config.php</code> if the site runs behind a proxy.</span>
        </div>

        <?php if ($connections): ?>
            <div class="table-wrap" style="margin-top:1rem">
                <table class="a-table">
                    <thead><tr><th>Hotel</th><th>API key</th><th>Last sync</th><th></th></tr></thead>
                    <tbody>
                    <?php foreach ($connections as $row): ?>
                        <tr>
                            <td>
                                <strong><?= e((string) ($row['hotel_name'] ?: $row['label'])) ?></strong><br>
                                <span class="hint"><?= e((string) ($row['hotel_email'] ?? '')) ?></span>
                            </td>
                            <td><span class="mono"><?= e((string) $row['key_id']) ?></span></td>
                            <td><?= !empty($row['last_sync_at']) ? e(dt_local((string) $row['last_sync_at'])) : 'Never' ?></td>
                            <td>
                                <form method="post" action="<?= e(url('admin/settings/pms/revoke')) ?>" data-confirm="Revoke this API? The PMS will stop syncing until a new key is pasted.">
                                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                                    <input type="hidden" name="connection_id" value="<?= (int) $row['id'] ?>">
                                    <button class="btn btn--ghost btn--sm" type="submit">Revoke</button>
                                </form>
                            </td>
                        </tr>
                    <?php endforeach; ?>
                    </tbody>
                </table>
            </div>
        <?php endif; ?>

        <form method="post" action="<?= e(url('admin/settings/pms/generate')) ?>" style="margin-top:1.2rem">
            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
            <div class="form-grid form-grid--3">
                <div class="field">
                    <label for="api-label">Connection label</label>
                    <input type="text" id="api-label" name="label" maxlength="120" placeholder="Nexuzy PMS">
                </div>
                <div class="field">
                    <label for="api-hotel-name">Hotel name (optional)</label>
                    <input type="text" id="api-hotel-name" name="hotel_name" maxlength="160" placeholder="<?= e((string) $hotel['name']) ?>">
                    <span class="hint">Filled from Nexuzy PMS when it connects.</span>
                </div>
                <div class="field">
                    <label for="api-hotel-email">Hotel confirmation email (optional)</label>
                    <input type="email" id="api-hotel-email" name="hotel_email" maxlength="160" placeholder="reservations@hotel.com">
                    <span class="hint">Filled from the PMS profile; used for this hotel's reservation and confirmation emails.</span>
                </div>
            </div>
            <button class="btn btn--primary" type="submit" style="margin-top:.8rem">Add Nexuzy PMS</button>
        </form>
        <p class="hint" style="margin-top:.7rem">Only a connection label is required — the hotel name, address, room categories, rates and availability are pushed by Nexuzy PMS once it connects. API keys stay visible; the secret is stored encrypted and shown once, at creation. Link each room category to its hotel under <a href="<?= e(url('admin/rooms')) ?>">Rooms</a>.</p>
    </div>
</div>

<div class="a-card" id="pms">
    <div class="a-card__head">
        <h2>Nexuzy PMS sync preferences</h2>
        <span class="badge badge--<?= !empty($pms['online']) ? 'success' : (!empty($pms['connected']) ? 'warning' : 'muted') ?>"><?= e((string) ($pms['label'] ?? 'Not connected')) ?></span>
    </div>
    <div class="a-card__body">
        <?php if ($newSecret): ?>
            <div class="alert alert--warning">
                <div>
                    <p><strong>Copy these values now — the secret is shown only once.</strong></p>
                    <div class="secret-box">
                        <input type="text" id="pms-secret" value="<?= e((string) $newSecret['secret']) ?>" readonly onclick="this.select()">
                        <button class="btn btn--ghost btn--sm" type="button" data-copy="#pms-secret">Copy secret</button>
                    </div>
                    <div class="secret-box" style="margin-top:.4rem">
                        <input type="text" id="pms-key-id" value="<?= e((string) $newSecret['key_id']) ?>" readonly onclick="this.select()">
                        <button class="btn btn--ghost btn--sm" type="button" data-copy="#pms-key-id">Copy API key</button>
                    </div>
                    <div class="secret-box" style="margin-top:.4rem">
                        <input type="text" id="pms-base-url" value="<?= e($apiBaseUrl) ?>" readonly onclick="this.select()">
                        <button class="btn btn--ghost btn--sm" type="button" data-copy="#pms-base-url">Copy URL</button>
                    </div>
                    <p class="hint" style="margin-top:.5rem">
                        Hotel: <strong><?= e((string) ($newSecret['hotel_name'] ?? '')) ?></strong>
                        <?= !empty($newSecret['hotel_email']) ? '· ' . e((string) $newSecret['hotel_email']) : '' ?><br>
                        In Nexuzy PMS open <strong>Settings → API &amp; Integrations</strong>, paste the website URL, API key and secret, then save.
                    </p>
                </div>
            </div>
        <?php endif; ?>

        <?php if (!$connection): ?>
            <p>The website is not connected to Nexuzy PMS yet. Generate credentials, then paste them into the hotel's PMS installation. The PMS makes all outbound HTTPS calls, so no router port is opened.</p>
            <form method="post" action="<?= e(url('admin/settings/pms/generate')) ?>">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <button class="btn btn--primary" type="submit">Generate integration credentials</button>
            </form>
        <?php else: ?>
            <dl class="kv kv--tight">
                <div><dt>Key ID</dt><dd class="mono"><?= e((string) $connection['key_id']) ?></dd></div>
                <div><dt>Secret hint</dt><dd>••••<?= e((string) $connection['secret_hint']) ?></dd></div>
                <div><dt>Status</dt><dd><?= e((string) ($pms['label'] ?? '')) ?></dd></div>
                <div><dt>Last sync</dt><dd><?= !empty($pms['last_sync']) ? e(dt_local((string) $pms['last_sync'])) : 'Never' ?></dd></div>
                <div><dt>Connected since</dt><dd><?= e(dt_local((string) $connection['created_at'])) ?></dd></div>
                <?php if (!empty($pms['last_error'])): ?>
                    <div><dt>Last error</dt><dd><span class="badge badge--danger"><?= e(mb_substr((string) $pms['last_error'], 0, 120)) ?></span></dd></div>
                <?php endif; ?>
            </dl>

            <form method="post" action="<?= e(url('admin/settings/pms')) ?>" style="margin-top:1rem">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <div class="form-grid form-grid--3">
                    <div class="field">
                        <label for="sync_interval">PMS poll interval (seconds)</label>
                        <input type="number" id="sync_interval" name="sync_interval" min="5" max="60" value="<?= e((string) (int) ($pmsSettings['sync_interval'] ?? 10)) ?>">
                    </div>
                    <div class="field">
                        <label for="availability_days">Publish availability (days ahead)</label>
                        <input type="number" id="availability_days" name="availability_days" min="14" max="365" value="<?= e((string) (int) ($pmsSettings['availability_days'] ?? 90)) ?>">
                    </div>
                </div>
                <div class="field-row" style="margin-top:.8rem;gap:1.4rem">
                    <label class="checkbox"><input type="checkbox" name="availability_enabled" value="1" <?= ($pmsSettings['availability_enabled'] ?? true) ? 'checked' : '' ?>> <span>Publish availability</span></label>
                    <label class="checkbox"><input type="checkbox" name="reservation_enabled" value="1" <?= ($pmsSettings['reservation_enabled'] ?? true) ? 'checked' : '' ?>> <span>Receive reservations</span></label>
                    <label class="checkbox"><input type="checkbox" name="payment_enabled" value="1" <?= ($pmsSettings['payment_enabled'] ?? true) ? 'checked' : '' ?>> <span>Receive payment updates</span></label>
                </div>
                <div class="form-actions"><button class="btn btn--primary" type="submit">Save integration settings</button></div>
            </form>

            <div class="row-actions" style="margin-top:.6rem">
                <form method="post" action="<?= e(url('admin/settings/pms/generate')) ?>" data-confirm="Regenerate the secret? The PMS stops syncing until you paste the new secret.">
                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                    <input type="hidden" name="rotate" value="1">
                    <button class="btn btn--ghost btn--sm" type="submit">Regenerate secret</button>
                </form>
                <form method="post" action="<?= e(url('admin/settings/pms/revoke')) ?>" data-confirm="Revoke the PMS connection? The website keeps every booking and stops syncing.">
                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                    <button class="btn btn--danger btn--sm" type="submit">Revoke connection</button>
                </form>
                <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/logs?tab=sync')) ?>">View sync log</a>
            </div>
        <?php endif; ?>

        <hr>
        <h3>Cron token</h3>
        <p class="hint">Cron scripts accept this token in the query string so they can be triggered from cPanel without a login:</p>
        <div class="secret-box" style="max-width:520px">
            <input type="text" id="cron-token" value="<?= e($cronToken) ?>" readonly onclick="this.select()">
            <button class="btn btn--ghost btn--sm" type="button" data-copy="#cron-token">Copy</button>
        </div>
        <p class="url-preview" style="margin-top:.5rem">
            Example: <?= e(url('cron/expire-bookings.php')) ?>?token=<?= e(substr($cronToken, 0, 8)) ?>…
        </p>
    </div>
</div>

<!-- ---------------------------------------------------------------- seo -->
<div class="a-card" id="seo">
    <div class="a-card__head"><h2>SEO &amp; analytics</h2></div>
    <form method="post" action="<?= e(url('admin/settings/seo')) ?>">
        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
        <div class="a-card__body">
            <div class="form-grid">
                <div class="field field--full">
                    <label for="seo_title">Default page title</label>
                    <input type="text" id="seo_title" name="seo_title" value="<?= e((string) $val('seo_title', (string) $hotel['name'])) ?>" maxlength="190">
                </div>
                <div class="field field--full">
                    <label for="seo_description">Meta description</label>
                    <textarea id="seo_description" name="seo_description" rows="3" maxlength="400"><?= e((string) $val('seo_description')) ?></textarea>
                    <span class="hint">Keep it short and clear (up to 120 characters works best), like “A calm, comfortable stay in the heart of the city”. Leave empty to use the hotel description or city automatically.</span>
                </div>
                <div class="field field--full">
                    <label for="seo_keywords">SEO keywords</label>
                    <textarea id="seo_keywords" name="seo_keywords" rows="2" maxlength="300" placeholder="hotel in city, budget hotel, rooms near station, family hotel"><?= e((string) $val('seo_keywords')) ?></textarea>
                    <span class="hint">Separate keywords with commas. Leave empty to build keywords from the hotel name, city and state automatically.</span>
                </div>
                <div class="field">
                    <label for="google_analytics_id">Google Analytics measurement ID</label>
                    <input type="text" id="google_analytics_id" name="google_analytics_id" value="<?= e((string) $val('google_analytics_id')) ?>" maxlength="40" placeholder="G-XXXXXXXXXX">
                </div>
                <div class="field">
                    <label for="search_console_verification">Search Console verification</label>
                    <input type="text" id="search_console_verification" name="search_console_verification" value="<?= e((string) $val('search_console_verification')) ?>" maxlength="120">
                </div>
                <div class="field field--full">
                    <label for="og_image">Social sharing image URL</label>
                    <input type="url" id="og_image" name="og_image" value="<?= e((string) $val('og_image')) ?>">
                </div>
            </div>
            <p class="hint" style="margin-top:.7rem">Sitemap: <span class="inline-code"><?= e(url('sitemap.xml')) ?></span> · Robots: <span class="inline-code"><?= e(url('robots.txt')) ?></span></p>
        </div>
        <div class="a-card__foot"><button class="btn btn--primary" type="submit">Save SEO settings</button></div>
    </form>
</div>

<!-- -------------------------------------------------------- google reviews -->
<?php
$grEnabled = \App\Core\Settings::bool('google_reviews_enabled', true);
$grPlaceId = \App\Services\GoogleReviewsService::placeId();
$grKeyStored = \App\Services\GoogleReviewsService::apiKeyIsStored();
$grCache = $googleReviewsCache ?? null;
$grData = is_array($grCache['data'] ?? null) ? $grCache['data'] : null;
$grCacheOk = is_array($grCache) && !empty($grCache['ok']);
?>
<div class="a-card" id="google-reviews">
    <div class="a-card__head">
        <h2>Google Maps reviews</h2>
        <span class="badge badge--<?= $grCacheOk ? 'success' : ($grKeyStored && $grPlaceId !== '' ? 'warning' : 'muted') ?>">
            <?= $grCacheOk ? 'Connected' : ($grKeyStored && $grPlaceId !== '' ? 'Not tested' : 'Not configured') ?>
        </span>
    </div>
    <form method="post" action="<?= e(url('admin/settings/google-reviews')) ?>">
        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
        <div class="a-card__body">
            <p class="hint" style="margin-bottom:1rem">
                Show your existing Google Maps reviews on the homepage and the public Reviews page.
                This uses the official <strong>Google Places API (New)</strong>. Google returns up to 5 reviews per place.
                Open Google Cloud Console, enable <strong>Places API (New)</strong>, create an API key, then paste the key and your Place ID here.
            </p>
            <label class="checkbox" style="margin-bottom:1rem">
                <input type="checkbox" name="google_reviews_enabled" value="1" <?= $grEnabled ? 'checked' : '' ?>>
                <span>Show Google reviews on the website<br><span class="hint">When off, only approved guest reviews from this website are shown.</span></span>
            </label>
            <div class="form-grid">
                <div class="field">
                    <label for="google_place_id">Google Place ID</label>
                    <input type="text" id="google_place_id" name="google_place_id" value="<?= e($grPlaceId) ?>" maxlength="200" placeholder="ChIJ...">
                    <span class="hint">Find it on Google Maps: open your hotel listing, then use the Place ID Finder or a Google Maps link that contains <span class="inline-code">place_id:ChIJ...</span>.</span>
                </div>
                <div class="field">
                    <label for="google_places_api_key">Google Places API key</label>
                    <input type="password" id="google_places_api_key" name="google_places_api_key" value="" autocomplete="new-password" placeholder="<?= $grKeyStored ? 'A key is saved — leave blank to keep' : 'Paste your API key' ?>">
                    <span class="hint"><?= $grKeyStored ? 'A key is currently saved (encrypted).' : 'No key saved yet.' ?> Leave blank to keep the saved key.</span>
                    <?php if ($grKeyStored): ?>
                        <label class="checkbox" style="margin-top:.4rem"><input type="checkbox" name="clear_google_places_api_key" value="1"> <span>Remove the saved API key</span></label>
                    <?php endif; ?>
                </div>
            </div>
            <?php if ($grData): ?>
                <div class="alert <?= $grCacheOk ? 'alert--success' : 'alert--warning' ?>" style="margin-top:1rem">
                    <div>
                        <?php if ($grCacheOk): ?>
                            <p><strong><?= e((string) ($grData['place_name'] ?? 'Google place')) ?></strong> — <?= e(number_format((float) ($grData['rating'] ?? 0), 1)) ?> / 5 from <?= (int) ($grData['total'] ?? 0) ?> Google ratings · <?= count((array) ($grData['reviews'] ?? [])) ?> review(s) loaded.</p>
                            <p class="hint">Last updated <?= e(dt_local(gmdate('Y-m-d H:i:s', (int) ($grCache['fetched_at'] ?? time())))) ?>. Cache refreshes automatically every 6 hours.</p>
                        <?php else: ?>
                            <p><strong>Last Google request failed:</strong> <?= e((string) ($grCache['error'] ?? 'Unknown error')) ?></p>
                        <?php endif; ?>
                    </div>
                </div>
            <?php endif; ?>
        </div>
        <div class="a-card__foot"><button class="btn btn--primary" type="submit">Save Google reviews settings</button></div>
    </form>
    <form method="post" action="<?= e(url('admin/settings/google-reviews/test')) ?>" class="a-card__foot" style="border-top:1px solid var(--line,#e5e7eb)">
        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
        <button class="btn btn--outline" type="submit">Test connection &amp; refresh reviews</button>
    </form>
</div>

<!-- --------------------------------------------------------- website -->
<div class="a-card" id="website">
    <div class="a-card__head"><h2>Website display</h2><span class="badge badge--outline">Public website visibility</span></div>
    <form method="post" action="<?= e(url('admin/settings/website')) ?>">
        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
        <div class="a-card__body">
            <label class="checkbox" style="margin-bottom:.8rem">
                <input type="checkbox" name="show_room_numbers" value="1" <?= \App\Core\Settings::bool('show_room_numbers', false) ? 'checked' : '' ?>>
                <span>
                    Show assigned room numbers<br>
                    <span class="hint">Off by default. When on, the room number assigned by the hotel appears on the booking page, guest account and booking documents.</span>
                </span>
            </label>
            <label class="checkbox">
                <input type="checkbox" name="show_reviews_home" value="1" <?= \App\Core\Settings::bool('show_reviews_home', true) ? 'checked' : '' ?>>
                <span>
                    Show approved guest reviews on the homepage<br>
                    <span class="hint">Guests can always read and write reviews on the <a href="<?= e(url('reviews')) ?>" target="_blank" rel="noopener">public reviews page</a>. New reviews are hidden until approved under Guest reviews.</span>
                </span>
            </label>
            <div class="field" style="margin-top:.9rem;max-width:520px">
                <label for="home_price_mode">Homepage room price</label>
                <select id="home_price_mode" name="home_price_mode">
                    <?php foreach (['both' => 'Show AC and Non-AC prices', 'ac' => 'Show AC price only', 'non_ac' => 'Show Non-AC price only'] as $value => $label): ?>
                        <option value="<?= e($value) ?>" <?= (string) $val('home_price_mode', 'both') === $value ? 'selected' : '' ?>><?= e($label) ?></option>
                    <?php endforeach; ?>
                </select>
                <span class="hint">Choose which room price shows on each homepage room card. Categories without the chosen cooling type fall back to their regular price.</span>
            </div>
        </div>
        <div class="a-card__foot"><button class="btn btn--primary" type="submit">Save website display</button></div>
    </form>
</div>

<!-- ------------------------------------------------------- documents -->
<?php $signatureImage = trim((string) $val('signature_image', '')); ?>
<div class="a-card" id="documents">
    <div class="a-card__head"><h2>Documents &amp; authorised signature</h2><span class="badge badge--outline">PDF bills, invoices, vouchers and receipts</span></div>
    <form method="post" action="<?= e(url('admin/settings/documents')) ?>" enctype="multipart/form-data">
        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
        <div class="a-card__body">
            <p class="hint" style="margin-bottom:1rem">The signature appears at the bottom-right of booking documents, including advance bills and invoices. Use a transparent PNG or JPG with a plain background, up to 2 MB.</p>
            <div class="form-grid">
                <div class="field">
                    <label for="signature_image">Signature image</label>
                    <input type="file" id="signature_image" name="signature_image" accept="image/jpeg,image/png,image/webp">
                    <span class="hint">Leave empty to keep the current signature.</span>
                </div>
                <div class="field">
                    <label>Current signature</label>
                    <?php if ($signatureImage !== ''): ?>
                        <img src="<?= e(media_url($signatureImage)) ?>" alt="Current authorised signature" style="max-width:220px;max-height:90px;object-fit:contain;border:1px solid var(--line,#e5e7eb);border-radius:8px;padding:.4rem;background:#fff">
                        <label class="checkbox" style="margin-top:.6rem"><input type="checkbox" name="remove_signature" value="1"> <span>Remove the signature image</span></label>
                    <?php else: ?>
                        <p class="muted">No signature uploaded yet.</p>
                    <?php endif; ?>
                </div>
                <div class="field">
                    <label for="signature_name">Signatory name</label>
                    <input type="text" id="signature_name" name="signature_name" value="<?= e((string) $val('signature_name')) ?>" maxlength="160" placeholder="e.g. Ramesh Kumar">
                </div>
                <div class="field">
                    <label for="signature_title">Signatory title</label>
                    <input type="text" id="signature_title" name="signature_title" value="<?= e((string) $val('signature_title')) ?>" maxlength="160" placeholder="e.g. General Manager / Authorised Signatory">
                </div>
            </div>
        </div>
        <div class="a-card__foot"><button class="btn btn--primary" type="submit">Save signature settings</button></div>
    </form>
</div>

<!-- ---------------------------------------------------------------- ai -->
<?php
$aiEnabled = \App\Core\Settings::bool('gemini_enabled', false);
$aiKeyStored = \App\Services\AiService::apiKeyIsStored();
$aiProvider = \App\Services\AiService::provider();
$aiInfo = \App\Services\AiService::providerInfo($aiProvider);
$supportChatEnabled = \App\Services\AiService::chatEnabled();
?>
<div class="a-card" id="ai">
    <div class="a-card__head">
        <h2>AI support</h2>
        <span class="badge badge--<?= $supportChatEnabled ? 'success' : 'muted' ?>">Chat <?= $supportChatEnabled ? 'ON' : 'OFF' ?></span>
    </div>
    <form method="post" action="<?= e(url('admin/settings/ai')) ?>">
        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
        <div class="a-card__body">
            <p class="hint" style="margin-bottom:1rem">
                The website uses any <strong>OpenAI-compatible</strong> AI provider
                (<span class="inline-code">POST {base URL}/chat/completions</span>)
                for the guest support chat and the coupon offer writing helper.
                Choose Gemini, OpenAI, OpenRouter, Groq, Together AI, a local Ollama server or a custom URL.
                The key is stored encrypted and is never shown again.
            </p>
            <p class="hint" style="margin-bottom:1rem">
                When the support chat is on, the small on-site PHP support bot answers even if AI is off or unreachable.
                It answers common questions from your hotel details, rooms, amenities and FAQ entries.
            </p>
            <label class="checkbox" style="margin-bottom:.6rem">
                <input type="checkbox" name="support_chat_enabled" value="1" <?= $supportChatEnabled ? 'checked' : '' ?>>
                <span>Show the support chat on the website<br><span class="hint">When off, the chat button, chat panel and /ai/chat stop for all visitors.</span></span>
            </label>
            <label class="checkbox" style="margin-bottom:1rem">
                <input type="checkbox" name="gemini_enabled" value="1" <?= $aiEnabled ? 'checked' : '' ?>>
                <span>Use external AI for the support chat<br><span class="hint">When off, the on-site PHP support bot answers guests.</span></span>
            </label>
            <div class="form-grid">
                <div class="field">
                    <label for="ai_provider">AI provider</label>
                    <select id="ai_provider" name="ai_provider">
                        <?php foreach (\App\Services\AiService::PROVIDERS as $providerKey => $providerInfo): ?>
                            <option value="<?= e($providerKey) ?>" <?= $aiProvider === $providerKey ? 'selected' : '' ?>><?= e($providerInfo['label']) ?></option>
                        <?php endforeach; ?>
                    </select>
                    <span class="hint">Gemini, OpenAI, OpenRouter, Groq and Together AI work with their own API key. Choose Custom for Ollama or any other OpenAI-compatible server.</span>
                </div>
                <div class="field">
                    <label for="ai_base_url">Custom base URL <span class="muted">(only for Custom)</span></label>
                    <input type="text" id="ai_base_url" name="ai_base_url" value="<?= e((string) $val('ai_base_url', '')) ?>" maxlength="255" placeholder="e.g. http://localhost:11434/v1 or https://api.example.com/v1">
                    <span class="hint">Default for <?= e($aiInfo['label']) ?>: <span class="inline-code"><?= e($aiInfo['base'] !== '' ? $aiInfo['base'] : 'enter a URL') ?></span></span>
                </div>
                <div class="field field--full">
                    <label for="gemini_api_key">API key</label>
                    <input type="password" id="gemini_api_key" name="gemini_api_key" value="" autocomplete="new-password" placeholder="<?= $aiKeyStored ? 'A key is saved — leave blank to keep it' : 'Paste your API key' ?>">
                    <span class="hint"><?= $aiInfo['key_url'] !== '' ? 'Create a key at ' . e($aiInfo['key_url']) . '. ' : '' ?><?= $aiKeyStored ? 'A key is currently saved.' : 'No key saved yet.' ?> Leave empty to use only the local support bot.</span>
                    <?php if ($aiKeyStored): ?>
                        <label class="checkbox" style="margin-top:.5rem"><input type="checkbox" name="clear_gemini_key" value="1"> <span>Remove the saved API key</span></label>
                    <?php endif; ?>
                </div>
                <div class="field">
                    <label for="gemini_model">Model</label>
                    <input type="text" id="gemini_model" name="gemini_model" value="<?= e(\App\Services\AiService::model()) ?>" maxlength="120" pattern="[A-Za-z0-9._:\/\-]+">
                    <span class="hint">Default for <?= e($aiInfo['label']) ?>: <span class="inline-code"><?= e($aiInfo['model'] !== '' ? $aiInfo['model'] : 'your model name') ?></span></span>
                </div>
                <div class="field">
                    <label for="gemini_rate_limit">Chat request limit per visitor per hour</label>
                    <input type="number" id="gemini_rate_limit" name="gemini_rate_limit" min="1" max="200" value="<?= e((string) max(1, min(200, (int) $val('gemini_rate_limit', 20)))) ?>">
                    <span class="hint">Each visitor IP can send this many support chat questions in one hour.</span>
                </div>
            </div>
        </div>
        <div class="a-card__foot"><button class="btn btn--primary" type="submit">Save AI settings</button></div>
    </form>
    <form method="post" action="<?= e(url('admin/settings/ai/test')) ?>" class="a-card__foot" style="border-top:1px solid var(--line,#e5e7eb)">
        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
        <button class="btn btn--outline" type="submit">Test AI connection</button>
    </form>
</div>

<!-- ----------------------------------------------------------- policies -->
<div class="a-card" id="policies">
    <div class="a-card__head"><h2>Booking &amp; refund policies</h2><span class="badge badge--outline">Shown to guests and on documents</span></div>
    <form method="post" action="<?= e(url('admin/settings/policies')) ?>">
        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
        <div class="a-card__body">
            <div class="form-grid form-grid--full">
                <div class="field">
                    <label for="cancellation_policy_summary">Cancellation policy</label>
                    <textarea id="cancellation_policy_summary" name="cancellation_policy_summary" rows="4"><?= e((string) $val('cancellation_policy_summary')) ?></textarea>
                </div>
                <div class="field">
                    <label for="refund_policy_summary">Refund policy</label>
                    <textarea id="refund_policy_summary" name="refund_policy_summary" rows="4"><?= e((string) $val('refund_policy_summary')) ?></textarea>
                </div>
                <div class="field">
                    <label for="checkin_instructions">Check-in instructions</label>
                    <textarea id="checkin_instructions" name="checkin_instructions" rows="3"><?= e((string) $val('checkin_instructions')) ?></textarea>
                </div>
            </div>
            <div class="form-section">
                <h3>Legal pages</h3>
                <p class="hint">These pages are linked from the website footer and shown to guests. Leave a field empty to hide that page.</p>
                <div class="form-grid form-grid--full">
                    <?php foreach ([
                        'privacy' => ['policy_privacy', 'Privacy policy'],
                        'terms' => ['policy_terms', 'Terms &amp; conditions'],
                        'refund' => ['policy_refund', 'Refund policy'],
                        'cancellation' => ['policy_cancellation', 'Cancellation policy'],
                        'booking-policy' => ['policy_booking_policy', 'Booking policy'],
                        'cookie' => ['policy_cookie', 'Cookie policy'],
                        'payment-policy' => ['policy_payment_policy', 'Payment policy'],
                    ] as $slug => [$fieldName, $label]): ?>
                        <div class="field">
                            <label for="<?= e($fieldName) ?>"><?= $label ?></label>
                            <textarea id="<?= e($fieldName) ?>" name="<?= e($fieldName) ?>" rows="6"><?= e((string) ($policyPages[$slug]['content'] ?? '')) ?></textarea>
                            <span class="hint">Basic HTML is allowed (headings, paragraphs, lists). Public address: /<?= e($slug) ?>. Use placeholders like <span class="inline-code">{{hotel_name}}</span>, <span class="inline-code">{{hotel_address}}</span>, <span class="inline-code">{{hotel_phone}}</span>, <span class="inline-code">{{hotel_email}}</span>, <span class="inline-code">{{hotel_gstin}}</span> and <span class="inline-code">{{jurisdiction}}</span> — they change automatically with your hotel details.</span>
                        </div>
                    <?php endforeach; ?>
                </div>
            </div>
        </div>
        <div class="a-card__foot"><button class="btn btn--primary" type="submit">Save policies</button></div>
    </form>
    <form method="post" action="<?= e(url('admin/settings/policies/generate')) ?>" class="a-card__foot" style="border-top:1px solid var(--line,#e5e7eb);gap:.8rem;flex-wrap:wrap" data-confirm="Replace all seven legal pages with the latest Indian hotel templates? Your custom edits to policy pages will be replaced.">
        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
        <div style="flex:1;min-width:240px">
            <strong style="font-size:.86rem">Refresh legal pages with current hotel details</strong>
            <p class="hint" style="margin:.2rem 0 0">Rebuilds Privacy, Terms, Cookie, Booking, Cancellation, Refund and Payment pages using Indian law templates that fill in the hotel name, address, phone, email, GSTIN and jurisdiction automatically.</p>
        </div>
        <button class="btn btn--outline" type="submit">Refresh legal pages</button>
    </form>
</div>

<script>
(function () {
    var bar = document.querySelector('[data-settings-tabs]');
    if (!bar) { return; }
    var root = bar.parentElement;
    var cards = Array.prototype.filter.call(root.children, function (el) {
        return el.classList && el.classList.contains('a-card');
    });
    if (!cards.length) { return; }
    var tabs = Array.prototype.slice.call(bar.querySelectorAll('a[href^="#"]'));
    function activate(id, updateHash) {
        var found = cards.some(function (card) { return card.id === id; });
        if (!found) { id = cards[0].id || ''; }
        cards.forEach(function (card) {
            var on = card.id === id;
            card.hidden = !on;
            card.classList.toggle('is-active', on);
        });
        tabs.forEach(function (tab) {
            var on = tab.getAttribute('href') === '#' + id;
            tab.classList.toggle('is-active', on);
            tab.setAttribute('aria-selected', on ? 'true' : 'false');
            tab.setAttribute('tabindex', on ? '0' : '-1');
        });
        if (id) {
            try { localStorage.setItem('nxb-settings-tab', id); } catch (err) {}
            if (updateHash && window.history && history.replaceState) {
                history.replaceState(null, '', '#' + id);
            }
        }
    }
    tabs.forEach(function (tab) {
        tab.addEventListener('click', function (event) {
            event.preventDefault();
            var id = tab.getAttribute('href').slice(1);
            activate(id, true);
            var card = document.getElementById(id);
            if (card && card.scrollIntoView) { card.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
        });
        tab.addEventListener('keydown', function (event) {
            var index = tabs.indexOf(tab);
            var next = null;
            if (event.key === 'ArrowRight') { next = tabs[(index + 1) % tabs.length]; }
            if (event.key === 'ArrowLeft') { next = tabs[(index - 1 + tabs.length) % tabs.length]; }
            if (event.key === 'Home') { next = tabs[0]; }
            if (event.key === 'End') { next = tabs[tabs.length - 1]; }
            if (next) { event.preventDefault(); next.focus(); next.click(); }
        });
    });
    window.addEventListener('hashchange', function () {
        activate((location.hash || '').replace(/^#/, ''), false);
    });
    var initial = (location.hash || '').replace(/^#/, '');
    if (!initial) {
        try { initial = localStorage.getItem('nxb-settings-tab') || ''; } catch (err) {}
    }
    activate(initial, !!initial);
})();
</script>
