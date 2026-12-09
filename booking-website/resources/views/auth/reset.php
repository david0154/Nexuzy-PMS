<?php
/**
 * @var string $csrf
 * @var string $token
 * @var string $email
 */
?>
<section class="auth-wrap">
    <div class="container">
        <div class="form-card auth-card">
            <h1>Choose a new password</h1>
            <p class="muted">Setting a new password for <strong><?= e($email) ?></strong> signs out other sessions.</p>
            <form method="post" action="<?= e(url('reset-password')) ?>">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <input type="hidden" name="token" value="<?= e($token) ?>">
                <div class="field">
                    <label for="password">New password</label>
                    <input type="password" id="password" name="password" required minlength="8" autocomplete="new-password" autofocus>
                </div>
                <div class="field" style="margin-top:.8rem">
                    <label for="password_confirmation">Confirm new password</label>
                    <input type="password" id="password_confirmation" name="password_confirmation" required autocomplete="new-password">
                </div>
                <button class="btn btn--primary btn--full btn--lg" type="submit" style="margin-top:1.2rem">Update password</button>
            </form>
        </div>
    </div>
</section>
