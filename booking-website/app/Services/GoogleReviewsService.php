<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\Crypto;
use App\Core\Settings;

/**
 * Fetches the hotel's Google Maps reviews through the official Google Places
 * API (New) and caches them locally so public pages stay fast.
 *
 * Google Places API returns up to five reviews per place. The service never
 * scrapes Google Maps.
 */
final class GoogleReviewsService
{
    private const CACHE_TTL = 21600;      // 6 hours for a successful response.
    private const FAILURE_TTL = 1800;     // 30 minutes for a failed request.
    private const API_BASE = 'https://places.googleapis.com/v1/places/';

    public static function placeId(): string
    {
        return trim((string) Settings::get('google_place_id', ''));
    }

    public static function apiKey(): string
    {
        $stored = (string) Settings::get('google_places_api_key', '');
        if ($stored === '') {
            return '';
        }
        $decrypted = Crypto::decrypt($stored);
        return $decrypted !== null ? $decrypted : '';
    }

    public static function apiKeyIsStored(): bool
    {
        return trim((string) Settings::get('google_places_api_key', '')) !== '';
    }

    public static function configured(): bool
    {
        return self::placeId() !== '' && self::apiKeyIsStored();
    }

    public static function enabled(): bool
    {
        return self::configured() && Settings::bool('google_reviews_enabled', true);
    }

    public static function cachePath(): string
    {
        return dirname(__DIR__, 2) . '/storage/cache/google-reviews.json';
    }

    /**
     * Read the cached payload without making a network request.
     *
     * @return array<string, mixed>|null
     */
    public static function cached(): ?array
    {
        $path = self::cachePath();
        if (!is_file($path)) {
            return null;
        }
        $raw = @file_get_contents($path);
        if ($raw === false || $raw === '') {
            return null;
        }
        $decoded = json_decode($raw, true);
        return is_array($decoded) ? $decoded : null;
    }

    public static function clearCache(): void
    {
        $path = self::cachePath();
        if (is_file($path)) {
            @unlink($path);
        }
    }

    /**
     * Public review data for the website.
     *
     * @return array{ok: bool, configured: bool, place_id: string, place_name: string, rating: float|null, total: int, maps_url: string, reviews: array<int, array<string, mixed>>, fetched_at: int|null, stale: bool, error: string|null}
     */
    public static function reviews(int $limit = 5, bool $force = false): array
    {
        $empty = self::emptyResult();
        if (!self::configured()) {
            return $empty;
        }
        $placeId = self::placeId();
        $cached = self::cached();
        if (!$force && is_array($cached) && (string) ($cached['place_id'] ?? '') === $placeId) {
            $fetchedAt = (int) ($cached['fetched_at'] ?? 0);
            $ok = (bool) ($cached['ok'] ?? false);
            $failedAt = (int) ($cached['failed_at'] ?? 0);
            $recentFailure = $failedAt > 0 && (time() - $failedAt) < self::FAILURE_TTL;
            $freshSuccess = $ok && $fetchedAt > 0 && (time() - $fetchedAt) < self::CACHE_TTL;
            $freshFailure = !$ok && $fetchedAt > 0 && (time() - $fetchedAt) < self::FAILURE_TTL;
            // While a recent Google failure is throttled, keep serving the last
            // good reviews even after the 6-hour freshness window.
            if ($freshSuccess || $freshFailure || ($ok && $recentFailure)) {
                $fromCache = self::fromCache($cached, $limit);
                if ($recentFailure && $ok) {
                    $fromCache['stale'] = true;
                }
                return $fromCache;
            }
        }

        $result = self::fetch($placeId, $limit);
        if (!$result['ok'] && is_array($cached) && !empty($cached['ok']) && (string) ($cached['place_id'] ?? '') === $placeId) {
            // Keep showing the last good reviews when Google is unreachable and
            // remember the failed attempt so every page load does not wait.
            $cached['failed_at'] = time();
            $cached['error'] = $result['error'];
            @file_put_contents(self::cachePath(), json_encode($cached, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT), LOCK_EX);
            $stale = self::fromCache($cached, $limit);
            $stale['stale'] = true;
            $stale['error'] = $result['error'];
            return $stale;
        }
        self::storeCache($placeId, $result);
        return $result;
    }

    /**
     * Fetch fresh data from Google and update the cache.
     *
     * @return array{ok: bool, configured: bool, place_id: string, place_name: string, rating: float|null, total: int, maps_url: string, reviews: array<int, array<string, mixed>>, fetched_at: int|null, stale: bool, error: string|null}
     */
    private static function fetch(string $placeId, int $limit): array
    {
        $apiKey = self::apiKey();
        $result = self::emptyResult();
        $result['configured'] = true;
        $result['place_id'] = $placeId;
        if (!function_exists('curl_init')) {
            $result['error'] = 'The PHP cURL extension is required to load Google reviews.';
            return $result;
        }
        $url = self::API_BASE . rawurlencode($placeId) . '?languageCode=en';
        $ch = curl_init($url);
        if ($ch === false) {
            $result['error'] = 'Could not start the request to Google.';
            return $result;
        }
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT => 4,
            CURLOPT_TIMEOUT => 8,
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_HTTPHEADER => [
                'X-Goog-Api-Key: ' . $apiKey,
                'X-Goog-FieldMask: id,displayName,rating,userRatingCount,reviews,googleMapsUri',
                'Accept: application/json',
            ],
            CURLOPT_USERAGENT => 'NexuzyBooking/1.3.2',
        ]);
        $body = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $curlError = curl_error($ch);
        curl_close($ch);

        if ($body === false || $body === '') {
            $result['error'] = $curlError !== '' ? 'Google connection failed: ' . $curlError : 'Google returned an empty response.';
            return $result;
        }
        $json = json_decode((string) $body, true);
        if (!is_array($json)) {
            $result['error'] = 'Google returned an invalid response.';
            return $result;
        }
        if ($status >= 400) {
            $message = (string) ($json['error']['message'] ?? ('HTTP ' . $status));
            $result['error'] = 'Google Places API error: ' . $message;
            return $result;
        }
        $result = self::normalizeResponse($json, $placeId, $limit);
        $result['configured'] = true;
        $result['fetched_at'] = time();
        return $result;
    }

    /**
     * Convert a Places API (New) Place resource into the website format.
     *
     * @param array<string, mixed> $json
     * @return array{ok: bool, configured: bool, place_id: string, place_name: string, rating: float|null, total: int, maps_url: string, reviews: array<int, array<string, mixed>>, fetched_at: int|null, stale: bool, error: string|null}
     */
    public static function normalizeResponse(array $json, string $placeId = '', int $limit = 5): array
    {
        $result = self::emptyResult();
        $result['ok'] = true;
        $result['place_id'] = $placeId;
        $result['place_name'] = trim((string) ($json['displayName']['text'] ?? $json['displayName'] ?? ''));
        $result['rating'] = isset($json['rating']) ? (float) $json['rating'] : null;
        $result['total'] = (int) ($json['userRatingCount'] ?? 0);
        $maps = trim((string) ($json['googleMapsUri'] ?? ''));
        if ($maps === '' && $placeId !== '') {
            $maps = 'https://www.google.com/maps/search/?api=1&query=place_id:' . rawurlencode($placeId);
        }
        $result['maps_url'] = $maps;
        $reviews = [];
        foreach ((array) ($json['reviews'] ?? []) as $review) {
            if (!is_array($review)) {
                continue;
            }
            $normalized = self::normalizeReview($review);
            if ($normalized === null) {
                continue;
            }
            $reviews[] = $normalized;
            if (count($reviews) >= max(1, min(5, $limit))) {
                break;
            }
        }
        $result['reviews'] = $reviews;
        return $result;
    }

    /**
     * @param array<string, mixed> $review
     * @return array<string, mixed>|null
     */
    public static function normalizeReview(array $review): ?array
    {
        $author = $review['authorAttribution']['displayName'] ?? ($review['author_name'] ?? 'Google user');
        $rating = (float) ($review['rating'] ?? 0);
        if ($rating <= 0) {
            return null;
        }
        $text = trim((string) ($review['text']['text'] ?? ($review['text'] ?? ($review['originalText']['text'] ?? ''))));
        $relative = trim((string) ($review['relativePublishTimeDescription'] ?? ($review['relative_time_description'] ?? '')));
        $time = trim((string) ($review['publishTime'] ?? ($review['time'] ?? '')));
        $profilePhoto = trim((string) ($review['authorAttribution']['photoUri'] ?? ($review['profile_photo_url'] ?? '')));
        $authorUri = trim((string) ($review['authorAttribution']['uri'] ?? ($review['author_url'] ?? '')));
        return [
            'author' => trim((string) $author) !== '' ? trim((string) $author) : 'Google user',
            'rating' => max(1, min(5, (int) round($rating))),
            'rating_raw' => $rating,
            'text' => $text,
            'relative_time' => $relative,
            'time' => $time,
            'profile_photo' => $profilePhoto,
            'author_url' => $authorUri,
            'source' => 'Google',
        ];
    }

    /**
     * @param array<string, mixed> $cached
     * @return array{ok: bool, configured: bool, place_id: string, place_name: string, rating: float|null, total: int, maps_url: string, reviews: array<int, array<string, mixed>>, fetched_at: int|null, stale: bool, error: string|null}
     */
    private static function fromCache(array $cached, int $limit): array
    {
        $data = is_array($cached['data'] ?? null) ? $cached['data'] : [];
        $result = self::emptyResult();
        $result['ok'] = (bool) ($cached['ok'] ?? true);
        $result['configured'] = true;
        $result['place_id'] = (string) ($cached['place_id'] ?? self::placeId());
        $result['place_name'] = (string) ($data['place_name'] ?? '');
        $result['rating'] = isset($data['rating']) && $data['rating'] !== null ? (float) $data['rating'] : null;
        $result['total'] = (int) ($data['total'] ?? 0);
        $result['maps_url'] = (string) ($data['maps_url'] ?? '');
        $result['reviews'] = array_slice((array) ($data['reviews'] ?? []), 0, max(1, min(5, $limit)));
        $result['fetched_at'] = (int) ($cached['fetched_at'] ?? 0) ?: null;
        $result['error'] = isset($cached['error']) && $cached['error'] !== null ? (string) $cached['error'] : null;
        return $result;
    }

    /**
     * @param array<string, mixed> $result
     */
    private static function storeCache(string $placeId, array $result): void
    {
        $path = self::cachePath();
        $dir = dirname($path);
        if (!is_dir($dir)) {
            @mkdir($dir, 0755, true);
        }
        $payload = [
            'fetched_at' => time(),
            'ok' => (bool) $result['ok'],
            'place_id' => $placeId,
            'error' => $result['error'],
            'data' => [
                'place_name' => $result['place_name'],
                'rating' => $result['rating'],
                'total' => $result['total'],
                'maps_url' => $result['maps_url'],
                'reviews' => $result['reviews'],
            ],
        ];
        @file_put_contents($path, json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT), LOCK_EX);
    }

    /**
     * @return array{ok: bool, configured: bool, place_id: string, place_name: string, rating: float|null, total: int, maps_url: string, reviews: array<int, array<string, mixed>>, fetched_at: int|null, stale: bool, error: string|null}
     */
    private static function emptyResult(): array
    {
        return [
            'ok' => false,
            'configured' => false,
            'place_id' => '',
            'place_name' => '',
            'rating' => null,
            'total' => 0,
            'maps_url' => '',
            'reviews' => [],
            'fetched_at' => null,
            'stale' => false,
            'error' => null,
        ];
    }
}
