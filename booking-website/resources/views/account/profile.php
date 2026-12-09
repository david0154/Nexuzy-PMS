<?php
/**
 * @var array<string, mixed> $user
 * @var bool $verified
 * @var string $csrf
 */
?>
<section class="page-head">
    <div class="container">
        <nav class="breadcrumbs" aria-label="Breadcrumb">
            <a href="<?= e(url('/')) ?>">Home</a><span>/</span>
            <a href="<?= e(url('my-bookings')) ?>">My bookings</a><span>/</span>
            <span>Profile</span>
        </nav>
        <h1>Your profile</h1>
        <p><?= $verified ? 'Your email address is verified.' : 'Please verify your email address to receive booking documents reliably.' ?></p>
    </div>
</section>

<section class="section" style="padding-top:2.5rem">
    <div class="container" style="display:grid;grid-template-columns:1fr 1fr;gap:1.5rem;align-items:start">
        <form class="form-card" method="post" action="<?= e(url('my-bookings/profile')) ?>">
            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
            <h2>Personal details</h2>
            <div class="form-grid form-grid--full">
                <div class="field">
                    <label for="name">Full name</label>
                    <input type="text" id="name" name="name" value="<?= e($user['name'] ?? '') ?>" required>
                </div>
                <div class="field">
                    <label for="email">Email address</label>
                    <input type="email" id="email" value="<?= e($user['email'] ?? '') ?>" disabled>
                    <span class="hint">Contact the hotel to change the email on your account.</span>
                </div>
                <div class="field">
                    <label for="phone">Mobile number</label>
                    <input type="tel" id="phone" name="phone" value="<?= e($user['phone'] ?? '') ?>">
                </div>
            </div>
            <div class="form-actions"><button class="btn btn--primary" type="submit">Save changes</button></div>
        </form>

        <form class="form-card" method="post" action="<?= e(url('my-bookings/password')) ?>">
            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
            <h2>Change password</h2>
            <div class="form-grid form-grid--full">
                <div class="field">
                    <label for="current_password">Current password</label>
                    <input type="password" id="current_password" name="current_password" required autocomplete="current-password">
                </div>
                <div class="field">
                    <label for="password">New password</label>
                    <input type="password" id="password" name="password" required minlength="8" autocomplete="new-password">
                </div>
                <div class="field">
                    <label for="password_confirmation">Confirm new password</label>
                    <input type="password" id="password_confirmation" name="password_confirmation" required autocomplete="new-password">
                </div>
            </div>
            <div class="form-actions"><button class="btn btn--primary" type="submit">Update password</button></div>
        </form>
    </div>
</section>
