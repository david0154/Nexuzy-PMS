<?php
/**
 * One guest message, with the reply form and the answer already given.
 *
 * @var array<string, mixed> $message
 * @var string|null $repliedBy
 * @var string $csrf
 */
$guestMail = filter_var((string) $message['email'], FILTER_VALIDATE_EMAIL);
?>
<div class="a-grid a-grid--sidebar">
    <div class="a-card">
        <div class="a-card__head">
            <div>
                <h2><?= e((string) ($message['subject'] ?: 'Website enquiry')) ?></h2>
                <p>Received <?= e(dt_local((string) $message['created_at'])) ?></p>
            </div>
            <span class="badge badge--<?= $message['status'] === 'new' ? 'warning' : ($message['status'] === 'replied' ? 'success' : 'muted') ?>"><?= e(ucfirst((string) $message['status'])) ?></span>
        </div>
        <div class="a-card__body">
            <dl class="kv kv--tight">
                <div><dt>Guest</dt><dd><?= e((string) $message['name']) ?></dd></div>
                <div><dt>Email</dt><dd><?php if ($guestMail): ?><a href="mailto:<?= e((string) $message['email']) ?>"><?= e((string) $message['email']) ?></a><?php else: ?><?= e((string) $message['email']) ?><?php endif; ?></dd></div>
                <?php if (!empty($message['phone'])): ?>
                    <div><dt>Phone</dt><dd><?= e((string) $message['phone']) ?></dd></div>
                <?php endif; ?>
                <div><dt>Received from</dt><dd><?= e((string) ($message['ip'] ?: '—')) ?></dd></div>
            </dl>
            <div class="a-card" style="margin-top:1rem;box-shadow:none">
                <div class="a-card__body">
                    <p class="hint" style="margin-bottom:.4rem">Their message</p>
                    <p style="white-space:pre-wrap;margin:0"><?= e((string) $message['message']) ?></p>
                </div>
            </div>

            <?php if (!empty($message['reply'])): ?>
                <div class="a-card" style="margin-top:1rem;box-shadow:none;border-color:var(--teal)">
                    <div class="a-card__body">
                        <p class="hint" style="margin-bottom:.4rem">
                            Your reply
                            <?php if (!empty($message['replied_at'])): ?>· <?= e(dt_local((string) $message['replied_at'])) ?><?php endif; ?>
                            <?php if ($repliedBy): ?>· <?= e($repliedBy) ?><?php endif; ?>
                        </p>
                        <p style="white-space:pre-wrap;margin:0"><?= e((string) $message['reply']) ?></p>
                    </div>
                </div>
            <?php endif; ?>
        </div>
    </div>

    <div class="a-card">
        <div class="a-card__head"><h2>Reply by email</h2></div>
        <div class="a-card__body">
            <?php if ($guestMail): ?>
                <form method="post" action="<?= e(url('admin/messages/' . (int) $message['id'] . '/reply')) ?>">
                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                    <div class="field">
                        <label for="reply">Your reply</label>
                        <textarea id="reply" name="reply" rows="9" required minlength="5" placeholder="Answer the guest here. It is emailed from the hotel address."></textarea>
                    </div>
                    <p class="hint">The reply is sent from the hotel's SMTP account and saved on this message.</p>
                    <div class="form-actions">
                        <button class="btn btn--primary" type="submit">Send reply</button>
                    </div>
                </form>
            <?php else: ?>
                <p class="hint">This message has no valid email address, so a reply cannot be sent. Contact the guest by phone if a number was given.</p>
            <?php endif; ?>

            <hr>
            <form method="post" action="<?= e(url('admin/messages/' . (int) $message['id'] . '/close')) ?>" data-confirm="Close this message?">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <button class="btn btn--ghost" type="submit">Mark as closed</button>
            </form>
            <p class="hint" style="margin-top:.8rem"><a href="<?= e(url('admin/messages')) ?>">← Back to all guest messages</a></p>
        </div>
    </div>
</div>
