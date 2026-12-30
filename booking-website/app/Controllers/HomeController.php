<?php

declare(strict_types=1);

namespace App\Controllers;

use App\Core\App;
use App\Core\DB;
use App\Core\Request;
use App\Core\Response;
use App\Core\Settings;
use App\Services\AvailabilityService;
use App\Services\GoogleReviewsService;
use App\Services\PricingService;

final class HomeController extends Controller
{
    public function index(Request $request): Response
    {
        $checkIn = $this->validDate((string) $request->query('check_in', '')) ?: (new \DateTimeImmutable('+1 day', App::timezone()))->format('Y-m-d');
        $checkOut = $this->validDate((string) $request->query('check_out', '')) ?: (new \DateTimeImmutable('+3 days', App::timezone()))->format('Y-m-d');
        if ($checkOut <= $checkIn) {
            $checkOut = (new \DateTimeImmutable($checkIn))->modify('+2 days')->format('Y-m-d');
        }

        $roomTypes = DB::fetchAll(
            'SELECT rt.* FROM room_types rt
             WHERE rt.is_active = 1
               AND (rt.pms_room_type_id IS NULL OR rt.id = (
                   SELECT MIN(duplicate.id) FROM room_types duplicate
                   WHERE duplicate.is_active = 1 AND duplicate.pms_room_type_id = rt.pms_room_type_id
               ))
             ORDER BY rt.is_featured DESC, rt.sort_order ASC, rt.base_rate ASC LIMIT 6'
        );
        $homePriceMode = (string) Settings::get('home_price_mode', 'both');
        if (!in_array($homePriceMode, ['both', 'ac', 'non_ac'], true)) {
            $homePriceMode = 'both';
        }
        $rooms = [];
        foreach ($roomTypes as $roomType) {
            $adults = max(1, (int) ($roomType['adult_capacity'] ?? 2));
            $roomType['media'] = AvailabilityService::media((int) $roomType['id']);
            $roomType['amenity_list'] = AvailabilityService::amenities($roomType);
            $roomType['from_price'] = PricingService::fromPrice($roomType);
            $acInfo = AvailabilityService::acInfo($roomType);
            $acQuotes = [];
            foreach (($acInfo['options'] ?: ['ac']) as $option) {
                $acQuotes[$option] = PricingService::quote($roomType, $checkIn, $checkOut, 1, $adults, 0, null, $option);
            }
            $roomType['ac_quotes'] = $acQuotes;
            $roomType['quote'] = $acQuotes[$acInfo['options'][0] ?? 'ac'] ?? PricingService::quote($roomType, $checkIn, $checkOut, 1, $adults, 0);
            $roomType['availability'] = AvailabilityService::forRoomType((int) $roomType['id'], $checkIn, $checkOut);
            $roomType['accent'] = AvailabilityService::accent((int) $roomType['id']);
            $rooms[] = $roomType;
        }

        $gallery = DB::fetchAll('SELECT * FROM galleries WHERE is_active = 1 ORDER BY sort_order ASC, id ASC LIMIT 6');
        $amenities = DB::fetchAll('SELECT * FROM amenities WHERE is_active = 1 ORDER BY sort_order ASC, id ASC');
        $testimonials = DB::fetchAll('SELECT * FROM testimonials WHERE is_active = 1 ORDER BY sort_order ASC, id ASC LIMIT 6');
        $googleReviews = null;
        if (Settings::bool('show_reviews_home', true)) {
            $reviewCards = [];
            try {
                $googleReviews = GoogleReviewsService::reviews(5);
                if (!empty($googleReviews['ok'])) {
                    foreach ((array) $googleReviews['reviews'] as $googleReview) {
                        $reviewCards[] = [
                            'guest_name' => (string) ($googleReview['author'] ?? 'Google user'),
                            'guest_location' => (string) (($googleReview['relative_time'] ?? '') !== '' ? $googleReview['relative_time'] : 'Google review'),
                            'rating' => (int) ($googleReview['rating'] ?? 5),
                            'body' => (string) (($googleReview['text'] ?? '') !== '' ? $googleReview['text'] : 'Rated ' . (int) ($googleReview['rating'] ?? 5) . ' out of 5 on Google'),
                            'source' => 'Google',
                        ];
                    }
                }
            } catch (\Throwable $e) {
                $googleReviews = null;
            }
            if (!$googleReviews || empty($googleReviews['ok'])) {
                $googleReviews = null;
            }
            try {
                $guestReviews = DB::fetchAll("SELECT * FROM guest_reviews WHERE status = 'approved' ORDER BY id DESC LIMIT 6");
                foreach ($guestReviews as $review) {
                    $ratingValue = $review['rating'] !== null && $review['rating'] !== '' ? (int) $review['rating'] : null;
                    $reviewCards[] = [
                        'guest_name' => (string) $review['guest_name'],
                        'guest_location' => (string) ($review['guest_location'] ?? ''),
                        'rating' => $ratingValue,
                        'title' => (string) ($review['title'] ?? ''),
                        'body' => (string) $review['message'],
                        'photo_path' => !empty($review['photo_path']) ? (string) $review['photo_path'] : null,
                    ];
                }
            } catch (\Throwable $e) {
                // Older database before the review migration: keep built-in testimonials.
            }
            $testimonials = array_slice(array_merge($reviewCards, $testimonials), 0, 6);
        }
        $today = gmdate('Y-m-d');
        $offers = [];
        try {
            $offers = DB::fetchAll(
                'SELECT * FROM coupons WHERE is_active = 1 AND show_on_website = 1
                 AND (valid_from IS NULL OR valid_from <= ?) AND (valid_to IS NULL OR valid_to >= ?)
                 ORDER BY id DESC LIMIT 6',
                [$today, $today]
            );
        } catch (\Throwable $e) {
            $offers = [];
        }
        $faqs = DB::fetchAll('SELECT * FROM faqs WHERE is_active = 1 ORDER BY sort_order ASC, id ASC LIMIT 5');
        $restaurantPage = DB::fetch('SELECT * FROM pages WHERE slug = ? AND is_published = 1', ['restaurant']);

        $hotel = App::hotel();
        $city = trim((string) ($hotel['city'] ?? ''));
        $defaultTitle = $hotel['name'] . ' — Book Rooms Direct' . ($city !== '' ? ' in ' . $city : '');
        $defaultDescription = trim((string) ($hotel['tagline'] ?? ''));
        if ($defaultDescription === '') {
            $defaultDescription = trim((string) ($hotel['description'] ?? ''));
        }
        if ($defaultDescription === '') {
            $defaultDescription = 'Book rooms directly at ' . $hotel['name'] . ($city !== '' ? ' in ' . $city : '') . ' for the best available rate, confirmed stay and direct hotel support.';
        }
        $defaultDescription = mb_substr($defaultDescription, 0, 160);
        return $this->view('home/index', [
            'title' => (string) (Settings::get('seo_title', '') ?: $defaultTitle),
            'metaDescription' => (string) (Settings::get('seo_description', '') ?: $defaultDescription),
            'googleReviews' => $googleReviews,
            'canonical' => url('/'),
            'checkIn' => $checkIn,
            'checkOut' => $checkOut,
            'homePriceMode' => $homePriceMode,
            'rooms' => $rooms,
            'gallery' => $gallery,
            'amenities' => $amenities,
            'testimonials' => $testimonials,
            'offers' => $offers,
            'faqs' => $faqs,
            'restaurant' => $restaurantPage,
            'pmsOnline' => AvailabilityService::pmsOnline(),
            'bodyClass' => 'page-home',
        ]);
    }

    private function validDate(string $value): ?string
    {
        if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $value) && strtotime($value)) {
            return $value;
        }
        return null;
    }
}
