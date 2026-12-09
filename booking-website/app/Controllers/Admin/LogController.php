<?php

declare(strict_types=1);

namespace App\Controllers\Admin;

use App\Controllers\Controller;
use App\Core\App;
use App\Core\DB;
use App\Core\Logger;
use App\Core\Request;
use App\Core\Response;
use App\Core\Session;
use App\Services\MailService;
use App\Services\PmsService;

final class LogController extends Controller
{
    public function index(Request $request): Response
    {
        $tab = (string) $request->query('tab', 'sync');
        $allowed = ['sync', 'email', 'security', 'activity', 'webhooks'];
        if (!in_array($tab, $allowed, true)) {
            $tab = 'sync';
        }

        $rows = [];
        if ($tab === 'sync') {
            $rows = DB::fetchAll('SELECT * FROM sync_events ORDER BY id DESC LIMIT 150');
        } elseif ($tab === 'email') {
            $rows = DB::fetchAll('SELECT * FROM email_logs ORDER BY id DESC LIMIT 150');
        } elseif ($tab === 'security') {
            $rows = DB::fetchAll('SELECT * FROM security_logs ORDER BY id DESC LIMIT 150');
        } elseif ($tab === 'activity') {
            $rows = DB::fetchAll('SELECT a.*, u.name AS user_name FROM admin_activity_logs a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 150');
        } else {
            $rows = DB::fetchAll('SELECT * FROM webhook_events ORDER BY id DESC LIMIT 150');
        }

        return $this->adminView('admin/logs/index', [
            'title' => 'Logs — ' . App::hotel()['name'],
            'metaDescription' => '',
            'tab' => $tab,
            'rows' => $rows,
            'queue' => PmsService::queueSummary(),
            'active' => 'logs',
        ]);
    }

    public function retry(Request $request, string $id): Response
    {
        $event = DB::fetch('SELECT * FROM sync_events WHERE id = ?', [(int) $id]);
        if (!$event) {
            Session::flash('error', 'Event not found.');
            return Response::redirect('/admin/logs?tab=sync');
        }
        if ($event['direction'] === 'from_pms') {
            $payload = json_decode((string) $event['payload'], true) ?: [];
            $result = PmsService::processInbound(array_merge($payload, ['event_id' => $event['event_id']]));
            Session::flash($result['ok'] ? 'success' : 'error', $result['ok'] ? 'Event reprocessed.' : 'Still failing: ' . ($result['error'] ?? ''));
        } else {
            DB::run("UPDATE sync_events SET status = 'pending', attempts = 0, available_at = UTC_TIMESTAMP(), last_error = NULL WHERE id = ?", [(int) $id]);
            Session::flash('success', 'Event queued for the PMS again.');
        }
        Logger::activity('log.retried', 'sync_event', (int) $id);
        return Response::redirect('/admin/logs?tab=sync');
    }

    public function retryEmail(Request $request, string $id): Response
    {
        $log = DB::fetch('SELECT * FROM email_logs WHERE id = ?', [(int) $id]);
        if (!$log) {
            return Response::redirect('/admin/logs?tab=email');
        }
        DB::run("UPDATE email_logs SET status = 'queued', error = NULL, sent_at = NULL WHERE id = ?", [(int) $log['id']]);
        Session::flash('success', 'Email re-queued for delivery.');
        return Response::redirect('/admin/logs?tab=email');
    }
}
