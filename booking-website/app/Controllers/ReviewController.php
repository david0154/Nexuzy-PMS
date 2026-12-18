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
use App\Core\Validator;
use App\Services\GoogleReviewsService;

final class ReviewController extends Controller
{
    public function index(Request $request): Response
    {
        $reviews = DB::fetchAll(
            "SELECT guest_name, guest_location, rating, title, message, created_at
             FROM guest_reviews WHERE status = 'approved' ORDER BY id DESC LIMIT 50"
        );
        $googleReviews = null;
        try {
            $googleReviews = GoogleReviewsService::reviews(5);
            if (empty($googleReviews['ok'])) {
                $googleReviews = null;
            }
        } catch (\Throwable $e) {
            $googleReviews = null;
        }
        $hotel = App::hotel();
        $metaDescription = 'Read guest reviews and Google reviews, and share your stay experience at ' . $hotel['name'] . (trim((string) ($hotel['city'] ?? '')) !== '' ? ', ' . $hotel['city'] : '') . '.';
        return $this->view('content/reviews', [
            'title' => 'Guest reviews — ' . $hotel['name'],
            'metaDescription' => $metaDescription,
            'canonical' => url('reviews'),
            'reviews' => $reviews,
            'googleReviews' => $googleReviews,
            'bodyClass' => 'page-reviews',
        ]);
    }

    public function store(Request $request): Response
    {
        $key = 'review:' . $request->ip();
        if (RateLimit::tooManyAttempts($key, 5, 3600)) {
            Session::flash('error', 'Too many review submissions. Please try again later.');
            return Response::redirect('/reviews');
        }

        $validator = Validator::make($request->all(), [
            'guest_name' => 'required|min:2|max:120',
            'guest_email' => 'required|email|max:190',
            'rating' => 'required|integer|min:1|max:5',
            'title' => 'nullable|max:160',
            'message' => 'required|min:10|max:2000',
        ]);
        if ($validator->fails()) {
            Session::setOld($request->all());
            Session::flash('error', $validator->firstError() ?? 'Please check the review form.');
            return Response::redirect('/reviews');
        }

        $reference = trim((string) $request->input('booking_reference', ''));
        $bookingId = null;
        if ($reference !== '') {
            $bookingId = DB::value(
                'SELECT id FROM bookings WHERE (request_reference = ? OR booking_number = ?) AND LOWER(guest_email) = ? LIMIT 1',
                [$reference, $reference, strtolower(trim((string) $request->input('guest_email')))]
            );
        }

        DB::insert('guest_reviews', [
            'booking_id' => $bookingId ? (int) $bookingId : null,
            'guest_name' => mb_substr(trim((string) $request->input('guest_name')), 0, 120),
            'guest_location' => mb_substr(trim((string) $request->input('guest_location', '')), 0, 120) ?: null,
            'guest_email' => mb_substr(strtolower(trim((string) $request->input('guest_email'))), 0, 190),
            'rating' => max(1, min(5, (int) $request->input('rating', 5))),
            'title' => mb_substr(trim((string) $request->input('title', '')), 0, 160) ?: null,
            'message' => mb_substr(trim((string) $request->input('message')), 0, 2000),
            'status' => 'pending',
        ]);
        Logger::activity('review.submitted', 'guest_review', null, ['reference' => $reference]);
        Session::clearOld();
        Session::flash('success', 'Thank you for your review. The hotel will publish it after checking.');
        return Response::redirect('/reviews');
    }
}
