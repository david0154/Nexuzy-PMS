<?php
/**
 * Staff sign-in page. Rendered inside the public layout, so it reuses the
 * website's form styles while staying visually distinct from guest login.
 *
 * @var string $csrf
 * @var array<string, mixed> $old
 * @var array<string, mixed> $hotel
 */
$next = (string) ($_GET['next'] ?? '');
?>
<section class="auth-wrap">
    <div class="container">
        <div class="form-card auth-card">
            <p class="badge badge--teal" style="display:inline-flex;margin-bottom:.7rem">Staff access</p>
            <h1><?= e($hotel['name'] ?? 'Hotel') ?> admin</h1>
            <p class="muted">Sign in to manage reservations, payments, rooms and the website. This area is for hotel staff only.</p>

            <form method="post" action="<?= e(url('admin/login')) ?>">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <input type="hidden" name="next" value="<?= e($next) ?>">
                <div class="form-grid form-grid--full">
                    <div class="field">
                        <label for="email">Staff email</label>
                        <input type="email" id="email" name="email" value="<?= e($old['email'] ?? '') ?>" required autocomplete="username" autofocus>
                    </div>
                    <div class="field">
                        <label for="password">Password</label>
                        <input type="password" id="password" name="password" required autocomplete="current-password">
                    </div>
                </div>
                <button class="btn btn--primary btn--full btn--lg" type="submit" style="margin-top:1.2rem">Sign in to admin</button>
            </form>

            <p class="auth-alt">Guest looking for a booking? <a href="<?= e(url('track')) ?>">Track your reservation</a></p>
            <p class="auth-alt" style="margin-top:.4rem"><a href="<?= e(url('/')) ?>">← Back to the hotel website</a></p>
            <p class="auth-alt" style="margin-top:1.4rem;font-size:.72rem">
                Protected by rate limiting and audit logging. Staff sign-in attempts are recorded.
            </p>
        </div>
    </div>
</section>
