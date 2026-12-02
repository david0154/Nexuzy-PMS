<?php
/** @var string $csrf */
?>
<section class="auth-wrap">
    <div class="container">
        <div class="form-card auth-card">
            <h1>Reset your password</h1>
            <p class="muted">Enter the email address on your account and we will send a link that expires in one hour.</p>
            <form method="post" action="<?= e(url('forgot-password')) ?>">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <div class="field">
                    <label for="email">Email address</label>
                    <input type="email" id="email" name="email" required autocomplete="email" autofocus>
                </div>
                <button class="btn btn--primary btn--full btn--lg" type="submit" style="margin-top:1.2rem">Send reset link</button>
            </form>
            <p class="auth-alt"><a href="<?= e(url('login')) ?>">Back to sign in</a></p>
        </div>
    </div>
</section>
