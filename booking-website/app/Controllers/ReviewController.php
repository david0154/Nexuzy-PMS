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
use App\Services\ReviewQrService;
use App\Services\UploadService;

final class ReviewController extends Controller
{
    public function index(Request $request): Response
    {
        $reviews = DB::fetchAll(
            "SELECT guest_name, guest_location, rating, title, message, source, photo_path, created_at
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

        // A review QR from the connected PMS opens this page with ?qr=TOKEN.
        // The token is valid only when its hotel name and email match this site.
        $qrRequested = (string) $request->query('qr', '');
        $qr = null;
        try {
            $qr = $qrRequested !== '' ? ReviewQrService::findActive($qrRequested) : null;
        } catch (\Throwable $e) {
            $qr = null;
        }
        $qrInvalid = $qrRequested !== '' && $qr === null;
        if ($qrInvalid) {
            Session::flash('error', 'This review QR is no longer active. Scan the current review poster at the hotel or use the review form below.');
        }

        $hotel = App::hotel();
        $metaDescription = 'Read guest reviews and Google reviews, and share your stay experience at ' . $hotel['name'] . (trim((string) ($hotel['city'] ?? '')) !== '' ? ', ' . $hotel['city'] : '') . '.';
        return $this->view('content/reviews', [
            'title' => 'Guest reviews — ' . $hotel['name'],
            'metaDescription' => $metaDescription,
            'canonical' => url('reviews'),
            'reviews' => $reviews,
            'googleReviews' => $googleReviews,
            'qr' => $qr,
            'qrToken' => $qr ? trim($qrRequested) : null,
            'qrInvalid' => $qrInvalid,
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

        $postedToken = trim((string) $request->input('qr_token', ''));
        $qrRow = null;
        if ($postedToken !== '') {
            try {
                $qrRow = ReviewQrService::findActive($postedToken);
            } catch (\Throwable $e) {
                $qrRow = null;
            }
            if ($qrRow === null) {
                Session::setOld($request->all());
                Session::flash('error', 'This review QR is no longer active. Scan the current review poster at the hotel and try again.');
                return Response::redirect('/reviews?qr=' . rawurlencode($postedToken) . '#write-review');
            }
        }
        $redirectBase = $qrRow !== null ? '/reviews?qr=' . rawurlencode($postedToken) : '/reviews';

        $validator = Validator::make($request->all(), [
            'guest_name' => 'required|min:2|max:120',
            'guest_email' => 'nullable|email|max:190',
            'rating' => 'nullable|integer|min:1|max:5',
            'title' => 'nullable|max:160',
            'guest_location' => 'nullable|max:120',
            'booking_reference' => 'nullable|max:80',
            'message' => 'required|min:5|max:2000',
        ]);
        if ($validator->fails()) {
            Session::setOld($request->all());
            Session::flash('error', $validator->firstError() ?? 'Please check the review form.');
            return Response::redirect($redirectBase . '#write-review');
        }

        // Optional guest photo. Validate and save it only after the text fields
        // pass, so a failed form never leaves an unused image on the server.
        $photoPath = null;
        $rawPhoto = $_FILES['photo'] ?? null;
        if (is_array($rawPhoto) && ($rawPhoto['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_NO_FILE) {
            if (($rawPhoto['error'] ?? UPLOAD_ERR_OK) !== UPLOAD_ERR_OK) {
                Session::setOld($request->all());
                Session::flash('error', 'The photo upload did not finish. Choose a smaller JPG, PNG or WebP image and try again.');
                return Response::redirect($redirectBase . '#write-review');
            }
            $file = $request->file('photo');
            if ($file) {
                $upload = UploadService::image($file, 'reviews', 4194304);
                if (empty($upload['ok'])) {
                    Session::setOld($request->all());
                    Session::flash('error', 'Photo: ' . (string) ($upload['error'] ?? 'The image could not be uploaded.'));
                    return Response::redirect($redirectBase . '#write-review');
                }
                $photoPath = (string) $upload['path'];
            }
        }

        $email = strtolower(trim((string) $request->input('guest_email', '')));
        $reference = trim((string) $request->input('booking_reference', ''));
        $bookingId = null;
        if ($reference !== '' && $email !== '') {
            $bookingId = DB::value(
                'SELECT id FROM bookings WHERE (request_reference = ? OR booking_number = ?) AND LOWER(guest_email) = ? LIMIT 1',
                [$reference, $reference, $email]
            );
        }

        $ratedRaw = trim((string) $request->input('rating', ''));
        $rating = $ratedRaw === '' ? null : max(1, min(5, (int) $ratedRaw));
        $verifiedByQr = $qrRow !== null;
        $verifiedByBooking = $bookingId !== null;
        $source = $verifiedByQr ? 'pms_qr' : ($verifiedByBooking ? 'website_booking' : 'website');
        // Verified website bookings and valid PMS review QR scans publish
        // straight away. Unverified public form entries wait for hotel approval.
        $status = ($verifiedByQr || $verifiedByBooking) ? 'approved' : 'pending';

        $reviewId = DB::insert('guest_reviews', [
            'booking_id' => $bookingId ? (int) $bookingId : null,
            'source' => $source,
            'guest_name' => mb_substr(trim((string) $request->input('guest_name')), 0, 120),
            'guest_location' => mb_substr(trim((string) $request->input('guest_location', '')), 0, 120) ?: null,
            'guest_email' => $email !== '' ? mb_substr($email, 0, 190) : null,
            'rating' => $rating,
            'title' => mb_substr(trim((string) $request->input('title', '')), 0, 160) ?: null,
            'message' => mb_substr(trim((string) $request->input('message')), 0, 2000),
            'photo_path' => $photoPath,
            'qr_token' => $verifiedByQr ? $postedToken : null,
            'status' => $status,
        ]);
        ReviewQrService::queueReview((int) $reviewId);
        Logger::activity('review.submitted', 'guest_review', (int) $reviewId, [
            'reference' => $reference,
            'source' => $source,
            'auto_published' => $status === 'approved',
        ]);
        Session::clearOld();
        Session::flash('success', $status === 'approved'
            ? 'Thank you for your review. It is now published on the website.'
            : 'Thank you for your review. The hotel will publish it after checking.');
        return Response::redirect($redirectBase . ($status === 'approved' ? '#guest-reviews' : '#write-review'));
    }
}
