<?php

declare(strict_types=1);

namespace App\Services;

/**
 * Small PDF writer (PDF 1.4) for booking documents, receipts and vouchers.
 *
 * No external library and no shell command is required, which keeps the cPanel
 * ZIP self-contained. Coordinates are given with a top-left origin.
 */
final class PdfBuilder
{
    private const PAGE_WIDTH = 595.28;
    private const PAGE_HEIGHT = 841.89;

    /** Helvetica advance widths (1/1000 em) for ASCII 32-126. */
    private const WIDTHS = [
        278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
        556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
        1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
        667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
        333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
        556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
    ];

    /** @var array<int, array{content: string, images: array<int, string>}> */
    private array $pages = [];

    /** @var array<int, array{name: string, data: string, width: int, height: int}> */
    private array $images = [];

    private string $content = '';
    private string $font = 'F1';
    private float $fontSize = 11;
    private float $cursorY = 60;
    private float $left = 48;
    private float $right = 48;

    public function __construct()
    {
        $this->addPage();
    }

    public function addPage(): void
    {
        if ($this->content !== '') {
            $this->pages[] = ['content' => $this->content, 'images' => []];
        }
        $this->content = '';
        $this->cursorY = 60;
    }

    public function pageWidth(): float
    {
        return self::PAGE_WIDTH;
    }

    public function pageHeight(): float
    {
        return self::PAGE_HEIGHT;
    }

    public function contentWidth(): float
    {
        return self::PAGE_WIDTH - $this->left - $this->right;
    }

    public function setMargins(float $left, float $right): void
    {
        $this->left = $left;
        $this->right = $right;
    }

    public function setFont(string $style = 'regular', float $size = 11): void
    {
        $this->font = strtolower($style) === 'bold' ? 'F2' : 'F1';
        $this->fontSize = $size;
    }

    public function text(float $x, float $y, string $text, ?float $size = null, ?string $style = null, ?array $color = null): void
    {
        $size = $size ?? $this->fontSize;
        $font = $style !== null ? (strtolower($style) === 'bold' ? 'F2' : 'F1') : $this->font;
        $color = $color ?? [0.11, 0.13, 0.16];
        $encoded = $this->encode($text);
        $this->content .= sprintf(
            "BT /%s %.2F Tf %.3F %.3F %.3F rg %.2F %.2F Td (%s) Tj ET\n",
            $font,
            $size,
            $color[0],
            $color[1],
            $color[2],
            $x,
            self::PAGE_HEIGHT - $y,
            $encoded
        );
    }

    public function textRight(float $rightX, float $y, string $text, ?float $size = null, ?string $style = null, ?array $color = null): void
    {
        $size = $size ?? $this->fontSize;
        $width = $this->width($text, $size, $style);
        $this->text($rightX - $width, $y, $text, $size, $style, $color);
    }

    public function textCenter(float $centerX, float $y, string $text, ?float $size = null, ?string $style = null, ?array $color = null): void
    {
        $size = $size ?? $this->fontSize;
        $width = $this->width($text, $size, $style);
        $this->text($centerX - $width / 2, $y, $text, $size, $style, $color);
    }

    /**
     * Writes wrapped text and returns the next baseline y.
     */
    public function paragraph(float $x, float $y, string $text, float $size = 10, float $lineHeight = 14, string $style = 'regular', float $maxWidth = 0, ?array $color = null): float
    {
        $maxWidth = $maxWidth > 0 ? $maxWidth : $this->contentWidth();
        $lines = $this->wrap($text, $maxWidth, $size, $style);
        foreach ($lines as $line) {
            $this->text($x, $y, $line, $size, $style, $color);
            $y += $lineHeight;
        }
        return $y;
    }

    /** @return array<int, string> */
    public function wrap(string $text, float $maxWidth, float $size, string $style = 'regular'): array
    {
        $lines = [];
        foreach (preg_split('/\r\n|\r|\n/', $text) as $paragraph) {
            if (trim($paragraph) === '') {
                $lines[] = '';
                continue;
            }
            $words = preg_split('/\s+/', trim($paragraph)) ?: [];
            $current = '';
            foreach ($words as $word) {
                $candidate = $current === '' ? $word : $current . ' ' . $word;
                if ($this->width($candidate, $size, $style) <= $maxWidth || $current === '') {
                    $current = $candidate;
                } else {
                    $lines[] = $current;
                    $current = $word;
                }
            }
            if ($current !== '') {
                $lines[] = $current;
            }
        }
        return $lines;
    }

    public function width(string $text, float $size = 11, string $style = 'regular'): float
    {
        $total = 0;
        $length = strlen($text);
        for ($i = 0; $i < $length; $i++) {
            $code = ord($text[$i]);
            $w = $code >= 32 && $code <= 126 ? self::WIDTHS[$code - 32] : 556;
            $total += $w;
        }
        $factor = strtolower($style) === 'bold' ? $size * 1.03 : $size;
        return $total / 1000 * $factor;
    }

    public function line(float $x1, float $y1, float $x2, float $y2, float $width = 0.7, array $color = [0.85, 0.87, 0.89]): void
    {
        $this->content .= sprintf(
            "%.3F %.3F %.3F RG %.2F w %.2F %.2F m %.2F %.2F l S\n",
            $color[0],
            $color[1],
            $color[2],
            $width,
            $x1,
            self::PAGE_HEIGHT - $y1,
            $x2,
            self::PAGE_HEIGHT - $y2
        );
    }

    public function rect(float $x, float $y, float $w, float $h, array $fill, ?array $stroke = null): void
    {
        $this->content .= sprintf(
            "%.3F %.3F %.3F rg %.2F %.2F %.2F %.2F re f\n",
            $fill[0],
            $fill[1],
            $fill[2],
            $x,
            self::PAGE_HEIGHT - $y - $h,
            $w,
            $h
        );
        if ($stroke !== null) {
            $this->content .= sprintf(
                "%.3F %.3F %.3F RG %.2F %.2F %.2F %.2F re S\n",
                $stroke[0],
                $stroke[1],
                $stroke[2],
                $x,
                self::PAGE_HEIGHT - $y - $h,
                $w,
                $h
            );
        }
    }

    public function roundRect(float $x, float $y, float $w, float $h, array $fill): void
    {
        $r = 6;
        $this->content .= sprintf("%.3F %.3F %.3F rg\n", $fill[0], $fill[1], $fill[2]);
        $this->content .= sprintf("%.2F %.2F m ", $x + $r, self::PAGE_HEIGHT - $y);
        $this->content .= sprintf("%.2F %.2F l ", $x + $w - $r, self::PAGE_HEIGHT - $y);
        $this->content .= sprintf("%.2F %.2F %.2F %.2F %.2F %.2F c ", $x + $w, self::PAGE_HEIGHT - $y, $x + $w, self::PAGE_HEIGHT - $y - $r, $x + $w, self::PAGE_HEIGHT - $y - $r);
        $this->content .= sprintf("%.2F %.2F l ", $x + $w, self::PAGE_HEIGHT - $y - $h + $r);
        $this->content .= sprintf("%.2F %.2F %.2F %.2F %.2F %.2F c ", $x + $w, self::PAGE_HEIGHT - $y - $h, $x + $w, self::PAGE_HEIGHT - $y - $h, $x + $w - $r, self::PAGE_HEIGHT - $y - $h);
        $this->content .= sprintf("%.2F %.2F l ", $x + $r, self::PAGE_HEIGHT - $y - $h);
        $this->content .= sprintf("%.2F %.2F %.2F %.2F %.2F %.2F c ", $x, self::PAGE_HEIGHT - $y - $h, $x, self::PAGE_HEIGHT - $y - $h, $x, self::PAGE_HEIGHT - $y - $h + $r);
        $this->content .= sprintf("%.2F %.2F l ", $x, self::PAGE_HEIGHT - $y);
        $this->content .= sprintf("%.2F %.2F %.2F %.2F %.2F %.2F c ", $x, self::PAGE_HEIGHT - $y, $x, self::PAGE_HEIGHT - $y, $x + $r, self::PAGE_HEIGHT - $y);
        $this->content .= "f\n";
    }

    /**
     * Draws a QR code (vector squares) when the text fits a supported version.
     */
    public function qr(string $text, float $x, float $y, float $size, array $color = [0.06, 0.09, 0.12]): bool
    {
        $matrix = QrCode::matrix($text);
        if ($matrix === null) {
            return false;
        }
        $modules = count($matrix);
        $module = $size / $modules;
        $this->content .= sprintf("%.3F %.3F %.3F rg\n", $color[0], $color[1], $color[2]);
        for ($row = 0; $row < $modules; $row++) {
            for ($col = 0; $col < $modules; $col++) {
                if (!$matrix[$row][$col]) {
                    continue;
                }
                $this->content .= sprintf(
                    "%.2F %.2F %.2F %.2F re f\n",
                    $x + $col * $module,
                    self::PAGE_HEIGHT - $y - ($row + 1) * $module,
                    $module + 0.15,
                    $module + 0.15
                );
            }
        }
        return true;
    }

    public function imageJpeg(string $jpegBytes, float $x, float $y, float $width, float $height): bool
    {
        $info = @getimagesizefromstring($jpegBytes);
        if (!$info) {
            return false;
        }
        $name = 'Im' . (count($this->images) + 1);
        $this->images[] = [
            'name' => $name,
            'data' => $jpegBytes,
            'width' => (int) $info[0],
            'height' => (int) $info[1],
        ];
        $this->content .= sprintf(
            "q %.2F 0 0 %.2F %.2F %.2F cm /%s Do Q\n",
            $width,
            $height,
            $x,
            self::PAGE_HEIGHT - $y - $height,
            $name
        );
        return true;
    }

    public function getCursorY(): float
    {
        return $this->cursorY;
    }

    public function setCursorY(float $y): void
    {
        $this->cursorY = $y;
    }

    /**
     * @return string raw PDF bytes
     */
    public function output(string $title = 'Document', string $author = 'Nexuzy Booking'): string
    {
        if ($this->content !== '') {
            $this->pages[] = ['content' => $this->content, 'images' => []];
            $this->content = '';
        }
        if (!$this->pages) {
            $this->pages[] = ['content' => '', 'images' => []];
        }

        $objects = [];
        $objectId = 1;

        // Reserve object ids.
        $catalogId = $objectId++;
        $pagesId = $objectId++;
        $fontRegular = $objectId++;
        $fontBold = $objectId++;
        $pageIds = [];
        foreach ($this->pages as $page) {
            $pageIds[] = $objectId++; // page object
            $objectId++; // content stream
        }
        $imageIds = [];
        foreach ($this->images as $image) {
            $imageIds[] = $objectId++;
        }

        $objects[$catalogId] = "<< /Type /Catalog /Pages $pagesId 0 R >>";
        $objects[$fontRegular] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
        $objects[$fontBold] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";

        $kids = implode(' ', array_map(static fn ($id) => $id . ' 0 R', $pageIds));
        $objects[$pagesId] = "<< /Type /Pages /Kids [$kids] /Count " . count($pageIds) . " >>";

        foreach ($this->pages as $index => $page) {
            $pageId = $pageIds[$index];
            $streamId = $pageId + 1;
            $xobj = '';
            if ($index === 0 && $imageIds) {
                $parts = [];
                foreach ($this->images as $i => $image) {
                    $parts[] = '/' . $image['name'] . ' ' . $imageIds[$i] . ' 0 R';
                }
                $xobj = ' /XObject << ' . implode(' ', $parts) . ' >>';
            }
            $objects[$pageId] = "<< /Type /Page /Parent $pagesId 0 R /MediaBox [0 0 595.28 841.89]"
                . " /Resources << /Font << /F1 $fontRegular 0 R /F2 $fontBold 0 R >>$xobj >>"
                . " /Contents $streamId 0 R >>";
            $content = $page['content'];
            $objects[$streamId] = "<< /Length " . strlen($content) . " >>\nstream\n" . $content . "\nendstream";
        }

        foreach ($this->images as $i => $image) {
            $id = $imageIds[$i];
            $objects[$id] = "<< /Type /XObject /Subtype /Image /Width " . $image['width']
                . " /Height " . $image['height']
                . " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length "
                . strlen($image['data']) . " >>\nstream\n" . $image['data'] . "\nendstream";
        }

        $infoId = $objectId++;
        $objects[$infoId] = "<< /Title (" . $this->encode($title) . ") /Author (" . $this->encode($author)
            . ") /Producer (Nexuzy Booking / Nexuzy Lab) /Creator (Nexuzy Booking) >>";

        $pdf = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
        $offsets = [];
        for ($id = 1; $id <= $infoId; $id++) {
            if (!isset($objects[$id])) {
                continue;
            }
            $offsets[$id] = strlen($pdf);
            $pdf .= $id . " 0 obj\n" . $objects[$id] . "\nendobj\n";
        }
        $xrefOffset = strlen($pdf);
        $pdf .= "xref\n0 " . ($infoId + 1) . "\n";
        $pdf .= "0000000000 65535 f \n";
        for ($id = 1; $id <= $infoId; $id++) {
            $pdf .= isset($offsets[$id])
                ? sprintf("%010d 00000 n \n", $offsets[$id])
                : "0000000000 65535 f \n";
        }
        $pdf .= "trailer\n<< /Size " . ($infoId + 1) . " /Root $catalogId 0 R /Info $infoId 0 R >>\n";
        $pdf .= "startxref\n" . $xrefOffset . "\n%%EOF\n";
        return $pdf;
    }

    private function encode(string $text): string
    {
        // Helvetica uses WinAnsi, so the rupee sign and typographic symbols are
        // replaced with ASCII equivalents before encoding.
        $text = strtr($text, [
            '₹' => 'Rs. ',
            '−' => '-',
            '–' => '-',
            '—' => '-',
            '·' => '|',
            '’' => "'",
            '‘' => "'",
            '“' => '"',
            '”' => '"',
            '…' => '...',
        ]);
        $converted = @iconv('UTF-8', 'Windows-1252//TRANSLIT', $text);
        if ($converted === false) {
            $converted = preg_replace('/[^\x20-\x7E]/', '?', $text) ?? '';
        }
        return str_replace(['\\', '(', ')', "\r", "\n"], ['\\\\', '\\(', '\\)', '', ' '], $converted);
    }
}
