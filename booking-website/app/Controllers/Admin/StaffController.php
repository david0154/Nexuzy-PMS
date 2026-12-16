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
use App\Core\Validator;

final class StaffController extends Controller
{
    public function index(Request $request): Response
    {
        $staff = DB::fetchAll("SELECT * FROM users WHERE role IN ('admin','manager','staff') ORDER BY role ASC, name ASC");
        return $this->adminView('admin/staff/index', [
            'title' => 'Staff & permissions — ' . App::hotel()['name'],
            'metaDescription' => '',
            'staff' => $staff,
            'active' => 'staff',
        ]);
    }

    public function store(Request $request): Response
    {
        $validator = Validator::make($request->all(), [
            'name' => 'required|min:2|max:160',
            'email' => 'required|email|max:190',
            'role' => 'required|in:admin,manager,staff',
            'password' => 'required|password',
        ]);
        if ($validator->fails()) {
            Session::flash('error', $validator->firstError() ?? 'Check the staff details.');
            return Response::redirect('/admin/staff');
        }
        $email = strtolower(trim((string) $request->input('email')));
        if (DB::value('SELECT id FROM users WHERE email = ?', [$email])) {
            Session::flash('error', 'That email is already used by another account.');
            return Response::redirect('/admin/staff');
        }
        $id = DB::insert('users', [
            'name' => trim((string) $request->input('name')),
            'email' => $email,
            'phone' => trim((string) $request->input('phone', '')) ?: null,
            'password_hash' => Auth::hashPassword((string) $request->input('password')),
            'role' => (string) $request->input('role'),
            'is_active' => 1,
            'email_verified_at' => gmdate('Y-m-d H:i:s'),
        ]);
        Logger::activity('staff.created', 'user', $id, ['role' => $request->input('role')]);
        Session::flash('success', 'Staff account created.');
        return Response::redirect('/admin/staff');
    }

    public function update(Request $request, string $id): Response
    {
        $user = DB::fetch('SELECT * FROM users WHERE id = ?', [(int) $id]);
        if (!$user) {
            return Response::redirect('/admin/staff');
        }
        $role = (string) $request->input('role', $user['role']);
        if (!in_array($role, ['admin', 'manager', 'staff'], true)) {
            Session::flash('error', 'Choose a valid role.');
            return Response::redirect('/admin/staff');
        }
        $active = $request->boolean('is_active') ? 1 : 0;

        // Last administrator protection.
        if ($user['role'] === 'admin' && ($role !== 'admin' || $active === 0)) {
            $admins = (int) DB::value("SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1 AND id <> ?", [$user['id']]);
            if ($admins === 0) {
                Session::flash('error', 'At least one active administrator must remain.');
                return Response::redirect('/admin/staff');
            }
        }

        $data = ['role' => $role, 'is_active' => $active, 'name' => trim((string) $request->input('name', $user['name']))];
        $password = (string) $request->input('password', '');
        if ($password !== '') {
            if (strlen($password) < 8) {
                Session::flash('error', 'A new password must be at least 8 characters.');
                return Response::redirect('/admin/staff');
            }
            $data['password_hash'] = Auth::hashPassword($password);
        }
        DB::update('users', $data, 'id = ?', [$user['id']]);
        if ($active === 0) {
            Auth::invalidateSessions((int) $user['id']);
        } elseif ($password !== '') {
            Auth::invalidateSessions((int) $user['id'], (int) $user['id'] === (int) Auth::id());
        }
        Logger::activity('staff.updated', 'user', (int) $user['id'], ['role' => $role, 'active' => $active]);
        Session::flash('success', 'Staff account updated.');
        return Response::redirect('/admin/staff');
    }

    public function destroy(Request $request, string $id): Response
    {
        $user = DB::fetch('SELECT * FROM users WHERE id = ?', [(int) $id]);
        if (!$user) {
            return Response::redirect('/admin/staff');
        }
        if ((int) $user['id'] === (int) Auth::id()) {
            Session::flash('error', 'You cannot deactivate your own account.');
            return Response::redirect('/admin/staff');
        }
        if ($user['role'] === 'admin') {
            $admins = (int) DB::value("SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1 AND id <> ?", [$user['id']]);
            if ($admins === 0) {
                Session::flash('error', 'At least one active administrator must remain.');
                return Response::redirect('/admin/staff');
            }
        }
        DB::run('UPDATE users SET is_active = 0 WHERE id = ?', [$user['id']]);
        Auth::invalidateSessions((int) $user['id']);
        Logger::activity('staff.deactivated', 'user', (int) $user['id']);
        Session::flash('success', 'Staff account deactivated. Historical records are preserved.');
        return Response::redirect('/admin/staff');
    }
}
