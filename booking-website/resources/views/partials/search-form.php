<?php
/**
 * @var string|null $checkIn
 * @var string|null $checkOut
 * @var int|null $adults
 * @var int|null $children
 * @var int|null $roomCount
 * @var string|null $variant
 * @var string|null $acPreference
 */
$variant = $variant ?? 'hero';
$acPreference = in_array(($acPreference ?? ''), ['ac', 'non_ac'], true) ? (string) $acPreference : '';
$checkIn = $checkIn ?? App\Core\App::today();
$checkOut = $checkOut ?? (new DateTimeImmutable($checkIn))->modify('+1 day')->format('Y-m-d');
$adults = $adults ?? 2;
$children = $children ?? 0;
$roomCount = $roomCount ?? 1;
$today = App\Core\App::today();
?>
<form class="search-form search-form--<?= e($variant) ?>" action="<?= e(url('rooms')) ?>" method="get" data-search-form>
    <div class="search-form__field">
        <label for="sf-checkin">Check-in</label>
        <input type="date" id="sf-checkin" name="check_in" value="<?= e($checkIn) ?>" min="<?= e($today) ?>" required data-checkin>
    </div>
    <div class="search-form__field">
        <label for="sf-checkout">Check-out</label>
        <input type="date" id="sf-checkout" name="check_out" value="<?= e($checkOut) ?>" min="<?= e($today) ?>" required data-checkout>
    </div>
    <div class="search-form__field">
        <label for="sf-adults">Adults</label>
        <select id="sf-adults" name="adults">
            <?php for ($i = 1; $i <= 8; $i++): ?>
                <option value="<?= $i ?>" <?= $i === (int) $adults ? 'selected' : '' ?>><?= $i ?></option>
            <?php endfor; ?>
        </select>
    </div>
    <div class="search-form__field">
        <label for="sf-children">Children</label>
        <select id="sf-children" name="children">
            <?php for ($i = 0; $i <= 6; $i++): ?>
                <option value="<?= $i ?>" <?= $i === (int) $children ? 'selected' : '' ?>><?= $i ?></option>
            <?php endfor; ?>
        </select>
    </div>
    <div class="search-form__field">
        <label for="sf-rooms">Rooms</label>
        <select id="sf-rooms" name="rooms">
            <?php for ($i = 1; $i <= 5; $i++): ?>
                <option value="<?= $i ?>" <?= $i === (int) $roomCount ? 'selected' : '' ?>><?= $i ?></option>
            <?php endfor; ?>
        </select>
    </div>
    <div class="search-form__field">
        <label for="sf-ac">Room cooling</label>
        <select id="sf-ac" name="ac_preference">
            <option value="" <?= $acPreference === '' ? 'selected' : '' ?>>AC or Non-AC</option>
            <option value="ac" <?= $acPreference === 'ac' ? 'selected' : '' ?>>AC</option>
            <option value="non_ac" <?= $acPreference === 'non_ac' ? 'selected' : '' ?>>Non-AC</option>
        </select>
    </div>
    <button class="btn btn--primary search-form__submit" type="submit">Check availability</button>
</form>
