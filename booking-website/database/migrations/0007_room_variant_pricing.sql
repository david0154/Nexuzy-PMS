-- Independent AC / Non-AC rates and per-variant availability (PMS 1.3.2).
-- Additive only: existing categories keep ac_pricing_enabled = 0 and continue
-- to price from base_rate, so no hotel rate changes by itself.

ALTER TABLE room_types
  ADD COLUMN ac_pricing_enabled TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN ac_base_rate DECIMAL(12,2) NULL,
  ADD COLUMN non_ac_base_rate DECIMAL(12,2) NULL;

ALTER TABLE room_availability
  ADD COLUMN ac_available_count SMALLINT NULL,
  ADD COLUMN non_ac_available_count SMALLINT NULL,
  ADD COLUMN ac_rate DECIMAL(12,2) NULL,
  ADD COLUMN non_ac_rate DECIMAL(12,2) NULL;

ALTER TABLE rate_rules
  ADD COLUMN ac_type VARCHAR(10) NULL DEFAULT 'any';
