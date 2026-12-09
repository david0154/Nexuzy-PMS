<?php
/**
 * @var array<string, mixed> $hotel
 * @var string $csrf
 * @var array<string, mixed> $old
 */
$address = trim(implode(', ', array_filter([$hotel['address_line1'] ?? '', $hotel['address_line2'] ?? '', $hotel['city'] ?? '', $hotel['state'] ?? '', $hotel['pincode'] ?? ''])));
?>
<section class="page-head">
    <div class="container">
        <nav class="breadcrumbs" aria-label="Breadcrumb"><a href="<?= e(url('/')) ?>">Home</a><span>/</span><span>Contact</span></nav>
        <h1>Contact the hotel</h1>
        <p>Questions about a stay, an event or a booking already made — we are here.</p>
    </div>
</section>

<section class="section">
    <div class="container split" style="align-items:start">
        <form class="form-card" method="post" action="<?= e(url('contact')) ?>">
            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
            <h2>Send a message</h2>
            <div class="form-grid">
                <div class="field">
                    <label for="name">Your name</label>
                    <input type="text" id="name" name="name" value="<?= e($old['name'] ?? '') ?>" required>
                </div>
                <div class="field">
                    <label for="email">Email address</label>
                    <input type="email" id="email" name="email" value="<?= e($old['email'] ?? '') ?>" required>
                </div>
                <div class="field field--full">
                    <label for="message">Message</label>
                    <textarea id="message" name="message" required minlength="10" placeholder="How can we help?"><?= e($old['message'] ?? '') ?></textarea>
                </div>
            </div>
            <div class="form-actions"><button class="btn btn--primary" type="submit">Send message</button></div>
            <p class="muted" style="font-size:.78rem;margin-top:.8rem">We reply from the hotel's own mailbox. Never send card details by email.</p>
        </form>

        <div>
            <h2>Find us</h2>
            <ul class="contact-list">
                <?php if ($address !== ''): ?><li><span>Address</span><?= e($address) ?></li><?php endif; ?>
                <?php if (!empty($hotel['phone'])): ?><li><span>Phone</span><a href="tel:<?= e(preg_replace('/[^0-9+]/', '', (string) $hotel['phone'])) ?>"><?= e($hotel['phone']) ?></a></li><?php endif; ?>
                <?php if (!empty($hotel['alternate_phone'])): ?><li><span>Alternate</span><?= e($hotel['alternate_phone']) ?></li><?php endif; ?>
                <?php if (!empty($hotel['email'])): ?><li><span>Email</span><a href="mailto:<?= e($hotel['email']) ?>"><?= e($hotel['email']) ?></a></li><?php endif; ?>
                <?php if (!empty($hotel['whatsapp_number'])): ?><li><span>WhatsApp</span><a href="https://wa.me/<?= e(preg_replace('/[^0-9]/', '', (string) $hotel['whatsapp_number'])) ?>" rel="noopener"><?= e($hotel['whatsapp_number']) ?></a></li><?php endif; ?>
                <li><span>Front desk</span>24 hours</li>
            </ul>
            <div class="map-frame">
                <?php if (!empty($hotel['map_embed'])): ?>
                    <?= $hotel['map_embed'] ?>
                <?php else: ?>
                    <div class="map-placeholder">
                        <p><?= e($address ?: 'Map location') ?></p>
                        <a class="link-arrow" href="https://www.google.com/maps/search/?api=1&amp;query=<?= urlencode($address) ?>" rel="noopener" target="_blank">Open in Google Maps</a>
                    </div>
                <?php endif; ?>
            </div>
        </div>
    </div>
</section>
