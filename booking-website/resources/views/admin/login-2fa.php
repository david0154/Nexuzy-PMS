<?php
/**
 * Second step of staff sign-in: the code from the authenticator app.
 *
 * @var string $csrf
 * @var string $account
 */
$next = (string) ($_GET['next'] ?? '');
?>
<section class="auth-wrap">
    <div class="container">
        <div class="form-card auth-card">
            <p class="badge badge--teal" style="display:inline-flex;margin-bottom:.7rem">Two-step verification</p>
            <h1>Enter your code</h1>
            <p class="muted">
                Open your authenticator app (Google Authenticator, Microsoft Authenticator, Authy, 1Password)
                and enter the 6-digit code for <strong><?= e($account ?? 'this account') ?></strong>.
            </p>

            <form method="post" action="<?= e(url('admin/login/2fa')) ?>">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <input type="hidden" name="next" value="<?= e($next) ?>">
                <div class="field">
                    <label for="code">6-digit code</label>
                    <input type="text" id="code" name="code" inputmode="numeric" autocomplete="one-time-code"
                           pattern="[0-9\s-]{6,20}" maxlength="20" required autofocus
                           style="letter-spacing:.35em;font-size:1.15rem">
                    <span class="hint">Codes change every 30 seconds. Lost your phone? Enter one of your recovery codes instead.</span>
                </div>
                <button class="btn btn--primary btn--full btn--lg" type="submit" style="margin-top:1.2rem">Verify and sign in</button>
            </form>

            <form method="post" action="<?= e(url('admin/logout')) ?>" style="margin-top:.9rem">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <button class="btn btn--ghost btn--sm" type="submit">Cancel and start over</button>
            </form>

            <p class="auth-alt" style="margin-top:1.2rem"><a href="<?= e(url('/')) ?>">← Back to the hotel website</a></p>
        </div>
    </div>
</section>
