<?php

declare(strict_types=1);

namespace App\Controllers;

use App\Core\DB;
use App\Core\Logger;
use App\Core\RateLimit;
use App\Core\Request;
use App\Core\Response;
use App\Services\PmsService;

/**
 * Endpoints called by the hotel's own Nexuzy PMS over outbound HTTPS.
 *
 * Authentication: X-NXB-Key, X-NXB-Timestamp, X-NXB-Nonce and X-NXB-Signature
 * (HMAC-SHA256 over timestamp, nonce and the SHA-256 of the raw body).
 */
final class PmsApiController extends Controller
{
    public function handshake(Request $request): Response
    {
        $connection = $this->authenticate($request);
        if ($connection instanceof Response) {
            return $connection;
        }
        DB::run('UPDATE pms_connections SET last_heartbeat_at = UTC_TIMESTAMP(), last_error = NULL WHERE id = ?', [$connection['id']]);
        $payload = PmsService::handshakePayload($connection);
        $payload['status'] = PmsService::connectionStatus($connection);
        return $this->json($payload);
    }

    public function pull(Request $request): Response
    {
        $connection = $this->authenticate($request);
        if ($connection instanceof Response) {
            return $connection;
        }
        $limit = (int) ($request->input('limit', 25));
        $events = PmsService::pull($limit, (int) $connection['id']);
        DB::run('UPDATE pms_connections SET last_sync_at = UTC_TIMESTAMP(), last_error = NULL WHERE id = ?', [$connection['id']]);
        return $this->json([
            'success' => true,
            'server_time' => gmdate('c'),
            'events' => $events,
            'pending' => (int) DB::value("SELECT COUNT(*) FROM sync_events WHERE direction = 'to_pms' AND status = 'pending'"),
        ]);
    }

    public function ack(Request $request): Response
    {
        $connection = $this->authenticate($request);
        if ($connection instanceof Response) {
            return $connection;
        }
        $ids = $request->input('event_ids', []);
        if (!is_array($ids)) {
            return $this->json(['success' => false, 'error' => 'event_ids must be an array'], 422);
        }
        $count = PmsService::acknowledge($ids, (int) $connection['id']);
        return $this->json(['success' => true, 'acknowledged' => $count]);
    }

    public function push(Request $request): Response
    {
        $connection = $this->authenticate($request);
        if ($connection instanceof Response) {
            return $connection;
        }
        // The PMS sends either {"events": [...]} or a bare JSON array of
        // events. Accept both: a bare array used to be silently dropped, which
        // reported success while nothing was ever stored or applied.
        $events = $request->input('events', null);
        if (!is_array($events)) {
            $decoded = json_decode((string) ($request->rawBody() ?? ''), true);
            $events = is_array($decoded) && array_is_list($decoded) ? $decoded : null;
        }
        if (!is_array($events)) {
            return $this->json(['success' => false, 'error' => 'events must be an array'], 422);
        }
        if (count($events) > 100) {
            return $this->json(['success' => false, 'error' => 'Send at most 100 events per request.'], 422);
        }

        $accepted = [];
        $rejected = [];
        foreach ($events as $event) {
            if (!is_array($event)) {
                continue;
            }
            $result = PmsService::processInbound($event, $connection);
            if ($result['ok']) {
                $accepted[] = (string) ($event['event_id'] ?? '');
            } else {
                $rejected[] = [
                    'event_id' => (string) ($event['event_id'] ?? ''),
                    'error' => $result['error'] ?? 'processing_failed',
                ];
            }
        }

        DB::run('UPDATE pms_connections SET last_sync_at = UTC_TIMESTAMP() WHERE id = ?', [$connection['id']]);
        Logger::info('PMS push processed', ['accepted' => count($accepted), 'rejected' => count($rejected)]);

        return $this->json([
            'success' => true,
            'accepted' => $accepted,
            'rejected' => $rejected,
            'server_time' => gmdate('c'),
        ]);
    }

    public function status(Request $request): Response
    {
        $connection = $this->authenticate($request);
        if ($connection instanceof Response) {
            return $connection;
        }
        return $this->json([
            'success' => true,
            'connection' => PmsService::connectionStatus($connection),
            'queue' => PmsService::queueSummary(),
            'server_time' => gmdate('c'),
        ]);
    }

    /**
     * @return array<string, mixed>|Response
     */
    private function authenticate(Request $request)
    {
        $rateKey = 'pms:' . ($request->header('x-nxb-key') ?? $request->ip());
        if (RateLimit::tooManyAttempts($rateKey, 240, 60)) {
            return $this->json(['success' => false, 'error' => 'rate_limited'], 429);
        }

        $result = PmsService::authenticate($request);
        if (!$result['ok']) {
            return $this->json([
                'success' => false,
                'error' => $result['error'] ?? 'unauthorized',
                'server_time' => gmdate('c'),
            ], $result['error'] === 'stale_timestamp' ? 409 : 401);
        }
        return $result['connection'];
    }
}
