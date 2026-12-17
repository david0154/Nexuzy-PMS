<?php

declare(strict_types=1);

namespace App\Controllers\Admin;

use App\Controllers\Controller;
use App\Core\Auth;
use App\Core\Request;
use App\Core\Response;
use App\Core\Session;
use App\Services\UpdateService;

/**
 * Software updates from the official GitHub repository.
 *
 * Every action re-checks administrator authorisation and CSRF (through the
 * route middleware). No request may supply a download URL, version, asset name
 * or repository: those always come from GitHub through UpdateService.
 */
final class UpdateController extends Controller
{
    public function index(Request $request): Response
    {
        if ($denied = $this->requireAdmin()) {
            return $denied;
        }

        return $this->adminView('admin/updates/index', [
            'title' => 'Software updates',
            'metaDescription' => '',
            'active' => 'updates',
            'status' => UpdateService::status(),
            'history' => UpdateService::history(8),
            'isLocked' => UpdateService::isLocked(),
        ]);
    }

    public function check(Request $request): Response
    {
        if ($denied = $this->requireAdmin()) {
            return $denied;
        }

        $result = UpdateService::check();
        Session::flash($result['ok'] ? 'success' : 'error', $result['message']);

        return Response::redirect('/admin/updates');
    }

    public function channel(Request $request): Response
    {
        if ($denied = $this->requireAdmin()) {
            return $denied;
        }

        $channel = $request->input('channel') === UpdateService::CHANNEL_LATEST
            ? UpdateService::CHANNEL_LATEST
            : UpdateService::CHANNEL_STABLE;
        UpdateService::setChannel($channel);
        \App\Core\Logger::activity('update.channel', 'update', null, ['channel' => $channel]);
        Session::flash('success', 'Update channel set to ' . $channel . '.');

        return Response::redirect('/admin/updates');
    }

    public function download(Request $request): Response
    {
        if ($denied = $this->requireAdmin()) {
            return $denied;
        }

        $user = Auth::user() ?? [];
        $result = UpdateService::download(
            (int) ($user['id'] ?? 0),
            (string) ($user['email'] ?? '')
        );
        Session::flash($result['ok'] ? 'success' : 'error', $result['message']);

        return Response::redirect('/admin/updates');
    }

    /**
     * A direct browser visit or refresh on the install URL must never show a
     * bare 405 page. Send the administrator back to Software updates, where
     * the downloaded package and the last result are visible.
     */
    public function installHelp(Request $request): Response
    {
        if ($denied = $this->requireAdmin()) {
            return $denied;
        }
        Session::flash('error', 'Start the update from the Software updates page with the Install Update button. Nothing was changed by opening this link.');
        return Response::redirect('/admin/updates');
    }

    public function install(Request $request): Response
    {
        if ($denied = $this->requireAdmin()) {
            return $denied;
        }

        $user = Auth::user() ?? [];
        try {
            $result = UpdateService::install(
                (int) ($user['id'] ?? 0),
                (string) ($user['email'] ?? '')
            );
        } catch (\Throwable $e) {
            // The install must always answer with a reason on the updates page
            // instead of the generic error screen.
            \App\Core\Logger::error('Update install could not run: ' . $e->getMessage());
            UpdateService::disableMaintenance();
            $result = ['ok' => false, 'message' => 'The update could not run: ' . $e->getMessage()];
        }
        Session::flash($result['ok'] ? 'success' : 'error', $result['message']);

        return Response::redirect('/admin/updates');
    }

    public function backup(Request $request): Response
    {
        if ($denied = $this->requireAdmin()) {
            return $denied;
        }

        $result = UpdateService::backupNow();
        Session::flash($result['ok'] ? 'success' : 'error', $result['message']);

        return Response::redirect('/admin/updates');
    }

    public function discard(Request $request): Response
    {
        if ($denied = $this->requireAdmin()) {
            return $denied;
        }

        UpdateService::discardJob();
        Session::flash('success', 'The staged update package was discarded.');

        return Response::redirect('/admin/updates');
    }

    public function maintenanceOff(Request $request): Response
    {
        if ($denied = $this->requireAdmin()) {
            return $denied;
        }

        UpdateService::disableMaintenance();
        \App\Core\Logger::activity('update.maintenance_cleared', 'update');
        Session::flash('success', 'Maintenance mode has been cleared.');

        return Response::redirect('/admin/updates');
    }

    public function releaseNotes(Request $request): Response
    {
        if ($denied = $this->requireAdmin()) {
            return $denied;
        }

        $status = UpdateService::status();
        return $this->adminView('admin/updates/release-notes', [
            'title' => 'Release notes',
            'metaDescription' => '',
            'active' => 'updates',
            'status' => $status,
        ]);
    }

    public function history(Request $request): Response
    {
        if ($denied = $this->requireAdmin()) {
            return $denied;
        }

        return $this->adminView('admin/updates/history', [
            'title' => 'Update history',
            'metaDescription' => '',
            'active' => 'updates',
            'history' => UpdateService::history(100),
            'status' => UpdateService::status(),
        ]);
    }
}
