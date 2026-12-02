# Backup and restore

Backups are only useful if they can be restored. Read the restore section once before you need it.

## What is backed up

| Type | Script | Contents |
| --- | --- | --- |
| Database | `cron/backup-database.php` | Complete `mysqldump` (structure + data) of the application database |
| Full | `cron/backup-files.php` | Database dump plus `public/uploads`, `storage/private` and `config/config.php` |

Files are written to `storage/backups` — private, blocked by `.htaccess`, never web-accessible. Each archive gets a
SHA-256 checksum recorded in `backup_logs` and is encrypted at rest with the application key. Only an
administrator can list, download or delete them (**Admin → Backups**).

Suggested schedule: database every 6 hours, full backup daily at 02:00. Retention is configurable in
**Settings → Backups** (default 14 database + 7 full copies); old copies are rotated, never your data.

## Manual backup

1. Admin → **Backups** → *Create backup now* and choose database or full.
2. Wait for the status badge to read *Completed* (the archive is checksummed).
3. Click **Download** and store the file off-server (external drive or your own cloud).

Or from the command line:

```
php cron/backup-database.php
```

The script prints the archive name, size and checksum. A non-zero exit code means the dump failed — check
`storage/logs/`.

## Verify a backup

* Admin → Backups shows the stored SHA-256 next to each file; re-downloaded files can be compared with
  `sha256sum`.
* On Linux/macOS: `sha256sum backup-file.zip`; on Windows PowerShell: `Get-FileHash file.zip -Algorithm SHA256`.
* The archive must contain `database.sql` (and, for full backups, the uploads tree). An empty or tiny archive is a
  failed backup.

## Restore

**Always take a fresh backup of the current state first**, even if it looks broken.

1. **Stop cron** (comment out the jobs) so nothing writes during the restore.
2. Put the site into maintenance mode: create `storage/maintenance.flag` (the public site shows the maintenance
   page while the admin panel stays reachable).
3. **Database only:**
   ```
   mysql -u USER -p DATABASE < database.sql
   ```
   or import `database.sql` through phpMyAdmin.
4. **Full restore:** import `database.sql`, then copy the `uploads/` and `private/` folders back to
   `public/uploads` and `storage/private`, and replace `config/config.php` with the backed-up copy.
5. Re-run any migrations newer than the backup: open the admin panel; pending migrations apply automatically.
6. Clear the caches: delete the contents of `storage/cache`.
7. Remove `storage/maintenance.flag`, re-enable cron, then sign in and verify:
   * the dashboard counts,
   * one recent booking and its payments,
   * a room photograph on the public site,
   * a test email,
   * the PMS **Test connection** button.

Restoring an older database **discards newer bookings and payments**. If bookings exist in the PMS that are missing
from the restored website, resend them from the PMS with **Sync now** — the PMS keeps its authoritative reservation
records, and duplicate pushes are ignored by event id.

## Off-site copies

Keep at least one copy outside the hosting account; a hosting failure loses the server and every backup on it. Any
object storage, NAS or your own drive is fine. Never store backups inside `public_html`.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| "mysqldump not found" | Use the database-only export from phpMyAdmin and upload it manually, or ask the host for the binary path. |
| Restore fails with a foreign-key error | Import with `SET FOREIGN_KEY_CHECKS=0;` at the top, or import into an empty database. |
| Admin cannot sign in after restore | The `users` table was restored from a different installation — use the credentials that belonged to that backup, or reset via `/admin/forgot-password`. |
| Uploaded images missing | The full backup (not the database-only one) includes the uploads tree. |
