<?php

declare(strict_types=1);

namespace App\Services;

/**
 * Byte-mode QR encoder (versions 1-9, error correction level M).
 *
 * Used for the verification QR on booking vouchers and receipts. Keeping this
 * in-house avoids a Composer dependency on shared cPanel hosting.
 */
final class QrCode
{
    /** version => [ec codewords per block, [[block count, data codewords each], ...], total data codewords] */
    private const SPEC = [
        1 => [10, [[1, 16]], 16],
        2 => [16, [[1, 28]], 28],
        3 => [26, [[1, 44]], 44],
        4 => [18, [[2, 32]], 64],
        5 => [24, [[2, 43]], 86],
        6 => [16, [[4, 27]], 108],
        7 => [18, [[4, 31]], 124],
        8 => [22, [[2, 38], [2, 39]], 154],
        9 => [22, [[3, 36], [2, 37]], 182],
    ];

    private const ALIGNMENT = [
        1 => [],
        2 => [6, 18],
        3 => [6, 22],
        4 => [6, 26],
        5 => [6, 30],
        6 => [6, 34],
        7 => [6, 22, 38],
        8 => [6, 24, 42],
        9 => [6, 26, 46],
    ];

    /** @var array<int, int> */
    private static array $exp = [];
    /** @var array<int, int> */
    private static array $log = [];

    /**
     * @return array<int, array<int, bool>>|null matrix[row][col]
     */
    public static function matrix(string $text): ?array
    {
        $bytes = array_values(unpack('C*', $text) ?: []);
        $length = count($bytes);
        $version = null;
        foreach (self::SPEC as $candidate => [, , $dataCodewords]) {
            if ($length + 2 <= $dataCodewords) {
                $version = $candidate;
                break;
            }
        }
        if ($version === null) {
            return null;
        }

        [$eccPerBlock, $blockGroups, $dataCodewords] = self::SPEC[$version];
        $size = 17 + 4 * $version;

        // 1. Data bits: mode 0100, 8-bit length, payload, terminator, padding.
        $bits = '0100';
        $bits .= str_pad(decbin($length), 8, '0', STR_PAD_LEFT);
        foreach ($bytes as $byte) {
            $bits .= str_pad(decbin($byte), 8, '0', STR_PAD_LEFT);
        }
        $capacityBits = $dataCodewords * 8;
        $bits .= str_repeat('0', min(4, $capacityBits - strlen($bits)));
        if (strlen($bits) % 8 !== 0) {
            $bits .= str_repeat('0', 8 - strlen($bits) % 8);
        }
        $dataBytes = [];
        for ($i = 0; $i < strlen($bits); $i += 8) {
            $dataBytes[] = bindec(substr($bits, $i, 8));
        }
        $pad = [0xEC, 0x11];
        $padIndex = 0;
        while (count($dataBytes) < $dataCodewords) {
            $dataBytes[] = $pad[$padIndex % 2];
            $padIndex++;
        }

        // 2. Split into blocks, add Reed-Solomon ECC, interleave. Versions 8
        // and 9 use two block groups with different data lengths.
        $dataBlocks = [];
        $eccBlocks = [];
        $offset = 0;
        foreach ($blockGroups as [$count, $blockDataSize]) {
            for ($b = 0; $b < $count; $b++) {
                $chunk = array_slice($dataBytes, $offset, $blockDataSize);
                $offset += $blockDataSize;
                $dataBlocks[] = $chunk;
                $eccBlocks[] = self::reedSolomon($chunk, $eccPerBlock);
            }
        }
        $maxData = 0;
        foreach ($dataBlocks as $block) {
            $maxData = max($maxData, count($block));
        }
        $final = [];
        for ($i = 0; $i < $maxData; $i++) {
            foreach ($dataBlocks as $block) {
                if (isset($block[$i])) {
                    $final[] = $block[$i];
                }
            }
        }
        for ($i = 0; $i < $eccPerBlock; $i++) {
            foreach ($eccBlocks as $block) {
                $final[] = $block[$i];
            }
        }

        // 3. Build the module matrix.
        $matrix = array_fill(0, $size, array_fill(0, $size, false));
        $function = array_fill(0, $size, array_fill(0, $size, false));

        self::drawFinder($matrix, $function, 0, 0, $size);
        self::drawFinder($matrix, $function, $size - 7, 0, $size);
        self::drawFinder($matrix, $function, 0, $size - 7, $size);

        for ($i = 8; $i < $size - 8; $i++) {
            $dark = $i % 2 === 0;
            $matrix[6][$i] = $dark;
            $function[6][$i] = true;
            $matrix[$i][6] = $dark;
            $function[$i][6] = true;
        }

        foreach (self::ALIGNMENT[$version] as $cy) {
            foreach (self::ALIGNMENT[$version] as $cx) {
                $nearFinder = ($cx <= 8 && $cy <= 8) || ($cx <= 8 && $cy >= $size - 9) || ($cx >= $size - 9 && $cy <= 8);
                if ($nearFinder) {
                    continue;
                }
                for ($dy = -2; $dy <= 2; $dy++) {
                    for ($dx = -2; $dx <= 2; $dx++) {
                        $x = $cx + $dx;
                        $y = $cy + $dy;
                        $matrix[$y][$x] = (max(abs($dx), abs($dy)) !== 1);
                        $function[$y][$x] = true;
                    }
                }
            }
        }

        // Reserve the format information area.
        for ($i = 0; $i <= 8; $i++) {
            if (!$function[8][$i]) {
                $function[8][$i] = true;
                $matrix[8][$i] = false;
            }
            if (!$function[$i][8]) {
                $function[$i][8] = true;
                $matrix[$i][8] = false;
            }
        }
        for ($i = 0; $i < 8; $i++) {
            $function[8][$size - 1 - $i] = true;
            $matrix[8][$size - 1 - $i] = false;
            $function[$size - 1 - $i][8] = true;
            $matrix[$size - 1 - $i][8] = false;
        }
        // Dark module.
        $matrix[$size - 8][8] = true;
        $function[$size - 8][8] = true;

        // Versions 7 and above carry an 18-bit version block near the top-right
        // and bottom-left finders. Reserve and write it so scanners read the
        // larger symbols correctly.
        if ($version >= 7) {
            $rem = $version;
            for ($i = 0; $i < 12; $i++) {
                $rem = ($rem << 1) ^ (($rem >> 11) * 0x1F25);
            }
            $versionBits = ($version << 12) | $rem;
            for ($i = 0; $i < 18; $i++) {
                $bit = (($versionBits >> $i) & 1) === 1;
                $a = $size - 11 + ($i % 3);
                $b = intdiv($i, 3);
                $matrix[$b][$a] = $bit;
                $function[$b][$a] = true;
                $matrix[$a][$b] = $bit;
                $function[$a][$b] = true;
            }
        }

        // 4. Place the interleaved codewords in the zig-zag pattern.
        $bitIndex = 0;
        $totalBits = count($final) * 8;
        $upward = true;
        for ($right = $size - 1; $right >= 1; $right -= 2) {
            if ($right === 6) {
                $right = 5;
            }
            for ($vert = 0; $vert < $size; $vert++) {
                $y = $upward ? $size - 1 - $vert : $vert;
                for ($col = 0; $col < 2; $col++) {
                    $x = $right - $col;
                    if ($function[$y][$x]) {
                        continue;
                    }
                    $bit = false;
                    if ($bitIndex < $totalBits) {
                        $byte = $final[intdiv($bitIndex, 8)];
                        $bit = (($byte >> (7 - $bitIndex % 8)) & 1) === 1;
                    }
                    $matrix[$y][$x] = $bit;
                    $bitIndex++;
                }
            }
            $upward = !$upward;
        }

        // 5. Choose the mask with the lowest penalty and write the format info.
        $best = null;
        $bestPenalty = PHP_INT_MAX;
        for ($mask = 0; $mask < 8; $mask++) {
            $candidate = $matrix;
            for ($y = 0; $y < $size; $y++) {
                for ($x = 0; $x < $size; $x++) {
                    if ($function[$y][$x]) {
                        continue;
                    }
                    if (self::maskCondition($mask, $y, $x)) {
                        $candidate[$y][$x] = !$candidate[$y][$x];
                    }
                }
            }
            self::writeFormat($candidate, $size, $mask);
            $penalty = self::penalty($candidate, $size);
            if ($penalty < $bestPenalty) {
                $bestPenalty = $penalty;
                $best = $candidate;
            }
        }

        return $best;
    }

    private static function drawFinder(array &$matrix, array &$function, int $left, int $top, int $size): void
    {
        for ($dy = -1; $dy <= 7; $dy++) {
            for ($dx = -1; $dx <= 7; $dx++) {
                $x = $left + $dx;
                $y = $top + $dy;
                if ($x < 0 || $y < 0 || $x >= $size || $y >= $size) {
                    continue;
                }
                $inPattern = $dx >= 0 && $dx <= 6 && $dy >= 0 && $dy <= 6;
                $dark = $inPattern && (
                    $dx === 0 || $dx === 6 || $dy === 0 || $dy === 6
                    || ($dx >= 2 && $dx <= 4 && $dy >= 2 && $dy <= 4)
                );
                $matrix[$y][$x] = $dark;
                $function[$y][$x] = true;
            }
        }
    }

    private static function writeFormat(array &$matrix, int $size, int $mask): void
    {
        $format = self::formatBits($mask);
        for ($i = 0; $i <= 14; $i++) {
            $bit = (($format >> $i) & 1) === 1;
            if ($i < 6) {
                $matrix[$i][8] = $bit;
            } elseif ($i === 6) {
                $matrix[7][8] = $bit;
            } elseif ($i === 7) {
                $matrix[8][8] = $bit;
            } elseif ($i === 8) {
                $matrix[8][7] = $bit;
            } else {
                $matrix[8][14 - $i] = $bit;
            }
        }
        for ($i = 0; $i <= 7; $i++) {
            $matrix[8][$size - 1 - $i] = (($format >> $i) & 1) === 1;
        }
        for ($i = 8; $i <= 14; $i++) {
            $matrix[$size - 15 + $i][8] = (($format >> $i) & 1) === 1;
        }
        $matrix[$size - 8][8] = true;
    }

    private static function formatBits(int $mask): int
    {
        // Error correction level M = 00.
        $data = ($mask & 0x07);
        $rem = $data << 10;
        $degree = self::bitLength($rem);
        while ($degree >= 11) {
            $rem ^= 0x537 << ($degree - 11);
            $degree = self::bitLength($rem);
        }
        return (($data << 10) | $rem) ^ 0x5412;
    }

    private static function bitLength(int $value): int
    {
        $length = 0;
        while ($value > 0) {
            $length++;
            $value >>= 1;
        }
        return $length;
    }

    private static function maskCondition(int $mask, int $y, int $x): bool
    {
        return match ($mask) {
            0 => ($y + $x) % 2 === 0,
            1 => $y % 2 === 0,
            2 => $x % 3 === 0,
            3 => ($y + $x) % 3 === 0,
            4 => (intdiv($y, 2) + intdiv($x, 3)) % 2 === 0,
            5 => (($y * $x) % 2) + (($y * $x) % 3) === 0,
            6 => (((($y * $x) % 2) + (($y * $x) % 3)) % 2) === 0,
            7 => (((($y + $x) % 2) + (($y * $x) % 3)) % 2) === 0,
            default => false,
        };
    }

    private static function penalty(array $matrix, int $size): int
    {
        $penalty = 0;

        // Rule 1: runs of five or more.
        for ($y = 0; $y < $size; $y++) {
            $run = 1;
            for ($x = 1; $x < $size; $x++) {
                if ($matrix[$y][$x] === $matrix[$y][$x - 1]) {
                    $run++;
                } else {
                    if ($run >= 5) {
                        $penalty += 3 + ($run - 5);
                    }
                    $run = 1;
                }
            }
            if ($run >= 5) {
                $penalty += 3 + ($run - 5);
            }
        }
        for ($x = 0; $x < $size; $x++) {
            $run = 1;
            for ($y = 1; $y < $size; $y++) {
                if ($matrix[$y][$x] === $matrix[$y - 1][$x]) {
                    $run++;
                } else {
                    if ($run >= 5) {
                        $penalty += 3 + ($run - 5);
                    }
                    $run = 1;
                }
            }
            if ($run >= 5) {
                $penalty += 3 + ($run - 5);
            }
        }

        // Rule 2: 2x2 blocks.
        for ($y = 0; $y < $size - 1; $y++) {
            for ($x = 0; $x < $size - 1; $x++) {
                $value = $matrix[$y][$x];
                if ($matrix[$y][$x + 1] === $value && $matrix[$y + 1][$x] === $value && $matrix[$y + 1][$x + 1] === $value) {
                    $penalty += 3;
                }
            }
        }

        // Rule 3: finder-like 1011101 sequences.
        $patternA = [true, false, true, true, true, false, true, false, false, false, false];
        $patternB = array_reverse($patternA);
        for ($y = 0; $y < $size; $y++) {
            for ($x = 0; $x <= $size - 11; $x++) {
                $rowSlice = array_slice($matrix[$y], $x, 11);
                if ($rowSlice === $patternA || $rowSlice === $patternB) {
                    $penalty += 40;
                }
            }
        }
        for ($x = 0; $x < $size; $x++) {
            for ($y = 0; $y <= $size - 11; $y++) {
                $colSlice = [];
                for ($k = 0; $k < 11; $k++) {
                    $colSlice[] = $matrix[$y + $k][$x];
                }
                if ($colSlice === $patternA || $colSlice === $patternB) {
                    $penalty += 40;
                }
            }
        }

        // Rule 4: dark/light balance.
        $dark = 0;
        foreach ($matrix as $row) {
            foreach ($row as $module) {
                if ($module) {
                    $dark++;
                }
            }
        }
        $percent = $dark * 100 / ($size * $size);
        $penalty += (int) (floor(abs($percent - 50) / 5) * 10);

        return $penalty;
    }

    /** @return array<int, int> */
    private static function reedSolomon(array $data, int $degree): array
    {
        self::initTables();
        $generator = self::generator($degree);
        $remainder = array_fill(0, $degree, 0);
        foreach ($data as $byte) {
            $factor = $byte ^ $remainder[0];
            array_shift($remainder);
            $remainder[] = 0;
            for ($i = 0; $i < $degree; $i++) {
                $remainder[$i] ^= self::multiply($generator[$i], $factor);
            }
        }
        return $remainder;
    }

    /** @return array<int, int> */
    private static function generator(int $degree): array
    {
        $poly = [1];
        for ($i = 0; $i < $degree; $i++) {
            $next = array_fill(0, count($poly) + 1, 0);
            foreach ($poly as $j => $coefficient) {
                $next[$j] ^= $coefficient;
                $next[$j + 1] ^= self::multiply($coefficient, self::$exp[$i] ?? 0);
            }
            $poly = $next;
        }
        array_shift($poly);
        return array_values($poly);
    }

    private static function multiply(int $a, int $b): int
    {
        if ($a === 0 || $b === 0) {
            return 0;
        }
        return self::$exp[(self::$log[$a] + self::$log[$b]) % 255];
    }

    private static function initTables(): void
    {
        if (self::$exp !== []) {
            return;
        }
        $value = 1;
        for ($i = 0; $i < 255; $i++) {
            self::$exp[$i] = $value;
            self::$log[$value] = $i;
            $value <<= 1;
            if ($value & 0x100) {
                $value ^= 0x11D;
            }
        }
        for ($i = 255; $i < 512; $i++) {
            self::$exp[$i] = self::$exp[$i - 255];
        }
    }
}
