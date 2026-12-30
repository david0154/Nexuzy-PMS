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

            <?php if ($googleEnabled): ?>
                <a class="btn btn--google btn--lg" href="<?= e(url('auth/google')) ?>">
                    <svg class="google-icon" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
                        <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
                        <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
                        <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
                        <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
                    </svg>
                    <span>Continue with Google</span>
                </a>
                <div class="auth-divider">or continue with email</div>
            <?php endif; ?>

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

            <p class="auth-alt">New here? <a href="<?= e(url('register')) ?>">Create an account</a></p>
        </div>
    </div>
</section>
