<?php

declare(strict_types=1);

namespace App\Controllers\Admin;

use App\Controllers\Controller;
use App\Core\App;
use App\Core\Logger;
use App\Core\Request;
use App\Core\Response;
use App\Core\Session;
use App\Services\BackupService;
use App\Services\RemoteBackupService;

final class BackupController extends Controller
{
    public function index(Request $request): Response
    {
        return $this->adminView('admin/backups/index', [
            'title' => 'Backups — ' . App::hotel()['name'],
            'metaDescription' => '',
            'backups' => BackupService::listBackups(100),
            'directory' => BackupService::directory(),
            'remote' => RemoteBackupService::settingsView(),
            'providers' => RemoteBackupService::PROVIDERS,
            'remoteConfigured' => RemoteBackupService::configured(),
            'remoteMissing' => RemoteBackupService::missingFields(),
            'remoteLogs' => RemoteBackupService::logs(10),
            'active' => 'backups',
        ]);
    }

    public function database(Request $request): Response
    {
        @set_time_limit(300);
        $result = BackupService::backupDatabase();
        $message = $result['ok']
            ? 'Database backup created: ' . ($result['file'] ?? '') . ' (' . number_format((float) ($result['size'] ?? 0) / 1024, 1) . ' KB)'
            : 'Backup failed: ' . ($result['error'] ?? 'unknown error');
        if (!empty($result['remote']['message'])) {
            $message .= ' ' . (string) $result['remote']['message'];
        }
        Session::flash($result['ok'] ? 'success' : 'error', $message);
        return Response::redirect('/admin/backups');
    }

    public function full(Request $request): Response
    {
        @ini_set('memory_limit', '512M');
        @set_time_limit(600);
        $result = BackupService::backupFiles();
        $message = $result['ok']
            ? 'Full backup created: ' . ($result['file'] ?? '')
            : 'Backup failed: ' . ($result['error'] ?? 'unknown error');
        if (!empty($result['remote']['message'])) {
            $message .= ' ' . (string) $result['remote']['message'];
        }
        Session::flash($result['ok'] ? 'success' : 'error', $message);
        return Response::redirect('/admin/backups');
    }

    /** Saves the remote backup destination and its credentials. */
    public function saveRemote(Request $request): Response
    {
        $result = RemoteBackupService::save($request->all());
        Session::flash($result['ok'] ? 'success' : 'error', $result['message']);
        return Response::redirect('/admin/backups');
    }

    /** Tests the saved remote backup destination without uploading a backup. */
    public function testRemote(Request $request): Response
    {
        $result = RemoteBackupService::test();
        Session::flash($result['ok'] ? 'success' : 'error', $result['message']);
        return Response::redirect('/admin/backups');
    }

    /** Uploads one existing local backup to the saved remote destination. */
    public function uploadRemote(Request $request, string $file): Response
    {
        $safe = basename($file);
        $path = BackupService::directory() . '/' . $safe;
        if (!is_file($path) || !preg_match('/^(db|full)-[A-Za-z0-9\-\.]+$/', $safe)) {
            Session::flash('error', 'That backup file was not found on this server.');
            return Response::redirect('/admin/backups');
        }
        @set_time_limit(300);
        $result = RemoteBackupService::uploadExisting($safe);
        Session::flash($result['ok'] ? 'success' : 'error', $result['message']);
        return Response::redirect('/admin/backups');
    }

    public function download(Request $request, string $file): Response
    {
        $safe = basename($file);
        $path = BackupService::directory() . '/' . $safe;
        if (!is_file($path) || !preg_match('/^(db|full)-[A-Za-z0-9\-\.]+$/', $safe)) {
            return new Response('Backup not found', 404);
        }
        $bytes = file_get_contents($path);
        if ($bytes === false) {
            return new Response('Backup could not be read', 500);
        }
        Logger::activity('backup.downloaded', 'backup', null, ['file' => $safe]);
        return Response::download($bytes, $safe, 'application/octet-stream');
    }

    public function restore(Request $request): Response
    {
        $file = $request->file('backup');
        if (!$file || ($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            Session::flash('error', 'Choose a .sql or .sql.gz backup file to restore.');
            return Response::redirect('/admin/backups');
        }
        if (($file['size'] ?? 0) > 200 * 1024 * 1024) {
            Session::flash('error', 'That backup file is too large to restore through the browser. Restore it from the server instead.');
            return Response::redirect('/admin/backups');
        }
        if (!$request->boolean('confirm_restore')) {
            Session::flash('error', 'Tick the confirmation box: restoring replaces the current database.');
            return Response::redirect('/admin/backups');
        }

        $payload = (string) file_get_contents((string) $file['tmp_name']);
        $sql = BackupService::decryptPayload($payload);
        if ($sql === null) {
            Session::flash('error', 'The backup could not be decrypted. Check the backup password.');
            return Response::redirect('/admin/backups');
        }
        if (strpos($sql, 'NXBENC1') === 0) {
            Session::flash('error', 'That backup is still encrypted.');
            return Response::redirect('/admin/backups');
        }
        $gzipped = @gzdecode($sql);
        if ($gzipped !== false) {
            $sql = $gzipped;
        }
        if (stripos($sql, 'CREATE TABLE') === false) {
            Session::flash('error', 'That file does not look like a Nexuzy Booking SQL dump.');
            return Response::redirect('/admin/backups');
        }

        try {
            $result = BackupService::restoreDatabase($sql);
            Logger::activity('backup.restored', 'backup', null, ['statements' => $result['statements'] ?? 0]);
            Session::flash($result['ok'] ? 'success' : 'error', $result['ok']
                ? 'Database restored from backup.'
                : 'Restore finished with problems: ' . ($result['error'] ?? 'unknown error'));
        } catch (\Throwable $e) {
            Logger::error('Restore failed: ' . $e->getMessage());
            Session::flash('error', 'Restore failed: ' . $e->getMessage());
        }
        return Response::redirect('/admin/backups');
    }
}
