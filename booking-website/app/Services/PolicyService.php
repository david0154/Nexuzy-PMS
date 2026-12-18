<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\App;
use App\Core\DB;
use App\Core\Settings;

/**
 * Legal policy pages for an Indian hotel.
 *
 * Templates keep placeholders such as {{hotel_name}} in the database. The page
 * renders them with the current hotel details, so changing the hotel name or
 * address updates every policy page automatically.
 */
final class PolicyService
{
    /** @var array<int, string> */
    public const SLUGS = ['booking-policy', 'cancellation', 'refund', 'terms', 'privacy', 'cookie', 'payment-policy'];

    /** @return array<int, string> */
    public static function slugs(): array
    {
        return self::SLUGS;
    }

    public static function isPolicy(string $slug): bool
    {
        return in_array($slug, self::SLUGS, true);
    }

    /** @return array<string, string> */
    public static function values(?array $hotel = null): array
    {
        $hotel = $hotel ?? App::hotel();
        $name = trim((string) ($hotel['name'] ?? ''));
        if ($name === '') {
            $name = trim((string) Settings::get('hotel_name', 'Our Hotel'));
        }
        $legal = trim((string) ($hotel['legal_name'] ?? ''));
        $address = trim(implode(', ', array_filter([
            (string) ($hotel['address_line1'] ?? ''),
            (string) ($hotel['address_line2'] ?? ''),
            (string) ($hotel['city'] ?? ''),
            (string) ($hotel['state'] ?? ''),
            (string) ($hotel['pincode'] ?? ''),
        ])));
        if ($address === '') {
            $address = trim((string) Settings::get('hotel_address', ''));
        }
        $website = trim((string) ($hotel['website'] ?? ''));
        if ($website === '') {
            $website = url('/');
        }
        $email = trim((string) ($hotel['email'] ?? ''));
        if ($email === '') {
            $email = trim((string) Settings::get('hotel_email', ''));
        }
        $phone = trim((string) ($hotel['phone'] ?? ''));
        if ($phone === '') {
            $phone = trim((string) Settings::get('hotel_phone', ''));
        }
        $city = trim((string) ($hotel['city'] ?? ''));
        $state = trim((string) ($hotel['state'] ?? ''));
        $gstin = trim((string) ($hotel['gstin'] ?? ''));
        $policyEmail = $email !== '' ? $email : trim((string) Settings::get('admin_notification_email', ''));

        return [
            'hotel_name' => $name,
            'legal_name' => $legal !== '' ? $legal : $name,
            'hotel_address' => $address !== '' ? $address : 'the hotel address on record',
            'hotel_city' => $city !== '' ? $city : 'India',
            'hotel_state' => $state !== '' ? $state : 'India',
            'hotel_pincode' => trim((string) ($hotel['pincode'] ?? '')),
            'hotel_country' => trim((string) ($hotel['country'] ?? '')) ?: 'India',
            'hotel_phone' => $phone !== '' ? $phone : 'the hotel front desk',
            'hotel_email' => $policyEmail !== '' ? $policyEmail : 'the hotel front desk',
            'policy_email' => $policyEmail !== '' ? $policyEmail : 'the hotel front desk',
            'hotel_website' => $website,
            'hotel_gstin' => $gstin !== '' ? $gstin : 'registered with the hotel',
            'checkin_time' => trim((string) ($hotel['checkin_time'] ?? '')) ?: '14:00',
            'checkout_time' => trim((string) ($hotel['checkout_time'] ?? '')) ?: '11:00',
            'jurisdiction' => $city !== '' ? $city : ($state !== '' ? $state : 'India'),
            'site_url' => rtrim(url('/'), '/'),
            'contact_page' => url('contact'),
            'current_year' => date('Y'),
        ];
    }

    public static function render(string $content, ?array $hotel = null): string
    {
        $values = self::values($hotel);
        $out = (string) preg_replace_callback('/\{\{\s*([a-z0-9_]+)\s*\}\}/i', static function (array $m) use ($values): string {
            $key = strtolower($m[1]);
            return $values[$key] ?? $m[0];
        }, $content);

        // Existing sites saved policies with the old hotel name as plain text.
        // Replace that previous name with the current name until the pages are
        // regenerated with placeholders.
        try {
            $previous = trim((string) Settings::get('policy_hotel_name', ''));
            $current = $values['hotel_name'];
            if ($previous !== '' && $previous !== $current && strlen($previous) >= 5) {
                $out = str_replace($previous, $current, $out);
            }
        } catch (\Throwable $e) {
            // Settings unavailable (installer or CLI). Placeholders still work.
        }
        return $out;
    }

    /**
     * Replace the old hotel name in saved policy pages with a placeholder so
     * the next hotel rename shows everywhere.
     */
    public static function renameHotelInPolicies(string $oldName, string $newName): void
    {
        $oldName = trim($oldName);
        $newName = trim($newName);
        if ($oldName === '' || $newName === '' || $oldName === $newName || strlen($oldName) < 5) {
            return;
        }
        try {
            $placeholders = implode(',', array_fill(0, count(self::SLUGS), '?'));
            $rows = DB::fetchAll('SELECT id, content FROM pages WHERE slug IN (' . $placeholders . ')', self::SLUGS);
            foreach ($rows as $row) {
                $content = (string) ($row['content'] ?? '');
                if (strpos($content, $oldName) === false) {
                    continue;
                }
                $updated = str_replace($oldName, '{{hotel_name}}', $content);
                DB::update('pages', ['content' => $updated, 'updated_at' => gmdate('Y-m-d H:i:s')], 'id = ?', [(int) $row['id']]);
            }
        } catch (\Throwable $e) {
            // Table missing during install. Ignore.
        }
    }

    /**
     * Seed missing policy pages or refresh them with the latest templates.
     *
     * @return int number of pages inserted or updated
     */
    public static function ensureDefaults(bool $overwrite = false): int
    {
        $defaults = self::defaultPages();
        $changed = 0;
        $sort = 20;
        $now = gmdate('Y-m-d H:i:s');
        $hotel = null;
        try {
            $hotel = App::hotel();
        } catch (\Throwable $e) {
            $hotel = null;
        }
        foreach ($defaults as $slug => $page) {
            $existing = DB::fetch('SELECT id, content, is_published FROM pages WHERE slug = ?', [$slug]);
            $metaTitle = $page['title'] . ' — {{hotel_name}}';
            if ($existing) {
                $isEmpty = trim((string) ($existing['content'] ?? '')) === '';
                if ($overwrite || $isEmpty) {
                    DB::update('pages', [
                        'title' => $page['title'],
                        'content' => $page['content'],
                        'meta_title' => $metaTitle,
                        'meta_description' => $page['meta_description'],
                        'is_system' => 1,
                        'is_published' => 1,
                        'show_in_footer' => 1,
                        'updated_at' => $now,
                    ], 'id = ?', [(int) $existing['id']]);
                    $changed++;
                }
                continue;
            }
            DB::insert('pages', [
                'slug' => $slug,
                'title' => $page['title'],
                'content' => $page['content'],
                'meta_title' => $metaTitle,
                'meta_description' => $page['meta_description'],
                'is_system' => 1,
                'is_published' => 1,
                'show_in_footer' => 1,
                'sort_order' => $sort,
                'created_at' => $now,
                'updated_at' => $now,
            ]);
            $changed++;
            $sort++;
        }
        if ($hotel !== null) {
            try {
                Settings::setMany(['policy_hotel_name' => (string) ($hotel['name'] ?? '')]);
            } catch (\Throwable $e) {
                // Settings table may not exist yet during install.
            }
        }
        return $changed;
    }

    /**
     * @return array<string, array{title: string, meta_description: string, content: string}>
     */
    public static function defaultPages(): array
    {
        return [
            'terms' => [
                'title' => 'Terms & Conditions',
                'meta_description' => 'Terms and conditions for using the {{hotel_name}} booking website and staying at the hotel in {{hotel_city}}.',
                'content' => <<<'HTML'
<h2>Terms &amp; Conditions</h2>
<p>Welcome to the website of <strong>{{hotel_name}}</strong> ("the Hotel", "we", "us"), operated by {{legal_name}}, located at {{hotel_address}}. By using this website, making a booking or staying with us, you agree to these Terms &amp; Conditions. Please read them carefully.</p>

<h3>1. Use of this website</h3>
<p>This website is an online booking platform for {{hotel_name}}. You agree to use it only for lawful purposes and not to misuse it, attempt unauthorised access, upload harmful code or interfere with its normal operation. This website is operated in compliance with the Information Technology Act, 2000 and the rules made under it.</p>

<h3>2. Eligibility and bookings</h3>
<p>You must be at least 18 years of age and legally competent to enter into a contract under the Indian Contract Act, 1872 to make a booking. A booking request becomes a confirmed reservation only after the Hotel confirms availability and sends you a booking confirmation. Rates, inclusions and prices shown on this website are subject to availability and may change until the booking is confirmed.</p>

<h3>3. Rates, taxes and payments</h3>
<p>Room rates are quoted per room per night in Indian Rupees (INR) unless stated otherwise. Applicable Goods and Services Tax (CGST, SGST or IGST as applicable) and other statutory charges are shown at checkout or on the booking confirmation. GST registration number: {{hotel_gstin}}. Online payments are handled by our payment gateway partner; we do not store your card details on this website.</p>

<h3>4. Check-in, check-out and identity proof</h3>
<p>Check-in starts at {{checkin_time}} and check-out is by {{checkout_time}}. Early check-in and late check-out are subject to availability. Every guest aged 18 years or above must present a valid original government-issued photo identity document at check-in (such as Aadhaar, driving licence, passport, Voter ID or PAN as accepted by the Hotel). Foreign nationals must present a valid passport with a valid Indian visa and complete the registration required under the Foreigners Act, 1946 and related rules, including Form C where applicable. The Hotel may refuse admission or cancel a stay if valid identity proof is not provided or if the number of guests exceeds the booking.</p>

<h3>5. Guest conduct and safety</h3>
<p>Guests must behave responsibly and follow the Hotel's house rules, safety instructions and any reasonable directions from staff. Smoking, alcohol, pets, visitors and events are allowed only as permitted by the Hotel and applicable law. Illegal substances, weapons and any unlawful activity are strictly prohibited. Guests are liable for loss or damage caused to Hotel property by themselves or their visitors.</p>

<h3>6. Liability</h3>
<p>The Hotel makes reasonable efforts to keep the website accurate and available, but does not guarantee uninterrupted or error-free access. The Hotel is not liable for any loss caused by circumstances beyond its reasonable control, including natural events, government orders, strikes, utility failures or technical faults. Guests are advised to use the in-room safe or hotel locker for valuables; the Hotel is not responsible for valuables left unattended in rooms or public areas, except where liability is fixed by law.</p>

<h3>7. Intellectual property</h3>
<p>All content on this website, including text, photographs, logos and design, belongs to {{hotel_name}} or its licensors and may not be copied or used without written permission.</p>

<h3>8. Third-party links</h3>
<p>This website may link to third-party services such as payment gateways and maps. The Hotel is not responsible for the content, terms or privacy practices of those third-party services.</p>

<h3>9. Changes, suspension and termination</h3>
<p>The Hotel may update these Terms &amp; Conditions, modify website features or suspend the website at any time. Continued use after changes means you accept the updated Terms. The Hotel may cancel a booking in case of clear errors, fraud, force majeure or non-compliance with these Terms, with a refund of amounts paid as per the Refund Policy.</p>

<h3>10. Governing law and jurisdiction</h3>
<p>These Terms &amp; Conditions are governed by the laws of India. Any dispute arising in connection with this website, a booking or a stay shall be subject to the exclusive jurisdiction of the courts at {{jurisdiction}}. Nothing in these Terms limits your rights as a consumer under the Consumer Protection Act, 2019.</p>

<h3>11. Grievances and contact</h3>
<p>For any question, complaint or grievance about this website or your booking, please contact the Hotel at {{hotel_address}}. Phone: {{hotel_phone}}. Email: {{policy_email}}. We aim to resolve consumer grievances within the timelines required by applicable Indian law. You can also reach us through our <a href="{{contact_page}}">contact page</a>.</p>

<p>Last updated: {{current_year}}. These Terms &amp; Conditions were prepared for {{hotel_name}} based on general Indian hotel industry practice and do not replace specific legal advice.</p>
HTML,
            ],
            'privacy' => [
                'title' => 'Privacy Policy',
                'meta_description' => 'How {{hotel_name}} collects, uses and protects your personal data under the Digital Personal Data Protection Act, 2023.',
                'content' => <<<'HTML'
<h2>Privacy Policy</h2>
<p>This Privacy Policy explains how <strong>{{hotel_name}}</strong>, operated by {{legal_name}}, located at {{hotel_address}}, collects, uses, stores, shares and protects your personal data when you visit {{site_url}}, make a booking or stay with us. We handle personal data in accordance with the Digital Personal Data Protection Act, 2023 (DPDP Act) and the Information Technology Act, 2000 with its rules.</p>

<h3>1. Data we collect</h3>
<ul>
<li><strong>Identity and contact data:</strong> your name, email address, phone number, billing address and government photo identity details collected at check-in as required by law.</li>
<li><strong>Booking and stay data:</strong> check-in and check-out dates, room preferences, guest count, booking reference, feedback, reviews and messages you send us.</li>
<li><strong>Payment data:</strong> payment reference, amount and status. Online payments are processed by our payment gateway (Razorpay); card and UPI credentials are handled by the gateway and are not stored on this website.</li>
<li><strong>Technical data:</strong> IP address, browser type, device information, cookies and usage logs collected to keep the website secure and working.</li>
<li><strong>CCTV data:</strong> where CCTV is installed at the Hotel, footage is recorded for the safety and security of guests, staff and property.</li>
</ul>

<h3>2. How we use your data</h3>
<p>We use your personal data to process and confirm bookings, send vouchers and updates, provide accommodation and dining services, process payments and refunds, issue GST invoices, keep statutory registers and comply with legal obligations, prevent fraud, secure our premises and website, reply to enquiries and feedback, improve our services, and send promotional offers only where you have asked for them or permitted by law.</p>

<h3>3. Legal basis and consent</h3>
<p>We process personal data with your consent, to fulfil a booking contract with you, or to meet legal obligations such as guest registration, tax and accounting requirements. Where consent is required, you may withdraw it at any time by writing to {{policy_email}}; withdrawal will not affect processing already completed or processing required by law.</p>

<h3>4. Sharing of data</h3>
<p>We do not sell your personal data. We share it only as needed with: our booking and property management systems; payment gateways and banks; email, SMS and IT service providers; law enforcement, tax and tourism authorities where required by law; and professional advisers. All such parties are required to protect the data and use it only for the agreed purpose. Data may be processed on servers located in or outside India where our service providers operate, subject to applicable law.</p>

<h3>5. Data retention</h3>
<p>We keep booking, invoice and guest register records for as long as required by law, including tax and accounting rules, and for other purposes only for the period needed to fulfil them. Technical logs are kept for a limited security period. Reviews submitted by guests are kept while published or until you ask us to remove them.</p>

<h3>6. Security</h3>
<p>We use reasonable technical and organisational measures, including encryption of sensitive credentials, restricted staff access, secure login and regular backups, to protect personal data against unauthorised access, loss or misuse. No method of storage or transmission over the internet is completely secure; please protect your account password and avoid sharing card details by email.</p>

<h3>7. Your rights as a Data Principal</h3>
<p>Under the DPDP Act, 2023 you may request access to your personal data, correction or updating of inaccurate data, erasure of data no longer needed (subject to legal retention), withdrawal of consent, nomination in case of death or incapacity, and grievance redressal. Send your request to our Grievance Officer below. We will verify your identity and respond within the time required by law.</p>

<h3>8. Children</h3>
<p>Our services are meant for adults. A booking made for a child is made by a parent or legal guardian. We do not knowingly process children's personal data for tracking, advertising or commercial purposes.</p>

<h3>9. Cookies and analytics</h3>
<p>This website uses essential and preference cookies. Please read our <a href="{{site_url}}/cookie">Cookie Policy</a> to see the cookies we use and how to control them.</p>

<h3>10. Grievance Officer and contact</h3>
<p>For privacy questions, data rights requests or complaints, contact:<br>
Grievance Officer, {{legal_name}}<br>
Address: {{hotel_address}}<br>
Phone: {{hotel_phone}}<br>
Email: {{policy_email}}</p>
<p>If you are not satisfied with our response, you may complain to the Data Protection Board of India or use other remedies available under Indian law.</p>

<h3>11. Changes to this policy</h3>
<p>We may update this Privacy Policy from time to time. The updated policy will be posted on this page with the date below. Please review it regularly.</p>

<p>Last updated: {{current_year}}. This Privacy Policy applies to {{hotel_name}}, {{hotel_address}}, {{hotel_city}}, {{hotel_state}}.</p>
HTML,
            ],
            'cookie' => [
                'title' => 'Cookie Policy',
                'meta_description' => 'Cookie Policy of {{hotel_name}}: types of cookies used, their purpose, technical details and how to control them.',
                'content' => <<<'HTML'
<h2>Cookie Policy</h2>
<p>This Cookie Policy explains how <strong>{{hotel_name}}</strong> uses cookies and similar technologies on {{site_url}}. It should be read with our <a href="{{site_url}}/privacy">Privacy Policy</a> and our <a href="{{site_url}}/terms">Terms &amp; Conditions</a>.</p>

<h3>1. What are cookies?</h3>
<p>Cookies are small text files stored on your browser or device by a website. They help a website remember your actions and preferences (such as your login session and theme choice) so you do not have to enter them again each time you visit. We also use local storage, a similar browser technology, to remember display preferences.</p>

<h3>2. Cookies and technologies we use</h3>
<h3>a. Strictly necessary (essential) cookies</h3>
<p>These are required for the website to work and cannot be switched off in our system. They keep your login session secure, prevent cross-site request forgery (CSRF) when you submit a form, remember flash messages and keep your booking flow stable. They are set by our website itself, usually as a session cookie, and expire when you close your browser or after a short period.</p>
<h3>b. Preference and functionality storage</h3>
<p>We remember your choice of light or dark theme and the theme style selected by the Hotel using browser local storage or a preference cookie. This avoids the website flashing or resetting on every page load. If you block these, the website still works but may not remember your theme.</p>
<h3>c. Analytics cookies (optional, only if configured)</h3>
<p>If the Hotel has enabled Google Analytics, Google may set analytics cookies (such as _ga or _gid) to measure visits and page usage in aggregate. These help us understand which pages guests find useful. If analytics is not configured, no analytics cookies are set by us.</p>
<h3>d. Payment gateway cookies</h3>
<p>When you choose to pay online, our payment gateway partner (Razorpay) may set cookies on its checkout page to process the payment securely and prevent fraud. These are controlled by the gateway under its own privacy and cookie policies. This website does not receive or store your card details.</p>
<h3>e. Third-party maps and fonts</h3>
<p>Pages may embed a Google Maps location or load Google Fonts. Google may receive technical data such as your IP address when such content loads, under its own policies. We do not set advertising or tracking cookies ourselves.</p>

<h3>3. Technical details</h3>
<ul>
<li><strong>Cookie types:</strong> first-party session cookie (essential), first-party preference/local storage (theme and UI choices), optional third-party analytics and payment-gateway cookies.</li>
<li><strong>Purpose:</strong> authentication, security (CSRF protection), session management, remembering preferences, aggregate website usage measurement and payment processing.</li>
<li><strong>Retention:</strong> session cookies are deleted when you close the browser; preference storage remains until you clear it; analytics cookies may remain for up to 13 months, depending on provider defaults.</li>
<li><strong>Consent:</strong> strictly necessary cookies do not need consent. Other cookies are used only as permitted by applicable Indian law, including the Information Technology Act, 2000 and the Digital Personal Data Protection Act, 2023. We do not use cookies to sell your data or target third-party advertising.</li>
</ul>

<h3>4. How to control or delete cookies</h3>
<p>Most browsers let you view, block or delete cookies through their settings. You can also browse in private mode or clear site data to remove local storage. Blocking essential cookies may prevent you from signing in, completing a booking or paying online. To opt out of Google Analytics for all websites, you can use Google's opt-out browser add-on.</p>

<h3>5. Changes and contact</h3>
<p>We may update this Cookie Policy when our website or services change. Please check this page for the current version. For questions about cookies or your personal data, contact {{legal_name}}, {{hotel_address}}, phone {{hotel_phone}}, email {{policy_email}}.</p>

<p>Last updated: {{current_year}}. This Cookie Policy applies to {{site_url}} and {{hotel_name}}.</p>
HTML,
            ],
            'booking-policy' => [
                'title' => 'Booking Policy',
                'meta_description' => 'Booking policy of {{hotel_name}}: reservation requests, rates, GST, advance payment, confirmation and check-in rules.',
                'content' => <<<'HTML'
<h2>Booking Policy</h2>
<p>This Booking Policy explains how reservations work at <strong>{{hotel_name}}</strong>, located at {{hotel_address}}, when you book through {{site_url}}.</p>

<h3>1. Reservation requests</h3>
<p>A booking made on this website is a request to reserve a room. Requests may be held provisionally for a limited period and expire automatically if they remain unpaid or unconfirmed after the period shown on your booking. Your booking is confirmed only when the Hotel confirms availability and sends a confirmation with a booking reference. If a room is unavailable, the Hotel will inform you and no confirmed payment is retained.</p>

<h3>2. Rates, occupancy and taxes</h3>
<p>Rates are per room per night in Indian Rupees (INR), for the number of guests shown in the booking. Extra adults or extra beds may attract an additional charge. Applicable GST (CGST, SGST or IGST) and other statutory charges are shown at checkout or on the booking confirmation. GSTIN: {{hotel_gstin}}. Rates may differ during festivals, peak dates and group bookings.</p>

<h3>3. Payment and advance</h3>
<p>Depending on the option selected, you may need to pay a full amount, an advance, or pay at the hotel. The balance for an advance booking is payable at the hotel at check-in unless paid online. Online payments are handled by our payment gateway; a booking is confirmed only after the server verifies the payment and the Hotel system confirms availability.</p>

<h3>4. Check-in and identity requirements</h3>
<p>Check-in starts at {{checkin_time}} and check-out is by {{checkout_time}}. Every adult guest must present a valid original government-issued photo identity document at check-in as required under Indian law. Foreign nationals must carry a valid passport and visa and complete statutory registration formalities, including Form C where applicable. The Hotel may deny check-in if valid identification is not produced or if the guest count exceeds the confirmed occupancy.</p>

<h3>5. Children and extra guests</h3>
<p>Children are welcome when accompanied by a parent or guardian. Please share the correct number of adults and children while booking so the Hotel can arrange a suitable room and extra bed where available. Guests under 18 years are generally not permitted to stay without a parent or legal guardian.</p>

<h3>6. Changes and hotel-side cancellations</h3>
<p>Changes are subject to availability and any rate difference. In rare cases such as overbooking, maintenance issues, safety concerns, force majeure or a clear pricing error, the Hotel may cancel a booking. In such cases, the Hotel will offer alternative accommodation or refund the amount paid as per the Refund Policy.</p>

<h3>7. House rules and prohibited items</h3>
<p>Guests must follow the Hotel's house rules. Smoking is permitted only in designated areas. Alcohol, pets, visitors and events are allowed only as permitted by the Hotel. Illegal substances, weapons and unlawful activity are strictly prohibited, and the Hotel may ask a guest to leave without refund in such cases.</p>

<h3>8. Contact</h3>
<p>For booking help, call {{hotel_phone}} or email {{policy_email}}. You can also use our <a href="{{contact_page}}">contact page</a>.</p>

<p>Last updated: {{current_year}}. This Booking Policy applies to {{hotel_name}} and should be read with our Cancellation Policy, Refund Policy and Terms &amp; Conditions.</p>
HTML,
            ],
            'cancellation' => [
                'title' => 'Cancellation Policy',
                'meta_description' => 'Cancellation policy of {{hotel_name}}: free cancellation windows, charges, no-show rules and how to cancel a booking.',
                'content' => <<<'HTML'
<h2>Cancellation Policy</h2>
<p>This Cancellation Policy explains the charges that apply when you cancel a confirmed booking at <strong>{{hotel_name}}</strong>, {{hotel_address}}.</p>

<h3>1. Standard cancellation timeline</h3>
<ul>
<li><strong>More than 72 hours before check-in:</strong> free cancellation. Any eligible amount paid is refunded as per the Refund Policy.</li>
<li><strong>Within 72 hours before check-in:</strong> one night's room charge (plus applicable GST) is retained and the balance, if any, is refunded.</li>
<li><strong>No-show or same-day cancellation:</strong> one night's room charge (plus applicable GST) is chargeable. The Hotel may release the room after the check-in window.</li>
<li><strong>Early check-out or partial stay:</strong> the Hotel may charge for the unused nights as per the rate booked.</li>
</ul>

<h3>2. Special rates and peak dates</h3>
<p>Certain promotional, festival, group or non-refundable rates may have different cancellation rules. Where a rate has special rules, they are shown at the time of booking and will apply over this standard policy.</p>

<h3>3. How to cancel</h3>
<p>You can cancel by signing in to <strong>My bookings</strong> and choosing the cancel option for your booking, or by contacting the Hotel with your booking reference. Cancellations are recorded with a timestamp and the amount payable is calculated automatically. If you booked through a travel agent or another website, please cancel through that channel.</p>

<h3>4. Cancellations by the Hotel</h3>
<p>If the Hotel cancels a booking because of overbooking, maintenance, safety, force majeure or a clear error, you will be offered a comparable alternative or a full refund of amounts paid. The Hotel is not liable for other costs such as travel or visa charges.</p>

<h3>5. Refund of cancellation charges</h3>
<p>Approved refunds are processed to the original payment method within the timelines stated in our <a href="{{site_url}}/refund">Refund Policy</a>. Payments made at the hotel are refunded by the hotel using the same or an agreed method.</p>

<h3>6. Contact</h3>
<p>For cancellation help, call {{hotel_phone}} or email {{policy_email}}. You can also use our <a href="{{contact_page}}">contact page</a>.</p>

<p>Last updated: {{current_year}}. This Cancellation Policy applies to bookings made directly with {{hotel_name}} through {{site_url}}.</p>
HTML,
            ],
            'refund' => [
                'title' => 'Refund Policy',
                'meta_description' => 'Refund policy of {{hotel_name}}: eligible refunds, original payment method, refund timelines and payment disputes.',
                'content' => <<<'HTML'
<h2>Refund Policy</h2>
<p>This Refund Policy explains how refunds are processed by <strong>{{hotel_name}}</strong>, operated by {{legal_name}}, {{hotel_address}}.</p>

<h3>1. Eligible refunds</h3>
<p>Refunds may arise from a cancellation within the free cancellation window, cancellation by the Hotel, a failed or duplicate online payment, or an incorrect charge. The amount refundable is calculated under our <a href="{{site_url}}/cancellation">Cancellation Policy</a> and your booking confirmation.</p>

<h3>2. Mode of refund</h3>
<p>Refunds are returned to the original payment method wherever possible. Online payments are refunded through our payment gateway (Razorpay) to the same card, UPI ID or bank account used for payment. Payments made at the Hotel are refunded by the Hotel directly using the same or an agreed method. The Hotel never asks for your card PIN, CVV, OTP or net-banking password to process a refund.</p>

<h3>3. Refund timelines</h3>
<p>Once a refund is approved, we initiate it within 2 working days. The gateway or bank usually credits the amount within 5 to 7 working days, though UPI and wallet refunds may be faster and card refunds may take up to 10 working days depending on your bank. Any reverse charges by the bank are outside the Hotel's control. Non-refundable gateway charges, where disclosed at booking, are not refunded.</p>

<h3>4. Failed payments</h3>
<p>If money is debited but the booking is not confirmed, the amount is usually reversed automatically by the bank or gateway within 5 to 7 working days. If it is not, contact the Hotel with your payment reference and transaction ID so we can reconcile it with the gateway and process a manual refund where due.</p>

<h3>5. Disputes and chargebacks</h3>
<p>Please contact the Hotel before raising a chargeback or dispute with your bank so we can resolve the issue quickly. We will share payment and booking records with the gateway and bank to verify the transaction.</p>

<h3>6. GST invoices and refunds</h3>
<p>Refunds are recorded against the original invoice and a credit note is issued where required under GST law. GST already paid is refunded only to the extent permitted by law and the booking terms.</p>

<h3>7. Contact for refunds</h3>
<p>For refund status or queries, call {{hotel_phone}} or email {{policy_email}} with your booking reference and payment reference. You can also reach us through our <a href="{{contact_page}}">contact page</a>.</p>

<p>Last updated: {{current_year}}. This Refund Policy applies to all payments made to {{hotel_name}} through {{site_url}} or at the Hotel.</p>
HTML,
            ],
            'payment-policy' => [
                'title' => 'Payment Policy',
                'meta_description' => 'Payment policy of {{hotel_name}}: online payments via payment gateway, INR, GST invoices, security and pay-at-hotel rules.',
                'content' => <<<'HTML'
<h2>Payment Policy</h2>
<p>This Payment Policy explains how payments are accepted by <strong>{{hotel_name}}</strong>, operated by {{legal_name}}, {{hotel_address}}.</p>

<h3>1. Currency and accepted methods</h3>
<p>All amounts on {{site_url}} are shown in Indian Rupees (INR). Online payments are accepted through our payment gateway partner, Razorpay, using the methods it supports, such as UPI, debit cards, credit cards, net banking and wallets. Cash and cards are accepted at the Hotel front desk subject to availability and limits.</p>

<h3>2. Payment gateway security</h3>
<p>Online payment pages are hosted by the payment gateway, which is compliant with applicable security standards. This website never stores your card number, CVV, UPI PIN or net-banking credentials. Payment success is confirmed only after server-side signature verification and confirmation from the Hotel system.</p>

<h3>3. Advance and pay-at-hotel bookings</h3>
<p>Depending on the option shown at booking, you may pay the full amount, an advance or pay at the Hotel. For advance bookings, the balance is payable at the Hotel at check-in unless paid online. A booking is confirmed only after the Hotel confirms availability and sends a confirmation.</p>

<h3>4. Taxes and invoices</h3>
<p>Applicable GST (CGST, SGST or IGST as applicable) is charged as shown at checkout or on the booking confirmation. GSTIN: {{hotel_gstin}}. A tax invoice or receipt is issued by the Hotel for your stay and payments. If you need a business invoice with your GSTIN, share your details at check-in or with the front desk.</p>

<h3>5. Failed payments and refunds</h3>
<p>If a payment fails but money is debited, it is usually reversed by your bank or the gateway within 5 to 7 working days. If the amount is not reversed, contact the Hotel with the payment reference. Refunds for cancellations are processed under our <a href="{{site_url}}/refund">Refund Policy</a>.</p>

<h3>6. Chargebacks and disputes</h3>
<p>If you dispute a payment with your bank, we will share the booking and payment records with the gateway and bank. Please contact the Hotel first so we can resolve the issue.</p>

<h3>7. Contact</h3>
<p>For payment questions, call {{hotel_phone}} or email {{policy_email}}. You can also use our <a href="{{contact_page}}">contact page</a>.</p>

<p>Last updated: {{current_year}}. This Payment Policy applies to {{hotel_name}} and should be read with our Booking Policy and Refund Policy.</p>
HTML,
            ],
        ];
    }
}
