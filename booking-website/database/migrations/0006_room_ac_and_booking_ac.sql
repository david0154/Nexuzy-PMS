-- AC / Non-AC selling data pushed by Nexuzy PMS.
--
-- A room category can sell only AC rooms, only Non-AC rooms, or both (mixed).
-- The website shows the real choice and sends the guest's preference with the
-- reservation request. Existing rows stay NULL until the next room-type sync.

ALTER TABLE room_types
  ADD COLUMN ac_type VARCHAR(10) NULL AFTER amenities,
  ADD COLUMN ac_options VARCHAR(60) NULL AFTER ac_type,
  ADD COLUMN ac_room_counts VARCHAR(120) NULL AFTER ac_options;

ALTER TABLE bookings
  ADD COLUMN ac_preference VARCHAR(10) NULL AFTER rooms;
