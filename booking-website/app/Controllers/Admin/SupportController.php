<?php

declare(strict_types=1);

namespace App\Controllers\Admin;

use App\Controllers\Controller;
use App\Core\App;
use App\Core\Auth;
use App\Core\DB;
use App\Core\Logger;
use App\Core\Request;
use App\Core\Response;
use App\Core\Session;
use App\Services\MailService;
use App\Services\SupportInbox;

/**
 * Guest messages sent from the public contact form.
 *
 * Every enquiry is stored before it is emailed, so nothing is lost when SMTP is
 * down. Staff read the message, reply from here and the reply is delivered to
 * the guest with the original enquiry kept on the record.
 */
final class SupportController extends Controller
{
    private const STATUSES = ['all', 'new', 'replied', 'closed'];

    public function index(Request $request): Response
    {
        SupportInbox::ensureSchema();
        $status = (string) $request->query('status', 'all');
        if (!in_array($status, self::STATUSES, true)) {
            $status = 'all';
        }

        $messages = DB::fetchAll(
            'SELECT * FROM support_messages'
            . ($status === 'all' ? '' : ' WHERE status = ?')
            . ' ORDER BY id DESC LIMIT 200',
            $status === 'all' ? [] : [$status]
        );

        $counts = ['new' => 0, 'replied' => 0, 'closed' => 0];
        foreach (DB::fetchAll('SELECT status, COUNT(*) AS total FROM support_messages GROUP BY status') as $row) {
            $counts[(string) $row['status']] = (int) $row['total'];
        }

        return $this->adminView('admin/support/index', [
            'title' => 'Guest messages — ' . App::hotel()['name'],
            'metaDescription' => '',
            'messages' => $messages,
            'status' => $status,
            'counts' => $counts,
            'active' => 'messages',
        ]);
    }

    public function show(Request $request, string $id): Response
    {
        SupportInbox::ensureSchema();
        $message = DB::fetch('SELECT * FROM support_messages WHERE id = ?', [(int) $id]);
        if (!$message) {
            Session::flash('error', 'That message no longer exists.');
            return Response::redirect('/admin/messages');
        }

        $repliedBy = null;
        if (!empty($message['replied_by'])) {
            $repliedBy = DB::value('SELECT name FROM users WHERE id = ?', [(int) $message['replied_by']]) ?: null;
        }

        return $this->adminView('admin/support/show', [
            'title' => 'Message from ' . $message['name'] . ' — ' . App::hotel()['name'],
            'metaDescription' => '',
            'message' => $message,
            'repliedBy' => $repliedBy,
            'active' => 'messages',
        ]);
    }

    public function reply(Request $request, string $id): Response
    {
        SupportInbox::ensureSchema();
        $message = DB::fetch('SELECT * FROM support_messages WHERE id = ?', [(int) $id]);
        if (!$message) {
            Session::flash('error', 'That message no longer exists.');
            return Response::redirect('/admin/messages');
        }

        $reply = trim((string) $request->input('reply', ''));
        if (mb_strlen($reply) < 5) {
            Session::flash('error', 'Write a reply before sending.');
            return Response::redirect('/admin/messages/' . (int) $message['id']);
        }

        $user = Auth::user();
        $result = MailService::sendNow('support_reply', (string) $message['email'], [
            'name' => (string) $message['name'],
            'reference' => (string) ($message['subject'] ?: 'Your message'),
            'message' => $reply,
        ], true);

        DB::run(
            'UPDATE support_messages SET reply = ?, status = ?, replied_at = UTC_TIMESTAMP(), replied_by = ? WHERE id = ?',
            [
                mb_substr($reply, 0, 4000),
                $result['ok'] ? 'replied' : (string) $message['status'],
                $user ? (int) $user['id'] : null,
                (int) $message['id'],
            ]
        );
        Logger::activity('support.replied', 'support_message', (int) $message['id'], ['sent' => $result['ok']]);

        Session::flash(
            $result['ok'] ? 'success' : 'error',
            $result['ok']
                ? 'Reply sent to ' . $message['email'] . '.'
                : 'The reply was saved but the email failed: ' . $result['error']
        );
        return Response::redirect('/admin/messages/' . (int) $message['id']);
    }

    public function close(Request $request, string $id): Response
    {
        SupportInbox::ensureSchema();
        $message = DB::fetch('SELECT id FROM support_messages WHERE id = ?', [(int) $id]);
        if ($message) {
            DB::run("UPDATE support_messages SET status = 'closed' WHERE id = ?", [(int) $message['id']]);
            Logger::activity('support.closed', 'support_message', (int) $message['id']);
            Session::flash('success', 'Message closed.');
        }
        return Response::redirect('/admin/messages');
    }
}
