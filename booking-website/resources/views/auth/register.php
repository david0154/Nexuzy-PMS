<?php
/**
 * @var string $csrf
 * @var array<string, mixed> $old
 * @var bool $googleEnabled
 */
?>
<section class="auth-wrap">
    <div class="container">
        <div class="form-card auth-card">
            <h1>Create your account</h1>
            <p class="muted">Faster checkout, saved receipts and every booking in one place.</p>
            <form method="post" action="<?= e(url('register')) ?>">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <div class="form-grid form-grid--full">
                    <div class="field">
                        <label for="name">Full name</label>
                        <input type="text" id="name" name="name" value="<?= e($old['name'] ?? '') ?>" required autocomplete="name">
                    </div>
                    <div class="field">
                        <label for="email">Email address</label>
                        <input type="email" id="email" name="email" value="<?= e($old['email'] ?? '') ?>" required autocomplete="email">
                    </div>
                    <div class="field">
                        <label for="phone">Mobile number <span class="muted">(optional)</span></label>
                        <input type="tel" id="phone" name="phone" value="<?= e($old['phone'] ?? '') ?>" autocomplete="tel">
                    </div>
                    <div class="field">
                        <label for="password">Password</label>
                        <input type="password" id="password" name="password" required minlength="8" autocomplete="new-password">
                        <span class="hint">At least 8 characters, with a number or symbol.</span>
                    </div>
                    <div class="field">
                        <label for="password_confirmation">Confirm password</label>
                        <input type="password" id="password_confirmation" name="password_confirmation" required autocomplete="new-password">
                    </div>
                </div>
                <div class="checkbox" style="margin-top:1rem">
                    <input type="checkbox" id="terms" name="terms" value="1" required>
                    <label for="terms">I accept the <a href="<?= e(url('terms')) ?>">terms</a> and <a href="<?= e(url('privacy')) ?>">privacy policy</a>.</label>
                </div>
                <button class="btn btn--primary btn--full btn--lg" type="submit" style="margin-top:1.2rem">Create account</button>
            </form>

            <?php if ($googleEnabled): ?>
                <div class="auth-divider">or</div>
                <a class="btn btn--google" href="<?= e(url('auth/google')) ?>"><span aria-hidden="true">G</span> Continue with Google</a>
            <?php endif; ?>

            <p class="auth-alt">Already registered? <a href="<?= e(url('login')) ?>">Sign in</a></p>
        </div>
    </div>
</section>
