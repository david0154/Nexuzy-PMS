<?php
/**
 * @var string $reference
 * @var string $csrf
 * @var array<string, mixed> $old
 */
?>
<section class="page-head">
    <div class="container">
        <nav class="breadcrumbs" aria-label="Breadcrumb"><a href="<?= e(url('/')) ?>">Home</a><span>/</span><span>Track</span></nav>
        <h1>Track your booking</h1>
        <p>Enter the email address used for the booking and the reference from your confirmation email. For your security we never reveal a booking from the reference alone.</p>
    </div>
</section>

<section class="section">
    <div class="container narrow">
        <form class="form-card" method="post" action="<?= e(url('track')) ?>">
            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
            <div class="form-grid">
                <div class="field field--full">
                    <label for="reference">Booking reference</label>
                    <input type="text" id="reference" name="reference" value="<?= e($reference ?: ($old['reference'] ?? '')) ?>" placeholder="NXB-2026-000001 or REQ-…" required autocomplete="off">
                </div>
                <div class="field field--full">
                    <label for="email">Email address</label>
                    <input type="email" id="email" name="email" value="<?= e($old['email'] ?? '') ?>" required autocomplete="email">
                </div>
            </div>
            <div class="form-actions">
                <button class="btn btn--primary" type="submit">Find my booking</button>
                <a class="btn btn--ghost" href="<?= e(url('login')) ?>">Sign in instead</a>
            </div>
        </form>
    </div>
</section>
