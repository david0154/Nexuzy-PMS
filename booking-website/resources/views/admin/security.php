<?php
/**
 * Sign-in security: authenticator-app two-factor authentication.
 *
 * @var bool $enabled
 * @var string|null $enabledAt
 * @var string $pendingSecret
 * @var string $groupedSecret
 * @var string $otpauthUri
 * @var array<int, string> $recoveryCodes
 * @var int $recoveryLeft
 * @var string $csrf
 * @var array<string, mixed> $user
 */
?>
<div class="a-card">
    <div class="a-card__head">
        <h2>Two-factor sign-in</h2>
        <span class="badge badge--<?= $enabled ? 'success' : 'muted' ?>"><?= $enabled ? 'Enabled' : 'Not enabled' ?></span>
    </div>
    <div class="a-card__body">
        <p>
            Add a second step to your staff sign-in with any authenticator app — Google Authenticator,
            Microsoft Authenticator, Authy or 1Password. After your password you will be asked for the
            6-digit code shown in the app.
        </p>

        <?php if ($recoveryCodes): ?>
            <div class="alert alert--warning" style="margin-top:1rem">
                <div>
                    <p><strong>Save these recovery codes now — they are shown only once.</strong></p>
                    <p class="hint">Each code signs you in once if you lose access to your phone.</p>
                    <div class="mono" style="display:grid;grid-template-columns:repeat(2,minmax(140px,1fr));gap:.35rem;margin-top:.6rem">
                        <?php foreach ($recoveryCodes as $code): ?>
                            <span><?= e($code) ?></span>
                        <?php endforeach; ?>
                    </div>
                </div>
            </div>
        <?php endif; ?>

        <?php if ($enabled): ?>
            <dl class="kv kv--tight" style="margin-top:1rem">
                <div><dt>Status</dt><dd><span class="badge badge--success">On</span></dd></div>
                <div><dt>Enabled since</dt><dd><?= e($enabledAt ? dt_local((string) $enabledAt) : '—') ?></dd></div>
                <div><dt>Recovery codes left</dt><dd><?= (int) $recoveryLeft ?> of 8</dd></div>
            </dl>

            <div class="form-section">
                <h3>Replace recovery codes</h3>
                <p class="hint">Enter the current code from your app. The previous codes stop working immediately.</p>
                <form method="post" action="<?= e(url('admin/security/recovery')) ?>" class="filters" style="margin-top:.6rem">
                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                    <div class="field field--grow">
                        <label for="recovery-code">Authenticator code</label>
                        <input type="text" id="recovery-code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" required>
                    </div>
                    <button class="btn btn--ghost" type="submit">New recovery codes</button>
                </form>
            </div>

            <div class="form-section">
                <h3>Turn off two-factor sign-in</h3>
                <p class="hint">This account will sign in with its password only.</p>
                <form method="post" action="<?= e(url('admin/security/disable')) ?>" data-confirm="Turn off two-factor sign-in for this account?">
                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                    <div class="form-grid">
                        <div class="field">
                            <label for="disable-password">Password</label>
                            <input type="password" id="disable-password" name="password" autocomplete="current-password" required>
                        </div>
                        <div class="field">
                            <label for="disable-code">Authenticator code</label>
                            <input type="text" id="disable-code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="20" required>
                        </div>
                    </div>
                    <div class="form-actions"><button class="btn btn--danger" type="submit">Turn off two-factor sign-in</button></div>
                </form>
            </div>
        <?php elseif ($pendingSecret !== ''): ?>
            <div class="form-section">
                <h3>1. Add this account to your authenticator app</h3>
                <p class="hint">
                    Scan this QR code with your authenticator app. If scanning is unavailable, choose
                    <strong>Add account → Enter a setup key</strong> and type the key below.
                    Account: <span class="mono"><?= e((string) $user['email']) ?></span>.
                </p>
                <?php
                $qrSource = $qrUri !== '' ? $qrUri : $otpauthUri;
                $qrMatrix = \App\Services\QrCode::matrix($qrSource);
                ?>
                <?php if ($qrMatrix !== null): ?>
                    <?php $qrSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' . count($qrMatrix) . ' ' . count($qrMatrix) . '" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path d="'; ?>
                    <?php foreach ($qrMatrix as $rowIndex => $row): ?>
                        <?php foreach ($row as $columnIndex => $dark): ?>
                            <?php if ($dark) { $qrSvg .= 'M' . $columnIndex . ' ' . $rowIndex . 'h1v1h-1z'; } ?>
                        <?php endforeach; ?>
                    <?php endforeach; ?>
                    <?php $qrSvg .= '" fill="black"/></svg>'; ?>
                    <div class="totp-qr">
                        <img src="data:image/svg+xml;base64,<?= e(base64_encode($qrSvg)) ?>" alt="Authenticator setup QR code" width="232" height="232">
                    </div>
                    <p class="hint" style="margin-top:.35rem">Works with Google Authenticator, Microsoft Authenticator, Authy, 1Password and any TOTP app.</p>
                <?php else: ?>
                    <p class="hint">The QR code could not be drawn here. Enter the setup key below in your app instead — it does the same thing.</p>
                <?php endif; ?>
                <p class="hint" style="margin-top:.8rem"><strong>Can’t scan?</strong> In the app choose <em>Add account → Enter a setup key</em>, then type this key:</p>
                <div class="secret-box" style="max-width:560px">
                    <input type="text" id="totp-secret" value="<?= e($groupedSecret) ?>" readonly onclick="this.select()" class="mono">
                    <button class="btn btn--ghost btn--sm" type="button" data-copy="#totp-secret">Copy key</button>
                </div>
                <p class="hint" style="margin-top:.5rem">
                    On a phone you can also <a href="<?= e($otpauthUri) ?>">open this setup link</a> to add the account automatically.
                </p>
            </div>
            <div class="form-section">
                <h3>2. Enter the 6-digit code the app shows</h3>
                <form method="post" action="<?= e(url('admin/security/enable')) ?>" class="filters" style="margin-top:.6rem">
                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                    <div class="field field--grow">
                        <label for="enable-code">Verification code</label>
                        <input type="text" id="enable-code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" required autofocus>
                    </div>
                    <button class="btn btn--primary" type="submit">Turn on two-factor sign-in</button>
                </form>
            </div>
        <?php else: ?>
            <form method="post" action="<?= e(url('admin/security/setup')) ?>" style="margin-top:1rem">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <button class="btn btn--primary" type="submit">Set up authenticator app</button>
            </form>
        <?php endif; ?>

        <p class="hint" style="margin-top:1.2rem">
            Two-factor authentication is per account. Each staff member enables it for their own sign-in.
        </p>
    </div>
</div>
