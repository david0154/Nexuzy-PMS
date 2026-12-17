# Software updates (GitHub)

Nexuzy Booking updates itself from the official public repository
`david0154/nexuzy-booking`. No GitHub account, username, password or personal
access token is ever needed on a hotel server, and no credential is stored
there. The repository is public, so every request is an anonymous HTTPS call to
`api.github.com`.

Administrators install updates from **Admin → System → Software updates**.

## How it works

| Step | What happens |
| --- | --- |
| Check | Reads the latest release (Stable) or the rolling build plus the latest main commit (Latest), stores the result in `settings`, and notifies the administrator by email at most once every 12 hours. |
| Download | Fetches the package asset and `SHA256SUMS.txt` from that release, verifies SHA-256, then validates the archive and its `version.json` manifest. Nothing is installed. |
| Install | Re-verifies the package, snapshots the database and every file it will replace, enables maintenance mode, stages the archive in `storage/updates/`, replaces only allowlisted files, runs pending migrations, clears caches, verifies the application boots, then leaves maintenance mode. |
| Rollback | Runs automatically when any install step fails: restores replaced files, restores the database snapshot if migrations ran, drops tables the update created, clears maintenance mode and records the outcome. |

Installation is never automatic. A newer version only produces a notification
until an administrator presses **Install Update**.

### Channels

* **Stable (default)** — the newest published GitHub release.
* **Latest** — a rolling build published from the exact `main` commit. The
  updater refuses a package whose commit does not match the current main commit.

### Checksums are mandatory

The updater installs a package only when GitHub publishes a SHA-256 asset digest
for that exact release asset (or, for older releases, a `SHA256SUMS.txt` asset
that lists the package). Without a verifiable checksum the UI reports
"Release is not verifiable" and installation stays blocked — a ZIP from GitHub's
raw source archive is never treated as a production release.

## What is never touched

The updater has an explicit allowlist of directories it may replace (`app/`,
`resources/`, `routes/`, `vendor/`, `cron/`, `database/migrations/`,
`installer/`, `tools/`, `docs/`, `public/` without `uploads/`, plus a short list
of root files). Everything else is refused, including:

```
config/config.php
config/config.sample.php
storage/                     (logs, sessions, cache, backups, private, updates)
storage/installed.lock
public/uploads/              (customer photographs, documents, invoices)
```

Bookings, customers, payments, refunds and settings live in the database and are
only ever changed by forward migrations. Settings such as Razorpay keys, SMTP
credentials, Google credentials, PMS secrets and the encryption key live in
`config/config.php` and `settings`, neither of which an update replaces.

## Database migrations

Only pending migrations run, in filename order, through the existing
`MigrationRunner` (version tracking in the `migrations` table). Each applied file
is checksummed and the result is stored in `update_history.migration_log`.
Migrations never drop tables, never delete rows and never recreate the database.
The dump is taken first, and it is used only if a rollback is required.

## Rollback

Before installing, the updater stores the previous version and commit, a
database dump (`storage/updates/<job>/database-before-update.sql` plus a copy in
`storage/backups/`), a copy of every file it will replace, and the package
checksum. On failure it restores those files, restores the database only when
migrations actually ran, drops tables the update created, and records the result
in **Update history**. The last two file backups are kept; older ones are pruned.

## Scheduled checks (cPanel)

Run the check every six hours. It never installs anything.

```cron
0 */6 * * * php /home/USER/public_html/cron/check-updates.php
```

The HTTPS token variant also works:
`https://your-domain.com/cron/check-updates.php?token=YOUR_CRON_TOKEN`
(the token is in **Admin → Settings → API & integrations**).

## Requirements

* PHP 8.2 or newer with `pdo_mysql`, `openssl`, `mbstring` and `zip`.
* Writable project root (755/775) and `storage/backups`.
* At least 64 MB of free disk space.
* cURL when available; PHP HTTPS streams otherwise.

No SSH, Git, Composer, Docker, Node.js or background worker is needed. Download
and install are two separate administrator actions so a single PHP request never
has to do everything; if a host kills the install request, the site stays in
maintenance only until the process ends, and an abandoned lock is ignored after
15 minutes.

### TLS trust store

Some minimal PHP builds ship without a CA bundle and fail with
`unable to get local issuer certificate`. Ask the host to configure
`curl.cainfo`, or point the updater at a PEM bundle:

```php
'update' => [
    'ca_bundle' => '/path/to/ca-bundle.crt',
    // optional, read-only, for a higher API rate limit — never required:
    // 'github_token' => '...',
],
```

## Safety rules enforced in code

* CSRF token on every state-changing request; administrator role required on
  every update endpoint (enforced by middleware and again in the controller).
* The download URL, version, asset name and repository always come from GitHub
  through `GitHubClient`; a browser cannot supply any of them.
* HTTPS only, and only approved GitHub hosts (`api.github.com`, `github.com`,
  `objects.githubusercontent.com`, `github-releases.githubusercontent.com`,
  `codeload.github.com`).
* ZIP entries are rejected for absolute paths, `..` traversal, backslashes,
  symlinks, oversized files, oversized archives and paths outside the project.
* A `flock` lock prevents concurrent updates; failures are recorded, never
  reported as success.
* Every attempt is written to `update_history` and to the application log.

## Release workflow

`.github/workflows/booking-release.yml` validates and packages a release:

1. PHP syntax check across `app/ config/ database/ installer/ public/ routes/ cron/ tools/`.
2. Required project structure, migrations and deployment rules.
3. The dependency-free test suite (`php tools/run-tests.php`).
4. Builds `Nexuzy-Booking-v<version>-cpanel.zip` and `-source.zip` with
   forward-slash ZIP entries, writes `SHA256SUMS.txt`, re-opens the archive and
   extracts it to prove the directories exist.
5. Attaches both archives and `SHA256SUMS.txt` to the GitHub release.

A release without those assets cannot be installed by the updater, which is the
intended failure mode: no package, no update.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| "Release is not verifiable" | The release asset has no GitHub SHA-256 digest and the release has no `SHA256SUMS.txt` checksum for it. Publish a checksum with the package. |
| "GitHub rate limit reached" | Anonymous API limit (60/hour). Wait for the reset shown in the message. |
| "TLS verification failed" | No CA trust store in PHP; see *TLS trust store* above. |
| "The project directory is not writable" | Set the project root to 755 or 775 so files can be replaced. |
| Site stuck in maintenance | An install was interrupted. Open Software updates and press **Clear maintenance mode**; a lock older than 15 minutes is ignored automatically. |
| "The package was built from a different commit" | The `latest` channel package does not match the current `main` commit; rebuild it with the workflow. |
| 405 on `/admin/updates/install` after a refresh | Open **Software updates** again and check the last result. Install only from the **Install Update** button; opening the install URL directly now returns to the updates page. |
