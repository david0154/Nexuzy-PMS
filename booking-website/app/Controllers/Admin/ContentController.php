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
use App\Core\Settings;
use App\Services\HtmlSanitizer;
use App\Services\ReviewQrService;
use App\Services\SupportInbox;
use App\Services\UploadService;
use App\Support\DiningDetails;

final class ContentController extends Controller
{
    public function pages(Request $request): Response
    {
        $pages = DB::fetchAll('SELECT * FROM pages ORDER BY sort_order ASC, id ASC');
        return $this->adminView('admin/content/pages', [
            'title' => 'Pages — ' . App::hotel()['name'],
            'metaDescription' => '',
            'pages' => $pages,
            'active' => 'pages',
        ]);
    }

    public function editPage(Request $request, string $id): Response
    {
        $page = DB::fetch('SELECT * FROM pages WHERE id = ?', [(int) $id]);
        if (!$page) {
            Session::flash('error', 'Page not found.');
            return Response::redirect('/admin/pages');
        }
        return $this->adminView('admin/content/page-edit', [
            'title' => $page['title'],
            'metaDescription' => '',
            'page' => $page,
            'active' => 'pages',
        ]);
    }

    public function createPage(Request $request): Response
    {
        $title = trim((string) $request->input('title', ''));
        $slug = strtolower(trim((string) $request->input('slug', '')));
        $slug = $slug !== '' ? preg_replace('/[^a-z0-9\-]/', '-', $slug) : strtolower(trim(preg_replace('/[^a-z0-9]+/', '-', $title), '-'));
        if ($title === '' || $slug === '') {
            Session::flash('error', 'Give the page a title.');
            return Response::redirect('/admin/pages');
        }
        if (DB::value('SELECT id FROM pages WHERE slug = ?', [$slug])) {
            Session::flash('error', 'That slug is already used.');
            return Response::redirect('/admin/pages');
        }
        $id = DB::insert('pages', [
            'slug' => $slug,
            'title' => mb_substr($title, 0, 190),
            'content' => HtmlSanitizer::clean((string) $request->input('content', '')),
            'is_published' => 1,
            'sort_order' => (int) DB::value('SELECT COALESCE(MAX(sort_order),0) + 1 FROM pages'),
        ]);
        Logger::activity('page.created', 'page', (int) $id, ['slug' => $slug]);
        Session::flash('success', 'Page created.');
        return Response::redirect('/admin/pages/' . $id);
    }

    public function updatePage(Request $request, string $id): Response
    {
        $page = DB::fetch('SELECT * FROM pages WHERE id = ?', [(int) $id]);
        if (!$page) {
            return Response::redirect('/admin/pages');
        }
        DB::update('pages', [
            'title' => mb_substr(trim((string) $request->input('title', $page['title'])), 0, 190),
            'content' => HtmlSanitizer::clean((string) $request->input('content', $page['content'])),
            'meta_title' => mb_substr(trim((string) $request->input('meta_title', '')), 0, 190) ?: null,
            'meta_description' => mb_substr(trim((string) $request->input('meta_description', '')), 0, 400) ?: null,
            'is_published' => $request->boolean('is_published') ? 1 : 0,
            'updated_at' => gmdate('Y-m-d H:i:s'),
        ], 'id = ?', [(int) $id]);
        if ((string) $page['slug'] === 'restaurant' && $request->boolean('dining_details_form')) {
            Settings::setMany([
                'dining_details_enabled' => $request->boolean('dining_details_enabled') ? '1' : '0',
                'dining_details_eyebrow' => DiningDetails::line($request->input('dining_details_eyebrow', ''), DiningDetails::MAX_EYEBROW),
                'dining_details_heading' => DiningDetails::line($request->input('dining_details_heading', ''), DiningDetails::MAX_HEADING),
                'dining_details_items' => DiningDetails::clean($request->input('dining_items', [])),
            ]);
        }
        Logger::activity('page.updated', 'page', (int) $id);
        Session::flash('success', 'Page saved.');
        return Response::redirect('/admin/pages/' . $id);
    }

    public function deletePage(Request $request, string $id): Response
    {
        $page = DB::fetch('SELECT * FROM pages WHERE id = ?', [(int) $id]);
        if ($page) {
            DB::run('DELETE FROM pages WHERE id = ?', [(int) $id]);
            Logger::activity('page.deleted', 'page', (int) $id, ['slug' => $page['slug']]);
            Session::flash('success', 'Page deleted.');
        }
        return Response::redirect('/admin/pages');
    }

    public function faqs(Request $request): Response
    {
        return $this->adminView('admin/content/faqs', [
            'title' => 'FAQ — ' . App::hotel()['name'],
            'metaDescription' => '',
            'faqs' => DB::fetchAll('SELECT * FROM faqs ORDER BY sort_order ASC, id ASC'),
            'active' => 'faq',
        ]);
    }

    public function storeFaq(Request $request): Response
    {
        $question = trim((string) $request->input('question', ''));
        $answer = trim((string) $request->input('answer', ''));
        if ($question === '' || $answer === '') {
            Session::flash('error', 'Both a question and an answer are required.');
            return Response::redirect('/admin/faq');
        }
        DB::insert('faqs', [
            'question' => mb_substr($question, 0, 255),
            'answer' => $answer,
            'is_active' => 1,
            'sort_order' => (int) DB::value('SELECT COALESCE(MAX(sort_order),0) + 1 FROM faqs'),
        ]);
        Session::flash('success', 'FAQ added.');
        return Response::redirect('/admin/faq');
    }

    public function updateFaq(Request $request, string $id): Response
    {
        DB::update('faqs', [
            'question' => mb_substr(trim((string) $request->input('question', '')), 0, 255),
            'answer' => (string) $request->input('answer', ''),
            'is_active' => $request->boolean('is_active') ? 1 : 0,
            'sort_order' => (int) $request->input('sort_order', 0),
        ], 'id = ?', [(int) $id]);
        Session::flash('success', 'FAQ updated.');
        return Response::redirect('/admin/faq');
    }

    public function deleteFaq(Request $request, string $id): Response
    {
        DB::run('DELETE FROM faqs WHERE id = ?', [(int) $id]);
        Session::flash('success', 'FAQ removed.');
        return Response::redirect('/admin/faq');
    }

    public function gallery(Request $request): Response
    {
        return $this->adminView('admin/content/gallery', [
            'title' => 'Gallery — ' . App::hotel()['name'],
            'metaDescription' => '',
            'images' => DB::fetchAll('SELECT * FROM galleries ORDER BY sort_order ASC, id ASC'),
            'active' => 'gallery',
        ]);
    }

    public function uploadGallery(Request $request): Response
    {
        $file = $request->file('image');
        if (!$file) {
            Session::flash('error', 'Choose an image to upload.');
            return Response::redirect('/admin/gallery');
        }
        $upload = UploadService::image($file, 'gallery');
        if (!$upload['ok']) {
            Session::flash('error', $upload['error'] ?? 'Upload failed.');
            return Response::redirect('/admin/gallery');
        }
        $category = (string) $request->input('category', 'hotel');
        if (!in_array($category, ['hotel', 'rooms', 'dining', 'events', 'surroundings'], true)) {
            $category = 'hotel';
        }
        DB::insert('galleries', [
            'title' => mb_substr(trim((string) $request->input('title', '')), 0, 190) ?: null,
            'image_path' => $upload['path'],
            'caption' => mb_substr(trim((string) $request->input('caption', '')), 0, 255) ?: null,
            'category' => $category,
            'is_active' => 1,
            'sort_order' => (int) DB::value('SELECT COALESCE(MAX(sort_order),0) + 1 FROM galleries'),
        ]);
        Session::flash('success', 'Photograph added to the gallery.');
        return Response::redirect('/admin/gallery');
    }

    public function deleteGallery(Request $request, string $id): Response
    {
        $image = DB::fetch('SELECT * FROM galleries WHERE id = ?', [(int) $id]);
        if ($image) {
            UploadService::delete((string) $image['image_path']);
            DB::run('DELETE FROM galleries WHERE id = ?', [(int) $id]);
            Session::flash('success', 'Photograph removed.');
        }
        return Response::redirect('/admin/gallery');
    }

    public function reviews(Request $request): Response
    {
        return $this->adminView('admin/content/reviews', [
            'title' => 'Guest reviews — ' . App::hotel()['name'],
            'metaDescription' => '',
            'reviews' => DB::fetchAll('SELECT * FROM guest_reviews ORDER BY id DESC LIMIT 200'),
            'active' => 'reviews',
        ]);
    }

    public function approveReview(Request $request, string $id): Response
    {
        DB::run("UPDATE guest_reviews SET status = 'approved', updated_at = UTC_TIMESTAMP() WHERE id = ?", [(int) $id]);
        ReviewQrService::notifyStatus((int) $id, 'approved');
        Logger::activity('review.approved', 'guest_review', (int) $id);
        Session::flash('success', 'Review published on the website.');
        return Response::redirect('/admin/reviews');
    }

    public function rejectReview(Request $request, string $id): Response
    {
        DB::run("UPDATE guest_reviews SET status = 'rejected', updated_at = UTC_TIMESTAMP() WHERE id = ?", [(int) $id]);
        ReviewQrService::notifyStatus((int) $id, 'rejected');
        Session::flash('success', 'Review hidden.');
        return Response::redirect('/admin/reviews');
    }

    public function deleteReview(Request $request, string $id): Response
    {
        $review = DB::fetch('SELECT * FROM guest_reviews WHERE id = ?', [(int) $id]);
        ReviewQrService::notifyStatus((int) $id, 'deleted');
        if ($review && !empty($review['photo_path'])) {
            UploadService::delete((string) $review['photo_path']);
        }
        DB::run('DELETE FROM guest_reviews WHERE id = ?', [(int) $id]);
        Session::flash('success', 'Review deleted.');
        return Response::redirect('/admin/reviews');
    }

    public function testimonials(Request $request): Response
    {
        return $this->adminView('admin/content/testimonials', [
            'title' => 'Testimonials — ' . App::hotel()['name'],
            'metaDescription' => '',
            'testimonials' => DB::fetchAll('SELECT * FROM testimonials ORDER BY sort_order ASC, id ASC'),
            'active' => 'testimonials',
        ]);
    }

    public function storeTestimonial(Request $request): Response
    {
        $name = trim((string) $request->input('guest_name', ''));
        $body = trim((string) $request->input('body', ''));
        if ($name === '' || $body === '') {
            Session::flash('error', 'A guest name and the testimonial text are required.');
            return Response::redirect('/admin/testimonials');
        }
        DB::insert('testimonials', [
            'guest_name' => mb_substr($name, 0, 120),
            'location' => mb_substr(trim((string) $request->input('guest_location', '')), 0, 120) ?: null,
            'rating' => min(5, max(1, (int) $request->input('rating', 5))),
            'message' => $body,
            'stay_date' => mb_substr(trim((string) $request->input('stay_date', '')), 0, 40) ?: null,
            'is_active' => 1,
            'sort_order' => (int) DB::value('SELECT COALESCE(MAX(sort_order),0) + 1 FROM testimonials'),
        ]);
        Session::flash('success', 'Testimonial added.');
        return Response::redirect('/admin/testimonials');
    }

    public function deleteTestimonial(Request $request, string $id): Response
    {
        DB::run('DELETE FROM testimonials WHERE id = ?', [(int) $id]);
        Session::flash('success', 'Testimonial removed.');
        return Response::redirect('/admin/testimonials');
    }

    public function amenities(Request $request): Response
    {
        return $this->adminView('admin/content/amenities', [
            'title' => 'Amenities — ' . App::hotel()['name'],
            'metaDescription' => '',
            'amenities' => DB::fetchAll('SELECT * FROM amenities ORDER BY sort_order ASC, id ASC'),
            'active' => 'amenities',
        ]);
    }

    public function storeAmenity(Request $request): Response
    {
        $name = trim((string) $request->input('name', ''));
        if ($name === '') {
            Session::flash('error', 'Give the amenity a name.');
            return Response::redirect('/admin/amenities');
        }
        DB::insert('amenities', [
            'name' => mb_substr($name, 0, 120),
            'icon' => mb_substr(trim((string) $request->input('icon', '')), 0, 40) ?: 'star',
            'description' => mb_substr(trim((string) $request->input('description', '')), 0, 255) ?: null,
            'is_active' => 1,
            'sort_order' => (int) DB::value('SELECT COALESCE(MAX(sort_order),0) + 1 FROM amenities'),
        ]);
        Session::flash('success', 'Amenity added.');
        return Response::redirect('/admin/amenities');
    }

    public function deleteAmenity(Request $request, string $id): Response
    {
        DB::run('DELETE FROM amenities WHERE id = ?', [(int) $id]);
        Session::flash('success', 'Amenity removed.');
        return Response::redirect('/admin/amenities');
    }
}
