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

final class CustomerController extends Controller
{
    public function index(Request $request): Response
    {
        $search = trim((string) $request->query('q', ''));
        $params = [];
        $where = "role = 'customer'";
        if ($search !== '') {
            $where .= ' AND (name LIKE ? OR email LIKE ? OR phone LIKE ?)';
            $like = '%' . $search . '%';
            array_push($params, $like, $like, $like);
        }
        $customers = DB::fetchAll(
            'SELECT u.*,
                    (SELECT COUNT(*) FROM bookings b WHERE b.customer_id = u.id OR b.guest_email = u.email) AS booking_count,
                    (SELECT MAX(b.created_at) FROM bookings b WHERE b.customer_id = u.id OR b.guest_email = u.email) AS last_booking
             FROM users u WHERE ' . $where . ' ORDER BY u.created_at DESC LIMIT 200',
            $params
        );
        return $this->adminView('admin/customers/index', [
            'title' => 'Customers — ' . App::hotel()['name'],
            'metaDescription' => '',
            'customers' => $customers,
            'search' => $search,
            'active' => 'customers',
        ]);
    }

    public function show(Request $request, string $id): Response
    {
        $customer = DB::fetch("SELECT * FROM users WHERE id = ? AND role = 'customer'", [(int) $id]);
        if (!$customer) {
            Session::flash('error', 'Customer not found.');
            return Response::redirect('/admin/customers');
        }
        $bookings = DB::fetchAll(
            'SELECT b.*, rt.name AS room_type_name FROM bookings b JOIN room_types rt ON rt.id = b.room_type_id
             WHERE b.customer_id = ? OR b.guest_email = ? ORDER BY b.created_at DESC',
            [(int) $customer['id'], $customer['email']]
        );
        return $this->adminView('admin/customers/show', [
            'title' => $customer['name'] . ' — ' . App::hotel()['name'],
            'metaDescription' => '',
            'customer' => $customer,
            'bookings' => $bookings,
            'active' => 'customers',
        ]);
    }

    public function toggle(Request $request, string $id): Response
    {
        $customer = DB::fetch("SELECT * FROM users WHERE id = ? AND role = 'customer'", [(int) $id]);
        if (!$customer) {
            return Response::redirect('/admin/customers');
        }
        $active = (int) $customer['is_active'] === 1 ? 0 : 1;
        DB::run('UPDATE users SET is_active = ? WHERE id = ?', [$active, $customer['id']]);
        if (!$active) {
            DB::run('DELETE FROM sessions WHERE user_id = ?', [$customer['id']]);
        }
        Logger::activity('customer.toggled', 'user', (int) $customer['id'], ['active' => $active]);
        Session::flash('success', $active ? 'Customer account re-activated.' : 'Customer account deactivated.');
        return Response::redirect('/admin/customers/' . $customer['id']);
    }
}
