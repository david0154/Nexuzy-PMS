<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\Logger;

/**
 * Secure image uploads: MIME sniffing, extension allow-list, size limits,
 * random file names, optional downscale and EXIF stripping.
 */
final class UploadService
{
    private const ALLOWED = [
        'image/jpeg' => 'jpg',
        'image/png' => 'png',
        'image/webp' => 'webp',
    ];

    /**
     * @return array{ok: bool, path?: string, error?: string}
     */
    public static function image(array $file, string $folder = 'rooms', int $maxBytes = 4194304): array
    {
        if (($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            return ['ok' => false, 'error' => self::uploadError((int) ($file['error'] ?? UPLOAD_ERR_NO_FILE))];
        }
        if (!is_uploaded_file($file['tmp_name'])) {
            return ['ok' => false, 'error' => 'The upload could not be verified.'];
        }
        if (($file['size'] ?? 0) > $maxBytes) {
            return ['ok' => false, 'error' => 'The image is larger than ' . round($maxBytes / 1048576, 1) . ' MB.'];
        }
        $info = @getimagesize($file['tmp_name']);
        if (!$info || !isset(self::ALLOWED[$info['mime']])) {
            return ['ok' => false, 'error' => 'Only JPG, PNG and WebP images are accepted.'];
        }
        $finfo = new \finfo(FILEINFO_MIME_TYPE);
        $mime = (string) $finfo->file($file['tmp_name']);
        if (!isset(self::ALLOWED[$mime])) {
            return ['ok' => false, 'error' => 'The uploaded file is not a valid image.'];
        }

        $folder = preg_replace('/[^a-z0-9_-]/i', '', $folder) ?: 'rooms';
        $targetDir = NXB_PUBLIC . '/uploads/' . $folder;
        if (!is_dir($targetDir) && !@mkdir($targetDir, 0755, true)) {
            return ['ok' => false, 'error' => 'The upload folder is not writable.'];
        }
        $name = gmdate('Ymd') . '-' . bin2hex(random_bytes(8)) . '.' . self::ALLOWED[$mime];
        $target = $targetDir . '/' . $name;

        if (!move_uploaded_file($file['tmp_name'], $target)) {
            return ['ok' => false, 'error' => 'The image could not be saved.'];
        }
        @chmod($target, 0644);
        self::optimise($target, $mime, $info);
        Logger::activity('upload.image', 'upload', null, ['folder' => $folder, 'name' => $name]);

        return ['ok' => true, 'path' => 'uploads/' . $folder . '/' . $name];
    }

    /**
     * @param array<int, mixed> $info
     */
    private static function optimise(string $path, string $mime, array $info): void
    {
        if (!function_exists('imagecreatefromjpeg')) {
            return;
        }
        $maxWidth = 1800;
        $width = (int) $info[0];
        $height = (int) $info[1];
        if ($width <= $maxWidth && ($info['mime'] ?? '') !== 'image/png') {
            return;
        }
        $image = match ($mime) {
            'image/jpeg' => @imagecreatefromjpeg($path),
            'image/png' => @imagecreatefrompng($path),
            'image/webp' => function_exists('imagecreatefromwebp') ? @imagecreatefromwebp($path) : false,
            default => false,
        };
        if (!$image) {
            return;
        }
        if ($width > $maxWidth) {
            $newHeight = (int) round($height * ($maxWidth / $width));
            $resized = imagescale($image, $maxWidth, $newHeight);
            if ($resized !== false) {
                imagedestroy($image);
                $image = $resized;
            }
        }
        if ($mime === 'image/jpeg') {
            imagejpeg($image, $path, 85);
        } elseif ($mime === 'image/png') {
            imagepng($image, $path, 8);
        } elseif ($mime === 'image/webp' && function_exists('imagewebp')) {
            imagewebp($image, $path, 85);
        }
        imagedestroy($image);
    }

    public static function delete(?string $relativePath): void
    {
        if (!$relativePath || strpos($relativePath, 'uploads/') !== 0) {
            return;
        }
        $file = NXB_PUBLIC . '/' . $relativePath;
        if (is_file($file)) {
            @unlink($file);
        }
    }

    private static function uploadError(int $code): string
    {
        return match ($code) {
            UPLOAD_ERR_INI_SIZE, UPLOAD_ERR_FORM_SIZE => 'The image is too large for this server.',
            UPLOAD_ERR_PARTIAL => 'The upload was interrupted. Please try again.',
            UPLOAD_ERR_NO_FILE => 'Choose an image to upload.',
            UPLOAD_ERR_NO_TMP_DIR, UPLOAD_ERR_CANT_WRITE => 'The server could not save the upload.',
            UPLOAD_ERR_EXTENSION => 'The upload was blocked by a server extension.',
            default => 'The image could not be uploaded.',
        };
    }
}
