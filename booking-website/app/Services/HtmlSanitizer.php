<?php

declare(strict_types=1);

namespace App\Services;

/**
 * Strict allow-list HTML cleaner for administrator and guest content.
 *
 * It removes scripts, event handlers, forms, embedded objects and unsafe URL
 * schemes. When DOMDocument is unavailable on a shared host it falls back to a
 * conservative strip_tags pass with a second attribute scrub.
 */
final class HtmlSanitizer
{
    /** @var array<int, string> */
    private const ALLOWED_TAGS = [
        'p', 'br', 'strong', 'b', 'em', 'i', 'u', 'u', 'h2', 'h3', 'h4',
        'ul', 'ol', 'li', 'a', 'blockquote', 'code', 'pre', 'hr', 'span',
    ];

    /** @var array<int, string> */
    private const DROP_TAGS = ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'svg', 'math', 'link', 'meta', 'base'];

    public static function clean(string $html, bool $allowMapIframe = false): string
    {
        $html = trim($html);
        if ($html === '') {
            return '';
        }

        // The class name must be a string: on a host without the DOM extension
        // an unquoted \DOMDocument throws "Undefined constant DOMDocument".
        if (!class_exists('DOMDocument') || !class_exists('DOMXPath')) {
            return self::fallback($html, $allowMapIframe);
        }

        $previous = libxml_use_internal_errors(true);
        $doc = new \DOMDocument('1.0', 'UTF-8');
        $loaded = $doc->loadHTML(
            '<?xml encoding="UTF-8"><div id="nxb-sanitize-root">' . $html . '</div>',
            LIBXML_HTML_NOIMPLIED | LIBXML_HTML_NODEFDTD
        );
        libxml_clear_errors();
        libxml_use_internal_errors($previous);
        if (!$loaded) {
            return self::fallback($html, $allowMapIframe);
        }

        $root = $doc->documentElement;
        if (!$root || strtolower($root->tagName) !== 'div' || $root->getAttribute('id') !== 'nxb-sanitize-root') {
            $xpath = new \DOMXPath($doc);
            $found = $xpath->query('//*[@id="nxb-sanitize-root"]');
            $root = ($found && $found->length > 0) ? $found->item(0) : null;
        }
        if (!$root) {
            $body = $doc->getElementsByTagName('body')->item(0);
            if (!$body) {
                return self::fallback($html, $allowMapIframe);
            }
            $root = $body;
        }

        self::sanitizeChildren($root, $allowMapIframe);
        $output = '';
        foreach ($root->childNodes as $child) {
            $output .= $doc->saveHTML($child);
        }
        return trim($output);
    }

    private static function sanitizeChildren(\DOMNode $parent, bool $allowMapIframe): void
    {
        $children = [];
        foreach ($parent->childNodes as $child) {
            $children[] = $child;
        }
        foreach ($children as $child) {
            if ($child->nodeType === XML_TEXT_NODE) {
                continue;
            }
            if ($child->nodeType !== XML_ELEMENT_NODE) {
                $parent->removeChild($child);
                continue;
            }
            /** @var \DOMElement $child */
            $tag = strtolower($child->tagName);
            if (in_array($tag, self::DROP_TAGS, true)) {
                if ($tag === 'iframe' && $allowMapIframe && self::safeMapIframe($child)) {
                    self::cleanAttributes($child, $tag);
                    continue;
                }
                $parent->removeChild($child);
                continue;
            }
            if (!in_array($tag, self::ALLOWED_TAGS, true)) {
                // Keep the text inside unknown tags but remove the tag itself.
                self::sanitizeChildren($child, $allowMapIframe);
                while ($child->firstChild !== null) {
                    $parent->insertBefore($child->firstChild, $child);
                }
                $parent->removeChild($child);
                continue;
            }
            self::cleanAttributes($child, $tag);
            self::sanitizeChildren($child, $allowMapIframe);
        }
    }

    private static function cleanAttributes(\DOMElement $element, string $tag): void
    {
        $allowed = [];
        if ($tag === 'a') {
            $allowed = ['href', 'title'];
        } elseif ($tag === 'iframe') {
            $allowed = ['src', 'width', 'height', 'loading', 'referrerpolicy', 'allowfullscreen', 'title'];
        } elseif ($tag === 'span') {
            $allowed = ['class'];
        }

        $keep = [];
        foreach ($allowed as $name) {
            if (!$element->hasAttribute($name)) {
                continue;
            }
            $value = trim($element->getAttribute($name));
            if ($name === 'href' && !self::safeUrl($value)) {
                continue;
            }
            if ($name === 'src' && !self::safeMapUrl($value)) {
                continue;
            }
            $keep[$name] = $name === 'class'
                ? preg_replace('/[^a-zA-Z0-9_-]/', '', $value) ?? ''
                : mb_substr($value, 0, 500);
        }

        foreach (iterator_to_array($element->attributes) as $attribute) {
            $element->removeAttribute($attribute->nodeName);
        }
        foreach ($keep as $name => $value) {
            if ($value !== '') {
                $element->setAttribute($name, $value);
            }
        }
        if ($tag === 'a' && $element->hasAttribute('href')) {
            $element->setAttribute('rel', 'noopener noreferrer');
        }
    }

    private static function safeUrl(string $url): bool
    {
        $url = trim($url);
        if ($url === '' || preg_match('/[\x00-\x20\x7F]/', $url)) {
            return false;
        }
        if ($url[0] === '/' && (strlen($url) === 1 || $url[1] !== '/')) {
            return true;
        }
        return (bool) preg_match('#^(https?://|mailto:|tel:)#i', $url);
    }

    private static function safeMapUrl(string $url): bool
    {
        $url = trim($url);
        return (bool) preg_match('#^https://(www\.)?(google\.[a-z.]+/maps/|maps\.google\.[a-z.]+/)#i', $url);
    }

    private static function safeMapIframe(\DOMElement $iframe): bool
    {
        return $iframe->hasAttribute('src') && self::safeMapUrl($iframe->getAttribute('src'));
    }

    private static function fallback(string $html, bool $allowMapIframe): string
    {
        $html = preg_replace('#<(script|style|form|object|embed|svg|math)\b[^>]*>.*?</\1>#is', '', $html) ?? '';
        if (!$allowMapIframe) {
            $html = preg_replace('#<iframe\b[^>]*>.*?</iframe>#is', '', $html) ?? '';
        } else {
            $html = preg_replace_callback('#<iframe\b([^>]*)>.*?</iframe>#is', static function (array $m): string {
                if (!preg_match('/src\s*=\s*["\']([^"\']+)["\']/i', $m[1], $src) || !self::safeMapUrl($src[1])) {
                    return '';
                }
                return '<iframe src="' . htmlspecialchars($src[1], ENT_QUOTES, 'UTF-8') . '" loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe>';
            }, $html) ?? '';
        }
        $allowed = '<p><br><strong><b><em><i><u><h2><h3><h4><ul><ol><li><a><blockquote><code><pre><hr><span>';
        $html = strip_tags($html, $allowed);
        $html = preg_replace('/\s+on[a-z]+\s*=\s*(?:"[^"]*"|\'[^\']*\'|[^\s>]+)/i', '', $html) ?? '';
        $html = preg_replace('/\s+(href|src)\s*=\s*(["\'])\s*javascript:[^"\']*\2/i', ' $1="#"', $html) ?? '';
        return trim($html);
    }
}
