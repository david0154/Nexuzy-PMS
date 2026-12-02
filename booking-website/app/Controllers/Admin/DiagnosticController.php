<?php
declare(strict_types=1);

namespace App\Controllers\Admin;

use App\Controllers\Controller;
use App\Core\App;
use App\Core\Request;
use App\Core\Response;
use App\Services\DiagnosticService;

final class DiagnosticController extends Controller
{
    public function index(Request $request): Response
    {
        $checks = DiagnosticService::run();
        $ok = true;
        foreach ($checks as $check) {
            if ($check['required'] && !$check['ok']) {
                $ok = false;
            }
        }
        return $this->adminView('admin/diagnostics', [
            'title' => 'Diagnostics — ' . App::hotel()['name'],
            'checks' => $checks,
            'allOk' => $ok,
        ]);
    }
}