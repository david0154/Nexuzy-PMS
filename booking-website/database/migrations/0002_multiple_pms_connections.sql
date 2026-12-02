-- Multiple Nexuzy PMS / hotel connections.
--
-- The website can be paired with more than one PMS connection (for example a
-- group with several properties). Each connection carries its own API key,
-- hotel name and hotel email, and every room category and booking records which
-- connection it belongs to so a reservation is only ever sent to, and confirmed
-- by, the hotel that owns that room.

ALTER TABLE pms_connections
  ADD COLUMN label VARCHAR(120) NULL AFTER id,
  ADD COLUMN hotel_name VARCHAR(160) NULL AFTER label,
  ADD COLUMN hotel_email VARCHAR(160) NULL AFTER hotel_name;

ALTER TABLE room_types
  ADD COLUMN pms_connection_id INT UNSIGNED NULL,
  ADD KEY idx_room_types_connection (pms_connection_id);

ALTER TABLE bookings
  ADD COLUMN pms_connection_id INT UNSIGNED NULL,
  ADD KEY idx_bookings_connection (pms_connection_id);

ALTER TABLE sync_events
  ADD COLUMN connection_id INT UNSIGNED NULL,
  ADD KEY idx_sync_events_connection (connection_id);
