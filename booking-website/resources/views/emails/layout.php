<?php
/**
 * Transactional email shell. Table-based markup with inline styles so it
 * renders consistently in Gmail, Outlook and Apple Mail.
 *
 * Available: $subject, $heading, $intro, $details, $cta, $booking, $template, $hotel
 */
$hotelName = (string) ($hotel['name'] ?? 'Nexuzy Booking');
$logoPath = (string) ($hotel['logo_path'] ?? '');
$logoUrl = $logoPath !== '' ? media_url($logoPath) : url('assets/img/logo-default-full.png');
$address = trim(implode(', ', array_filter([
    (string) ($hotel['address_line1'] ?? ''),
    (string) ($hotel['city'] ?? ''),
    (string) ($hotel['state'] ?? ''),
    (string) ($hotel['pincode'] ?? ''),
])));
$supportEmail = (string) ($hotel['email'] ?? '');
$supportPhone = (string) ($hotel['phone'] ?? '');

// The intro supports **bold** emphasis and blank-line paragraphs.
$paragraphs = preg_split('/\n{2,}/', trim((string) $intro)) ?: [];
?>
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title><?= e((string) $subject) ?></title>
</head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1f2937;">
  <div style="display:none;font-size:1px;color:#f1f5f9;max-height:0;overflow:hidden;"><?= e((string) $heading) ?></div>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e2e8f0;">

          <tr>
            <td style="background:#0f766e;padding:20px 28px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="vertical-align:middle;">
                    <img src="<?= e($logoUrl) ?>" alt="<?= e($hotelName) ?>" height="34" style="height:34px;display:block;border:0;">
                  </td>
                  <td align="right" style="vertical-align:middle;color:#ccfbf1;font-size:11px;letter-spacing:.08em;text-transform:uppercase;">
                    <?= e($hotelName) ?>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <tr>
            <td style="padding:28px 28px 8px;">
              <h1 style="margin:0 0 14px;font-size:20px;line-height:1.35;color:#0f172a;"><?= e((string) $heading) ?></h1>
              <?php foreach ($paragraphs as $paragraph): ?>
                <?php
                $safe = e(trim($paragraph));
                $safe = (string) preg_replace('/\*\*(.+?)\*\*/s', '<strong>$1</strong>', $safe);
                $safe = nl2br($safe);
                ?>
                <p style="margin:0 0 14px;font-size:14px;line-height:1.65;color:#374151;"><?= $safe ?></p>
              <?php endforeach; ?>
            </td>
          </tr>

          <?php if (!empty($details)): ?>
          <tr>
            <td style="padding:4px 28px 8px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;">
                <?php foreach ($details as $index => $detail): ?>
                  <tr>
                    <td style="padding:9px 14px;font-size:12px;color:#64748b;width:44%;<?= $index > 0 ? 'border-top:1px solid #e2e8f0;' : '' ?>"><?= e((string) $detail[0]) ?></td>
                    <td style="padding:9px 14px;font-size:12px;color:#0f172a;font-weight:600;<?= $index > 0 ? 'border-top:1px solid #e2e8f0;' : '' ?>"><?= e((string) $detail[1]) ?></td>
                  </tr>
                <?php endforeach; ?>
              </table>
            </td>
          </tr>
          <?php endif; ?>

          <?php if (!empty($cta['url'])): ?>
          <tr>
            <td style="padding:12px 28px 6px;">
              <a href="<?= e((string) $cta['url']) ?>" style="display:inline-block;background:#0f766e;color:#ffffff;text-decoration:none;font-size:14px;font-weight:700;padding:12px 22px;border-radius:10px;"><?= e((string) ($cta['label'] ?? 'Open')) ?></a>
            </td>
          </tr>
          <?php endif; ?>

          <tr>
            <td style="padding:18px 28px 26px;">
              <p style="margin:0;font-size:12px;line-height:1.7;color:#64748b;">
                Questions about this message? Reply to this email or call
                <?php if ($supportPhone !== ''): ?><a href="tel:<?= e(preg_replace('/[^0-9+]/', '', $supportPhone)) ?>" style="color:#0f766e;text-decoration:none;"><?= e($supportPhone) ?></a><?php endif; ?>
                <?php if ($supportEmail !== ''): ?> · <a href="mailto:<?= e($supportEmail) ?>" style="color:#0f766e;text-decoration:none;"><?= e($supportEmail) ?></a><?php endif; ?>
              </p>
              <?php if ($address !== ''): ?>
                <p style="margin:6px 0 0;font-size:11px;line-height:1.7;color:#94a3b8;"><?= e($hotelName) ?> · <?= e($address) ?></p>
              <?php endif; ?>
            </td>
          </tr>

          <tr>
            <td style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:16px 28px;text-align:center;">
              <p style="margin:0;font-size:11px;line-height:1.8;color:#94a3b8;">
                Generated by Nexuzy Booking · Powered by Nexuzy PMS<br>
                Developed by <a href="https://nexuzy.in" style="color:#0f766e;text-decoration:none;">Nexuzy Lab</a> · https://nexuzy.in
              </p>
            </td>
          </tr>

        </table>
        <p style="margin:14px 0 0;font-size:10px;color:#94a3b8;max-width:600px;text-align:center;line-height:1.6;">
          This message was sent because a booking or account activity was recorded at <?= e($hotelName) ?>.
          If this was not you, please contact the hotel.
        </p>
      </td>
    </tr>
  </table>
</body>
</html>
