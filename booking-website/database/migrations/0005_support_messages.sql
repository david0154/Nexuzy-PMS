-- Guest messages from the public contact form.
--
-- The message is stored here as well as emailed, so an enquiry is never lost
-- when SMTP is down or the hotel mailbox is not monitored. Staff read and reply
-- from Admin → Guest messages; the reply is emailed to the guest and kept on the
-- record with who sent it and when.

CREATE TABLE IF NOT EXISTS support_messages (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(160) NOT NULL,
  email VARCHAR(190) NOT NULL,
  phone VARCHAR(40) NULL,
  subject VARCHAR(190) NULL,
  message TEXT NOT NULL,
  status ENUM('new','replied','closed') NOT NULL DEFAULT 'new',
  reply TEXT NULL,
  replied_at DATETIME NULL,
  replied_by INT UNSIGNED NULL,
  ip VARCHAR(45) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_support_status (status, created_at),
  KEY idx_support_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
