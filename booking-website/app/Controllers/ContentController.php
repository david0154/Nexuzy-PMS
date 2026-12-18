<?php

declare(strict_types=1);

namespace App\Controllers;

use App\Core\App;
use App\Core\DB;
use App\Core\Logger;
use App\Core\RateLimit;
use App\Core\Request;
use App\Core\Response;
use App\Core\Session;
use App\Core\Settings;
use App\Core\Validator;
use App\Services\MailService;
use App\Services\PolicyService;
use App\Services\SupportInbox;

final class ContentController extends Controller
{
    public function page(Request $request, string $slug): Response
    {
        $page = DB::fetch('SELECT * FROM pages WHERE slug = ? AND is_published = 1', [$slug]);
        if (!$page && PolicyService::isPolicy($slug)) {
            // Existing installations may be missing a legal page: build the
            // Indian-law default for this hotel on first request.
            try {
                PolicyService::ensureDefaults(false);
                $page = DB::fetch('SELECT * FROM pages WHERE slug = ? AND is_published = 1', [$slug]);
            } catch (\Throwable $e) {
                $page = null;
            }
        }
        if (!$page) {
            return $this->view('errors/404', ['title' => 'Page not found', 'metaDescription' => ''], 404);
        }
        $hotel = App::hotel();
        $page['title'] = PolicyService::render((string) $page['title'], $hotel);
        $page['content'] = PolicyService::render((string) ($page['content'] ?? ''), $hotel);
        $metaDescription = PolicyService::render((string) ($page['meta_description'] ?? ''), $hotel);
        if ($metaDescription === '') {
            $plain = trim((string) preg_replace('/\s+/', ' ', strip_tags((string) $page['content'])));
            $metaDescription = mb_substr($plain, 0, 160);
        }
        $page['meta_description'] = $metaDescription;
        $pageTitle = PolicyService::render((string) ($page['meta_title'] ?: $page['title']), $hotel);
        return $this->view('content/page', [
            'title' => $pageTitle,
            'metaDescription' => $metaDescription,
            'canonical' => url($page['slug']),
            'page' => $page,
            'bodyClass' => 'page-legal',
        ]);
    }

    public function gallery(Request $request): Response
    {
        $images = DB::fetchAll('SELECT * FROM galleries WHERE is_active = 1 ORDER BY sort_order ASC, id ASC');
        $categories = [];
        foreach ($images as $image) {
            $categories[$image['category']][] = $image;
        }
        return $this->view('content/gallery', [
            'title' => 'Gallery — ' . App::hotel()['name'],
            'metaDescription' => 'Photographs of ' . App::hotel()['name'] . ', its rooms, restaurant and grounds.',
            'canonical' => url('gallery'),
            'images' => $images,
            'categories' => $categories,
            'bodyClass' => 'page-gallery',
        ]);
    }

    public function facilities(Request $request): Response
    {
        $amenities = DB::fetchAll('SELECT * FROM amenities WHERE is_active = 1 ORDER BY sort_order ASC, id ASC');
        $page = DB::fetch('SELECT * FROM pages WHERE slug = ? AND is_published = 1', ['facilities']);
        return $this->view('content/facilities', [
            'title' => 'Facilities — ' . App::hotel()['name'],
            'metaDescription' => 'Facilities and amenities at ' . App::hotel()['name'] . '.',
            'canonical' => url('facilities'),
            'amenities' => $amenities,
            'page' => $page,
            'bodyClass' => 'page-facilities',
        ]);
    }

    public function restaurant(Request $request): Response
    {
        $page = DB::fetch('SELECT * FROM pages WHERE slug = ? AND is_published = 1', ['restaurant']);
        $images = DB::fetchAll("SELECT * FROM galleries WHERE is_active = 1 AND category = 'dining' ORDER BY sort_order ASC");
        return $this->view('content/restaurant', [
            'title' => 'Restaurant — ' . App::hotel()['name'],
            'metaDescription' => 'Dining at ' . App::hotel()['name'] . '.',
            'canonical' => url('restaurant'),
            'page' => $page,
            'images' => $images,
            'bodyClass' => 'page-restaurant',
        ]);
    }

    public function about(Request $request): Response
    {
        $page = DB::fetch('SELECT * FROM pages WHERE slug = ? AND is_published = 1', ['about']);
        $aboutMeta = trim((string) ($page['meta_description'] ?? ''));
        if ($aboutMeta === '') {
            $hotel = App::hotel();
            $aboutMeta = 'About ' . $hotel['name'] . ' in ' . ($hotel['city'] ?? 'India') . '. ' . (string) ($hotel['tagline'] ?? '');
        }
        return $this->view('content/about', [
            'title' => 'About — ' . App::hotel()['name'],
            'metaDescription' => $aboutMeta,
            'canonical' => url('about'),
            'page' => $page,
            'bodyClass' => 'page-about',
        ]);
    }

    public function faq(Request $request): Response
    {
        $faqs = DB::fetchAll('SELECT * FROM faqs WHERE is_active = 1 ORDER BY sort_order ASC, id ASC');
        return $this->view('content/faq', [
            'title' => 'Frequently asked questions — ' . App::hotel()['name'],
            'metaDescription' => 'Answers to common questions about booking and staying at ' . App::hotel()['name'] . '.',
            'canonical' => url('faq'),
            'faqs' => $faqs,
            'bodyClass' => 'page-faq',
        ]);
    }

    public function contact(Request $request): Response
    {
        return $this->view('content/contact', [
            'title' => 'Contact — ' . App::hotel()['name'],
            'metaDescription' => 'Contact ' . App::hotel()['name'] . '.',
            'canonical' => url('contact'),
            'bodyClass' => 'page-contact',
        ]);
    }

    public function sendContact(Request $request): Response
    {
        $key = 'contact:' . $request->ip();
        if (RateLimit::tooManyAttempts($key, 5, 1800)) {
            Session::flash('error', 'Too many messages. Please try again later.');
            return Response::redirect('/contact');
        }
        $validator = Validator::make($request->all(), [
            'name' => 'required|min:2|max:160',
            'email' => 'required|email|max:190',
            'message' => 'required|min:10|max:4000',
        ]);
        if ($validator->fails()) {
            Session::setOld($request->all());
            Session::flash('error', $validator->firstError() ?? 'Please check the form.');
            return Response::redirect('/contact');
        }

        $to = (string) Settings::get('hotel_email', App::hotel()['email'] ?? '');
        if ($to === '') {
            $to = (string) Settings::get('admin_notification_email', '');
        }
        $name = (string) $request->input('name');
        $email = (string) $request->input('email');
        $message = (string) $request->input('message');
        $subject = trim((string) $request->input('subject', ''));

        // Keep the enquiry in the database first: staff read and answer it in
        // Admin → Guest messages even when the mailbox is not reachable.
        SupportInbox::store([
            'name' => mb_substr($name, 0, 160),
            'email' => mb_substr($email, 0, 190),
            'phone' => ($phone = trim((string) $request->input('phone', ''))) !== '' ? mb_substr($phone, 0, 40) : null,
            'subject' => $subject !== '' ? mb_substr($subject, 0, 190) : 'Website enquiry',
            'message' => mb_substr($message, 0, 4000),
            'status' => 'new',
            'ip' => mb_substr((string) $request->ip(), 0, 45),
        ]);

        if ($to !== '' && filter_var($to, FILTER_VALIDATE_EMAIL)) {
            MailService::queue('contact_message', $to, [
                'reference' => $subject !== '' ? $subject : 'Website enquiry',
                'name' => $name,
                'email' => $email,
                'message' => mb_substr($message, 0, 2000),
            ]);
        }
        Logger::info('Contact message received', [
            'email' => (string) $request->input('email'),
            'length' => strlen((string) $request->input('message')),
        ]);
        // Store the message as an activity entry so it is never lost if SMTP is
        // down; staff can read it in the logs screen.
        Logger::activity('contact.message', 'contact', null, [
            'name' => (string) $request->input('name'),
            'email' => (string) $request->input('email'),
            'message' => mb_substr((string) $request->input('message'), 0, 2000),
        ]);
        Session::clearOld();
        Session::flash('success', 'Thank you — your message has reached the front desk.');
        return Response::redirect('/contact');
    }

    public function feedback(Request $request): Response
    {
        $key = 'feedback:' . $request->ip();
        if (RateLimit::tooManyAttempts($key, 5, 1800)) {
            Session::flash('error', 'Too many feedback submissions. Please try again later.');
            return Response::redirect('/contact#feedback');
        }
        $validator = Validator::make($request->all(), [
            'name' => 'required|min:2|max:160',
            'email' => 'required|email|max:190',
            'message' => 'required|min:5|max:3000',
        ]);
        if ($validator->fails()) {
            Session::setOld($request->all());
            Session::flash('error', $validator->firstError() ?? 'Please check the feedback form.');
            return Response::redirect('/contact#feedback');
        }
        $category = trim((string) $request->input('category', 'Feedback'));
        $category = in_array($category, ['Feedback', 'Complaint', 'Suggestion', 'Appreciation'], true) ? $category : 'Feedback';
        $reference = mb_substr(trim((string) $request->input('booking_reference', '')), 0, 80);
        $message = trim((string) $request->input('message'));
        if ($reference !== '') {
            $message = 'Booking reference: ' . $reference . "\n\n" . $message;
        }
        SupportInbox::store([
            'name' => mb_substr(trim((string) $request->input('name')), 0, 160),
            'email' => mb_substr(trim((string) $request->input('email')), 0, 190),
            'phone' => ($phone = trim((string) $request->input('phone', ''))) !== '' ? mb_substr($phone, 0, 40) : null,
            'subject' => 'Guest ' . strtolower($category),
            'message' => mb_substr($message, 0, 3000),
            'status' => 'new',
            'ip' => mb_substr((string) $request->ip(), 0, 45),
        ]);
        Logger::activity('guest.feedback', 'feedback', null, ['category' => $category]);
        Session::clearOld();
        Session::flash('success', 'Thank you for your ' . strtolower($category) . '. The hotel team will review it.');
        return Response::redirect('/contact#feedback');
    }

    public function sitemap(Request $request): Response
    {
        $urls = [
            ['loc' => url('/'), 'priority' => '1.0', 'changefreq' => 'daily'],
            ['loc' => url('rooms'), 'priority' => '0.9', 'changefreq' => 'daily'],
            ['loc' => url('gallery'), 'priority' => '0.7', 'changefreq' => 'weekly'],
            ['loc' => url('facilities'), 'priority' => '0.6', 'changefreq' => 'monthly'],
            ['loc' => url('restaurant'), 'priority' => '0.6', 'changefreq' => 'monthly'],
            ['loc' => url('about'), 'priority' => '0.6', 'changefreq' => 'monthly'],
            ['loc' => url('reviews'), 'priority' => '0.7', 'changefreq' => 'weekly'],
            ['loc' => url('faq'), 'priority' => '0.5', 'changefreq' => 'monthly'],
            ['loc' => url('contact'), 'priority' => '0.6', 'changefreq' => 'monthly'],
        ];
        $roomTypes = DB::fetchAll(
            'SELECT rt.slug FROM room_types rt
             WHERE rt.is_active = 1
               AND (rt.pms_room_type_id IS NULL OR rt.id = (
                   SELECT MIN(duplicate.id) FROM room_types duplicate
                   WHERE duplicate.is_active = 1 AND duplicate.pms_room_type_id = rt.pms_room_type_id
               ))'
        );
        foreach ($roomTypes as $room) {
            $urls[] = ['loc' => url('rooms/' . $room['slug']), 'priority' => '0.8', 'changefreq' => 'weekly'];
        }
        $pages = DB::fetchAll('SELECT slug, updated_at, is_system FROM pages WHERE is_published = 1 ORDER BY sort_order ASC, id ASC');
        foreach ($pages as $page) {
            $isPolicy = PolicyService::isPolicy((string) $page['slug']);
            $urls[] = [
                'loc' => url($page['slug']),
                'priority' => $isPolicy ? '0.3' : '0.5',
                'changefreq' => $isPolicy ? 'yearly' : 'monthly',
                'lastmod' => !empty($page['updated_at']) ? gmdate('Y-m-d', strtotime((string) $page['updated_at'] . ' UTC')) : null,
            ];
        }

        $xml = '<?xml version="1.0" encoding="UTF-8"?>' . "\n";
        $xml .= '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' . "\n";
        foreach ($urls as $url) {
            $xml .= '  <url><loc>' . htmlspecialchars($url['loc'], ENT_XML1) . '</loc>';
            if (!empty($url['lastmod'])) {
                $xml .= '<lastmod>' . htmlspecialchars((string) $url['lastmod'], ENT_XML1) . '</lastmod>';
            }
            $xml .= '<changefreq>' . htmlspecialchars((string) ($url['changefreq'] ?? 'weekly'), ENT_XML1) . '</changefreq>';
            $xml .= '<priority>' . htmlspecialchars((string) $url['priority'], ENT_XML1) . '</priority></url>' . "\n";
        }
        $xml .= '</urlset>';
        return new Response($xml, 200, ['Content-Type' => 'application/xml; charset=UTF-8']);
    }

    public function robots(Request $request): Response
    {
        $lines = [
            'User-agent: *',
            'Disallow: /admin',
            'Disallow: /install',
            'Disallow: /booking/',
            'Disallow: /documents/',
            'Disallow: /pay/',
            'Disallow: /my-bookings',
            'Disallow: /track',
            'Disallow: /login',
            'Disallow: /register',
            'Disallow: /forgot-password',
            'Disallow: /reset-password',
            'Disallow: /verify-email',
            'Disallow: /auth/',
            'Allow: /',
            '',
            'Sitemap: ' . url('sitemap.xml'),
        ];
        return new Response(implode("\n", $lines), 200, ['Content-Type' => 'text/plain; charset=UTF-8']);
    }
}
