-- Optional two-factor sign-in for staff accounts.
--
-- The shared secret is the base32 key shown to the authenticator app; recovery
-- codes are stored only as SHA-256 hashes and each one works exactly once.
-- A NULL two_factor_enabled_at means the account signs in with a password only.

ALTER TABLE users
  ADD COLUMN two_factor_secret VARCHAR(64) NULL,
  ADD COLUMN two_factor_enabled_at DATETIME NULL,
  ADD COLUMN two_factor_recovery TEXT NULL;
