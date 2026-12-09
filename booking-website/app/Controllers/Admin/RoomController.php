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
use App\Services\AvailabilityService;
use App\Services\PmsService;
use App\Services\UploadService;

final class RoomController extends Controller
{
    public function index(Request $request): Response
    {
        // Repeated PMS imports used to leave duplicate categories behind, so the
        // admin list showed each room twice. Keep one row per PMS room type.
        $roomTypes = DB::fetchAll(
            'SELECT rt.* FROM room_types rt
             WHERE rt.pms_room_type_id IS NULL OR rt.id = (
                 SELECT MIN(duplicate.id) FROM room_types duplicate
                 WHERE duplicate.pms_room_type_id = rt.pms_room_type_id
                   AND duplicate.is_active = rt.is_active
             )
             ORDER BY rt.sort_order ASC, rt.name ASC'
        );
        foreach ($roomTypes as &$roomType) {
            $roomType['media_count'] = (int) DB::value('SELECT COUNT(*) FROM room_media WHERE room_type_id = ?', [(int) $roomType['id']]);
            $roomType['availability'] = DB::fetch(
                'SELECT MIN(available_count) AS minimum, MAX(updated_at) AS updated_at FROM room_availability
                 WHERE room_type_id = ? AND stay_date >= ?',
                [(int) $roomType['id'], App::today()]
            );
        }
        unset($roomType);

        return $this->adminView('admin/rooms/index', [
            'title' => 'Room categories — ' . App::hotel()['name'],
            'metaDescription' => '',
            'roomTypes' => $roomTypes,
            'pms' => PmsService::connectionStatus(),
            'active' => 'rooms',
        ]);
    }

    public function show(Request $request, string $id): Response
    {
        $roomType = DB::fetch('SELECT * FROM room_types WHERE id = ?', [(int) $id]);
        if (!$roomType) {
            Session::flash('error', 'Room category not found.');
            return Response::redirect('/admin/rooms');
        }
        $roomType['media'] = AvailabilityService::media((int) $roomType['id']);
        $roomType['amenity_list'] = AvailabilityService::amenities($roomType);
        $availability = DB::fetchAll(
            'SELECT * FROM room_availability WHERE room_type_id = ? AND stay_date >= ? ORDER BY stay_date ASC LIMIT 60',
            [(int) $roomType['id'], App::today()]
        );

        return $this->adminView('admin/rooms/show', [
            'title' => $roomType['name'] . ' — ' . App::hotel()['name'],
            'metaDescription' => '',
            'room' => $roomType,
            'availability' => $availability,
            'pms' => PmsService::connectionStatus(),
            'connections' => PmsService::connections(),
            'active' => 'rooms',
        ]);
    }

    public function update(Request $request, string $id): Response
    {
        $roomType = DB::fetch('SELECT * FROM room_types WHERE id = ?', [(int) $id]);
        if (!$roomType) {
            return Response::redirect('/admin/rooms');
        }

        $amenities = array_values(array_filter(array_map('trim', explode(',', (string) $request->input('amenities', ''))), 'strlen'));
        $slug = trim((string) $request->input('slug', $roomType['slug']));
        if ($slug === '' || !preg_match('/^[a-z0-9\-]+$/', $slug)) {
            $slug = strtolower(trim(preg_replace('/[^a-z0-9]+/', '-', (string) $roomType['name']), '-'));
        }
        if (DB::value('SELECT id FROM room_types WHERE slug = ? AND id <> ?', [$slug, $roomType['id']])) {
            Session::flash('error', 'That URL slug is already used by another room category.');
            return Response::redirect('/admin/rooms/' . $roomType['id']);
        }

        // Which hotel/PMS connection owns this room category. A booking on this
        // category is only sent to that hotel's PMS.
        $connectionId = (int) $request->input('pms_connection_id', 0);
        if ($connectionId > 0 && !DB::value('SELECT id FROM pms_connections WHERE id = ? AND is_active = 1', [$connectionId])) {
            $connectionId = 0;
        }

        $data = [
            'pms_connection_id' => $connectionId > 0 ? $connectionId : null,
            'name' => mb_substr(trim((string) $request->input('name', $roomType['name'])), 0, 160),
            'slug' => $slug,
            'short_description' => mb_substr(trim((string) $request->input('short_description', '')), 0, 380),
            'description' => (string) $request->input('description', ''),
            'amenities' => $amenities ? json_encode($amenities) : null,
            'bed_type' => mb_substr(trim((string) $request->input('bed_type', '')), 0, 60),
            'room_size' => mb_substr(trim((string) $request->input('room_size', '')), 0, 60),
            'view_type' => mb_substr(trim((string) $request->input('view_type', '')), 0, 60),
            'base_rate' => max(0, (float) $request->input('base_rate', $roomType['base_rate'])),
            'tax_rate' => min(28, max(0, (float) $request->input('tax_rate', $roomType['tax_rate']))),
            'is_featured' => $request->boolean('is_featured') ? 1 : 0,
            'is_active' => $request->boolean('is_active') ? 1 : 0,
            'sort_order' => (int) $request->input('sort_order', $roomType['sort_order']),
            'seo_title' => mb_substr(trim((string) $request->input('seo_title', '')), 0, 190),
            'seo_description' => mb_substr(trim((string) $request->input('seo_description', '')), 0, 400),
            'updated_at' => gmdate('Y-m-d H:i:s'),
        ];

        $cover = $request->file('cover_image');
        if ($cover) {
            $upload = UploadService::image($cover, 'rooms');
            if ($upload['ok']) {
                if (!empty($roomType['cover_image']) && $roomType['cover_image'] !== $upload['path']) {
                    UploadService::delete((string) $roomType['cover_image']);
                }
                $data['cover_image'] = $upload['path'];
            } else {
                Session::flash('error', 'Cover image: ' . $upload['error']);
            }
        }

        DB::update('room_types', $data, 'id = ?', [(int) $roomType['id']]);
        Logger::activity('room.updated', 'room_type', (int) $roomType['id'], ['name' => $data['name']]);
        Session::flash('success', 'Room category updated. Physical room records in Nexuzy PMS are unchanged.');
        return Response::redirect('/admin/rooms/' . $roomType['id']);
    }

    public function uploadMedia(Request $request, string $id): Response
    {
        $roomType = DB::fetch('SELECT id FROM room_types WHERE id = ?', [(int) $id]);
        if (!$roomType) {
            return Response::redirect('/admin/rooms');
        }
        $file = $request->file('image');
        if (!$file) {
            Session::flash('error', 'Choose an image to upload.');
            return Response::redirect('/admin/rooms/' . $id);
        }
        $upload = UploadService::image($file, 'rooms');
        if (!$upload['ok']) {
            Session::flash('error', $upload['error'] ?? 'Upload failed.');
            return Response::redirect('/admin/rooms/' . $id);
        }
        DB::insert('room_media', [
            'room_type_id' => (int) $id,
            'file_path' => $upload['path'],
            'caption' => mb_substr(trim((string) $request->input('caption', '')), 0, 190),
            'sort_order' => (int) DB::value('SELECT COALESCE(MAX(sort_order),0) + 1 FROM room_media WHERE room_type_id = ?', [(int) $id]),
        ]);
        Session::flash('success', 'Photograph added to the gallery.');
        return Response::redirect('/admin/rooms/' . $id);
    }

    public function deleteMedia(Request $request, string $id, string $mediaId): Response
    {
        $media = DB::fetch('SELECT * FROM room_media WHERE id = ? AND room_type_id = ?', [(int) $mediaId, (int) $id]);
        if ($media) {
            UploadService::delete((string) $media['file_path']);
            DB::run('DELETE FROM room_media WHERE id = ?', [(int) $mediaId]);
            Session::flash('success', 'Photograph removed.');
        }
        return Response::redirect('/admin/rooms/' . $id);
    }

    public function requestSync(Request $request, string $id): Response
    {
        if (!PmsService::isConnected()) {
            Session::flash('error', 'Connect Nexuzy PMS first.');
            return Response::redirect('/admin/rooms/' . $id);
        }
        PmsService::queue('sync.request', ['scope' => 'room_types'], 'room_type', (int) $id);
        Session::flash('success', 'Sync requested. Nexuzy PMS will publish the latest room information on its next poll.');
        return Response::redirect('/admin/rooms/' . $id);
    }

    public function availability(Request $request): Response
    {
        // One row per PMS room type: earlier pairings left copies of every
        // category behind, and this table listed each copy as its own room.
        // Prefer the copy carrying the freshest published inventory.
        $roomTypes = DB::fetchAll(
            'SELECT rt.id, rt.name, rt.pms_room_type_id, rt.total_rooms FROM room_types rt
             WHERE rt.is_active = 1
               AND (rt.pms_room_type_id IS NULL OR rt.id = (
                   SELECT d.id FROM room_types d
                   WHERE d.is_active = 1 AND d.pms_room_type_id = rt.pms_room_type_id
                   ORDER BY (SELECT MAX(a.updated_at) FROM room_availability a WHERE a.room_type_id = d.id) DESC, d.id DESC
                   LIMIT 1
               ))
             ORDER BY rt.name ASC'
        );
        $snapshot = [];
        foreach ($roomTypes as $roomType) {
            $rows = DB::fetchAll(
                'SELECT stay_date, available_count, rate, updated_at FROM room_availability
                 WHERE room_type_id = ? AND stay_date BETWEEN ? AND ? ORDER BY stay_date ASC',
                [(int) $roomType['id'], App::today(), (new \DateTimeImmutable('+14 days'))->format('Y-m-d')]
            );
            $snapshot[(int) $roomType['id']] = $rows;
        }
        $latest = DB::value('SELECT MAX(updated_at) FROM room_availability');

        return $this->adminView('admin/rooms/availability', [
            'title' => 'Availability — ' . App::hotel()['name'],
            'metaDescription' => '',
            'roomTypes' => $roomTypes,
            'snapshot' => $snapshot,
            'latest' => $latest,
            'pms' => PmsService::connectionStatus(),
            'active' => 'availability',
        ]);
    }

    public function syncNow(Request $request): Response
    {
        if (!PmsService::isConnected()) {
            Session::flash('error', 'Connect Nexuzy PMS to synchronise availability.');
            return Response::redirect('/admin/availability');
        }
        PmsService::queue('sync.request', ['scope' => 'availability']);
        Session::flash('success', 'Sync requested. Nexuzy PMS collects it on its next check-in (usually within a few minutes) and publishes fresh inventory then — the website cannot pull it directly.');
        return Response::redirect('/admin/availability');
    }
}
