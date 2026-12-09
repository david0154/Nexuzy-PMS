<?php
/**
 * @var string $csrf
 * @var array<string, mixed> $old
 * @var string $next
 * @var bool $googleEnabled
 */
?>
<section class="auth-wrap">
    <div class="container">
        <div class="form-card auth-card">
            <h1>Welcome back</h1>
            <p class="muted">Sign in to view bookings, download receipts and manage your stay.</p>
            <form method="post" action="<?= e(url('login')) ?>">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <input type="hidden" name="next" value="<?= e($next) ?>">
                <div class="form-grid form-grid--full">
                    <div class="field">
                        <label for="email">Email address</label>
                        <input type="email" id="email" name="email" value="<?= e($old['email'] ?? '') ?>" required autocomplete="email" autofocus>
                    </div>
                    <div class="field">
                        <label for="password">Password</label>
                        <input type="password" id="password" name="password" required autocomplete="current-password">
                    </div>
                </div>
                <div class="checkbox" style="margin-top:1rem;justify-content:space-between">
                    <span><input type="checkbox" id="remember" name="remember" value="1"> <label for="remember">Keep me signed in</label></span>
                    <a href="<?= e(url('forgot-password')) ?>" style="color:var(--teal);font-weight:600">Forgot password?</a>
                </div>
                <button class="btn btn--primary btn--full btn--lg" type="submit" style="margin-top:1.2rem">Sign in</button>
            </form>

            <?php if ($googleEnabled): ?>
                <div class="auth-divider">or</div>
                <a class="btn btn--google" href="<?= e(url('auth/google')) ?>">
                    <span aria-hidden="true">G</span> Continue with Google
                </a>
            <?php endif; ?>

            <p class="auth-alt">New here? <a href="<?= e(url('register')) ?>">Create an account</a></p>
            <p class="auth-alt" style="margin-top:.4rem">Hotel staff? <a href="<?= e(url('admin/login')) ?>">Staff sign in</a></p>
        </div>
    </div>
</section>
