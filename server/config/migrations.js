// Additive, idempotent schema migrations.
// schema.sql covers fresh installs; this module upgrades databases created by
// earlier Nexuzy PMS releases without touching existing rows.

const db = require('./database');
const { ensureAccountingSchema, ensureAllProperties } = require('./accounting-schema');

const COLUMNS = {
  properties: [
    ['require_advance_for_confirmation', 'INTEGER DEFAULT 0'],
    ['advance_percentage', 'REAL DEFAULT 30.0'],
    ['advance_due_days', 'INTEGER DEFAULT 3'],
    ['invoice_prefix', "TEXT DEFAULT 'INV'"],
    // Hotel website name and optional URL printed on every PDF bill.
    ['website_name', 'TEXT'],
    ['website_url', 'TEXT'],
    // Owner/manager signature image and caption printed on every PDF bill.
    ['signature_url', 'TEXT'],
    ['signatory_name', 'TEXT'],
    ['signatory_title', 'TEXT'],
    // Optional note printed on every bill PDF; blank prints nothing.
    ['bill_note', 'TEXT'],
    // Editable terms printed on advance and checkout bills.
    ['invoice_terms', 'TEXT'],
    // Invoice reference PREFIX-DATE-SEQUENCE settings.
    ['invoice_date_format', "TEXT DEFAULT 'DDMMYYYY'"],
    ['invoice_sequence_padding', 'INTEGER DEFAULT 3'],
    ['invoice_start_number', 'INTEGER DEFAULT 1'],
    ['invoice_reset', "TEXT DEFAULT 'daily'"],
    ['phone_country_code', "TEXT DEFAULT '91'"],
    ['restaurant_tax_enabled', 'INTEGER DEFAULT 0'],
    ['local_tax_enabled', 'INTEGER DEFAULT 0'],
    ['local_tax_name', "TEXT DEFAULT 'Local Tax'"],
    ['local_tax_amount', 'REAL DEFAULT 0'],
    ['local_tax_max_guests', 'INTEGER DEFAULT 0'],
    ['local_tax_calculation_type', "TEXT DEFAULT 'per_person_per_night'"],
    ['local_tax_rounding_mode', "TEXT DEFAULT 'none'"],
    ['rounding_enabled', 'INTEGER DEFAULT 0'],
    ['room_qr_enabled', 'INTEGER DEFAULT 1'],
    ['guest_portal_enabled', 'INTEGER DEFAULT 1'],
    ['guest_order_enabled', 'INTEGER DEFAULT 1'],
    ['guest_bill_enabled', 'INTEGER DEFAULT 1'],
    ['guest_service_enabled', 'INTEGER DEFAULT 1'],
    ['guest_help_enabled', 'INTEGER DEFAULT 1'],
    ['lan_guest_url', 'TEXT'],
    ['guest_brand_tagline', 'TEXT'],
    ['guest_brand_primary_color', "TEXT DEFAULT '#0f766e'"],
    ['guest_brand_accent_color', "TEXT DEFAULT '#f59e0b'"],
    ['guest_brand_banner_url', 'TEXT'],
    ['wifi_instructions', 'TEXT'],
    ['wifi_name', 'TEXT'],
    ['wifi_password', 'TEXT'],
    ['reception_contact', 'TEXT'],
    ['emergency_contact', 'TEXT'],
    ['room_assignment_mode', "TEXT DEFAULT 'manual'"],
    // Admin and General Manager booking edit switch, off by default.
    ['booking_edit_enabled', 'INTEGER DEFAULT 0'],
    // Generate Bill (without checkout) switch, on by default.
    ['generate_bill_enabled', 'INTEGER DEFAULT 1'],
    // With GST / Without GST choice at reservation and group checkout. On by
    // default; With GST is still the default choice on every checkout.
    ['without_gst_billing_enabled', 'INTEGER DEFAULT 1'],
    // Auto-delete Without GST booking and bill records 20 minutes after
    // checkout. Off by default so hotels opt in from Settings.
    ['without_gst_auto_delete_enabled', 'INTEGER DEFAULT 0'],
    ['default_ac_preference', "TEXT DEFAULT 'ac'"],
    ['auto_assign_on_booking', 'INTEGER DEFAULT 0'],
    ['auto_assign_on_checkin', 'INTEGER DEFAULT 1'],
    ['require_inspected_for_checkin', 'INTEGER DEFAULT 1'],
    // Room number on a booking advance bill. The checkout tax invoice always
    // shows it. Reservation and group bills have their own switch.
    ['advance_bill_show_room', 'INTEGER DEFAULT 1'],
    ['group_advance_bill_show_room', 'INTEGER DEFAULT 1'],
    // One theme per hotel, set by the administrator. Staff and guests cannot
    // change the look of the property's screens.
    ['ui_theme', "TEXT DEFAULT 'classic'"],
    ['ui_theme_locked', 'INTEGER DEFAULT 1'],
    // Weather marker. NULL means the city name is looked up once.
    ['weather_lat', 'REAL'],
    ['weather_lon', 'REAL'],
    ['weather_place', 'TEXT'],
    // Hourly Stay and Same-Day Check-in & Checkout (new in 1.3.8).
    // Disabled by default so existing hotels keep the overnight flow.
    ['hourly_stay_enabled', 'INTEGER DEFAULT 0'],
    ['hourly_base_price', 'REAL DEFAULT 0'],
    ['hourly_min_hours', 'REAL DEFAULT 1'],
    ['hourly_max_hours', 'REAL DEFAULT 12'],
    ['hourly_extra_hour_price', 'REAL DEFAULT 0'],
    ['hourly_grace_minutes', 'INTEGER DEFAULT 15'],
    ['hourly_late_checkout_charge', 'REAL DEFAULT 0'],
    ['hourly_custom_duration_enabled', 'INTEGER DEFAULT 0'],
    ['same_day_enabled', 'INTEGER DEFAULT 0'],
    ['same_day_rate', 'REAL DEFAULT 0'],
    ['same_day_checkin_time', "TEXT DEFAULT '09:00'"],
    ['same_day_checkout_time', "TEXT DEFAULT '18:00'"],
    ['same_day_late_checkout_charge', 'REAL DEFAULT 0'],
    ['same_day_grace_minutes', 'INTEGER DEFAULT 15']
  ],
  payment_refunds: [
    ['restaurant_booking_id', 'TEXT']
  ],
  restaurant_bookings: [
    ['idempotency_key', 'TEXT']
  ],
  restaurant_tables: [
    ['is_active', 'INTEGER DEFAULT 1']
  ],
  // Short unique store code, so a restaurant dish can point at the exact
  // stock product it sells (water bottle, soft drink, rice).
  stock_items: [
    ['code', 'TEXT']
  ],
  // A drink can use one stock item; stock_per_unit says how much one portion
  // takes off. 0 or NULL means the item is not tracked in stock.
  menu_items: [
    ['inventory_item_id', 'TEXT'],
    ['stock_per_unit', 'REAL DEFAULT 0']
  ],
  // Address of the group organizer, printed on the group advance bill.
  group_reservations: [
    ['address', 'TEXT'],
    ['city', 'TEXT'],
    ['state', 'TEXT'],
    ['country', 'TEXT'],
    ['adult_count', 'INTEGER DEFAULT 1'],
    ['child_count', 'INTEGER DEFAULT 0'],
    ['billing_gstin', 'TEXT'],
    ['billing_name', 'TEXT'],
    ['billing_address', 'TEXT'],
    ['billing_city', 'TEXT'],
    ['billing_state', 'TEXT'],
    ['billing_email', 'TEXT'],
    ['billing_phone', 'TEXT']
  ],
  stays: [
    ['checked_in_by', 'TEXT'],
    ['checked_out_by', 'TEXT'],
    ['booking_type', "TEXT DEFAULT 'overnight'"],
    ['ac_preference', 'TEXT'],
    ['expected_check_out_at', 'TEXT'],
    ['hourly_hours', 'REAL'],
    ['hourly_rate', 'REAL'],
    ['same_day_rate', 'REAL'],
    ['late_checkout_charge', 'REAL DEFAULT 0']
  ],
  folios: [
    ['closed_at', 'DATETIME'],
    ['closed_by', 'TEXT'],
    ['invoice_id', 'TEXT']
  ],
  website_integration: [
    ['integration_name', 'TEXT'],
    ['review_token', 'TEXT'],
    ['review_token_generated_at', 'DATETIME'],
    ['review_synced_at', 'DATETIME'],
    ['review_qr_enabled', 'INTEGER DEFAULT 1']
  ],
  invoices: [
    ['document_type', "TEXT DEFAULT 'tax_invoice'"],
    ['place_of_supply', 'TEXT'],
    ['tax_breakdown', 'TEXT'],
    ['snapshot_id', 'TEXT'],
    ['confirmed_by', 'TEXT'],
    ['confirmed_at', 'DATETIME'],
    ['is_locked', 'INTEGER DEFAULT 0'],
    ['notes', 'TEXT'],
    ['customer_name', 'TEXT'],
    ['customer_company', 'TEXT'],
    ['customer_gstin', 'TEXT'],
    ['billing_address', 'TEXT'],
    ['billing_city', 'TEXT'],
    ['billing_state', 'TEXT'],
    ['billing_email', 'TEXT'],
    ['billing_phone', 'TEXT'],
    ['billing_mode', "TEXT DEFAULT 'with_gst'"]
  ],
  restaurant_orders: [
    ['outlet_id', 'TEXT'],
    ['bill_number', 'TEXT'],
    ['payment_status', "TEXT DEFAULT 'unpaid'"],
    ['posted_folio_id', 'TEXT'],
    ['idempotency_key', 'TEXT'],
    ['guest_name', 'TEXT'],
    ['guest_instructions', 'TEXT'],
    ['discount_amount', 'REAL DEFAULT 0'],
    ['updated_at', 'DATETIME']
  ],
  order_items: [
    ['addons_json', 'TEXT'],
    ['kot_round', 'INTEGER DEFAULT 0'],
    // 1 means the sold line already took its stock off the store, so a serve
    // plus a later settle never deducts the same drink twice.
    ['stock_deducted', 'INTEGER DEFAULT 0']
  ],
  kitchen_tickets: [
    ['print_count', 'INTEGER DEFAULT 0'],
    ['printed_at', 'DATETIME'],
    ['cancel_reason', 'TEXT'],
    ['created_by', 'TEXT'],
    ['guest_instructions', 'TEXT']
  ],
  folio_entries: [
    ['idempotency_key', 'TEXT']
  ],
  audit_logs: [
    ['before_value', 'TEXT'],
    ['after_value', 'TEXT'],
    ['device', 'TEXT']
  ],
  stock_movements: [
    ['property_id', 'TEXT'],
    ['unit_cost', 'REAL'],
    ['previous_stock', 'REAL'],
    ['new_stock', 'REAL'],
    ['movement_group', 'TEXT'],
    ['approved_by', 'TEXT']
  ],
  guest_requests: [
    ['resolution_notes', 'TEXT'],
    ['updated_at', 'DATETIME'],
    ['completed_at', 'DATETIME']
  ],
  guest_sessions: [
    ['token_prefix', 'TEXT'],
    ['created_ip', 'TEXT']
  ],
  document_sequences: [
    ['period_key', 'TEXT']
  ],
  room_types: [
    ['ac_pricing_enabled', 'INTEGER DEFAULT 0'],
    ['ac_sale_mode', "TEXT DEFAULT 'both'"],
    ['ac_base_rate', 'REAL'],
    ['non_ac_base_rate', 'REAL'],
    ['hourly_rate', 'REAL'],
    ['same_day_rate', 'REAL']
  ],
  group_room_reservations: [
    ['ac_type', "TEXT DEFAULT 'ac'"],
    ['rate_breakdown', 'TEXT'],
    ['booking_type', "TEXT DEFAULT 'overnight'"],
    ['check_in_at', 'TEXT'],
    ['check_out_at', 'TEXT'],
    ['hourly_hours', 'REAL']
  ],
  rooms: [
    ['bed_type', "TEXT DEFAULT 'queen'"],
    ['ac_type', "TEXT DEFAULT 'ac'"],
    // AC only, Non-AC only or both. Never set to 'both' by the migration.
    ['cooling_capability', "TEXT DEFAULT 'ac'"],
    ['smoking_allowed', 'INTEGER DEFAULT 0'],
    ['accessible', 'INTEGER DEFAULT 0'],
    ['view_type', 'TEXT'],
    ['max_occupancy', 'INTEGER']
  ],
  reservations: [
    ['confirmation_required', 'INTEGER DEFAULT 0'],
    ['total_amount', 'REAL DEFAULT 0'],
    ['advance_required', 'REAL DEFAULT 0'],
    ['advance_due_date', 'TEXT'],
    ['payment_status', "TEXT DEFAULT 'unpaid'"],
    ['rate_plan', "TEXT DEFAULT 'standard'"],
    ['cancellation_reason', 'TEXT'],
    ['cancelled_at', 'DATETIME'],
    ['cancelled_by', 'TEXT'],
    ['refunded_amount', 'REAL DEFAULT 0'],
    ['confirmed_at', 'DATETIME'],
    ['confirmed_by', 'TEXT'],
    ['updated_at', 'DATETIME'],
    ['version', 'INTEGER DEFAULT 1'],
    ['bed_preference', 'TEXT'],
    ['ac_preference', "TEXT DEFAULT 'any'"],
    ['floor_preference', 'TEXT'],
    ['accessibility_required', 'INTEGER DEFAULT 0'],
    ['smoking_preference', "TEXT DEFAULT 'any'"],
    ['amenities_preference', 'TEXT'],
    ['assignment_mode', "TEXT DEFAULT 'manual'"],
    ['assignment_reason', 'TEXT'],
    ['preference_notes', 'TEXT'],
    ['room_count', 'INTEGER DEFAULT 1'],
    ['bill_number', 'TEXT'],
    // Advance money already moved to the folios of a multi-room booking.
    ['advance_allocated', 'REAL DEFAULT 0'],
    ['ota_platform_name', 'TEXT'],
    ['ota_reference', 'TEXT'],
    ['ota_booking_status', 'TEXT'],
    ['ota_booking_date', 'TEXT'],
    ['ota_payment_status', 'TEXT'],
    ['ota_paid_amount', 'REAL DEFAULT 0'],
    ['ota_total_amount', 'REAL DEFAULT 0'],
    ['ota_additional_charges', 'REAL DEFAULT 0'],
    ['ota_discount', 'REAL DEFAULT 0'],
    ['hotel_received_amount', 'REAL DEFAULT 0'],
    ['ota_commission_type', 'TEXT'],
    ['ota_commission_rate', 'REAL DEFAULT 0'],
    ['ota_commission_amount', 'REAL DEFAULT 0'],
    ['expected_settlement', 'REAL DEFAULT 0'],
    ['actual_settlement', 'REAL DEFAULT 0'],
    ['settlement_status', "TEXT DEFAULT 'not_settled'"],
    ['settlement_date', 'TEXT'],
    ['settlement_reference', 'TEXT'],
    ['settlement_notes', 'TEXT'],
    ['ota_booking_notes', 'TEXT'],
    ['ota_payment_method', 'TEXT'],
    ['ota_payment_reference', 'TEXT'],
    ['ota_payment_date', 'TEXT'],
    ['hotel_collection_status', "TEXT DEFAULT 'not_received'"],
    ['internal_notes', 'TEXT'],
    ['ota_modified_at', 'DATETIME'],
    ['local_tax_estimate', 'REAL DEFAULT 0'],
    ['tax_snapshot', 'TEXT'],
    ['website_booking_id', 'TEXT'],
    ['website_reference', 'TEXT'],
    ['website_method', 'TEXT'],
    ['website_sync_status', 'TEXT'],
    ['booking_type', "TEXT DEFAULT 'overnight'"],
    ['check_in_at', 'TEXT'],
    ['check_out_at', 'TEXT'],
    ['hourly_hours', 'REAL'],
    ['hourly_rate', 'REAL'],
    ['same_day_rate', 'REAL']
  ],
  payments: [
    ['restaurant_order_id', 'TEXT'],
    ['restaurant_booking_id', 'TEXT'],
    ['status', "TEXT DEFAULT 'posted'"],
    ['idempotency_key', 'TEXT'],
    ['reversed_at', 'DATETIME'],
    ['reversal_reason', 'TEXT'],
    ['device', 'TEXT']
  ]
};

const INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_payments_idempotency ON payments(property_id, idempotency_key)',
  'CREATE INDEX IF NOT EXISTS idx_booking_documents_reservation ON booking_documents(reservation_id)',
  'CREATE INDEX IF NOT EXISTS idx_checkout_snapshots_stay ON checkout_snapshots(stay_id)',
  'CREATE INDEX IF NOT EXISTS idx_lan_sessions_active ON lan_sessions(is_active, last_seen_at)',
  'CREATE INDEX IF NOT EXISTS idx_lan_devices_property ON lan_devices(property_id, authorization_status)',
  'CREATE INDEX IF NOT EXISTS idx_lan_devices_ip ON lan_devices(property_id, ip_address)',
  'CREATE INDEX IF NOT EXISTS idx_dns_records_zone ON dns_records(zone_id, name, type)',
  'CREATE INDEX IF NOT EXISTS idx_dns_records_name ON dns_records(name, type)',
  'CREATE INDEX IF NOT EXISTS idx_dns_filters_kind ON dns_filters(kind, pattern)',
  'CREATE INDEX IF NOT EXISTS idx_dns_filters_source ON dns_filters(source)',
  'CREATE INDEX IF NOT EXISTS idx_dns_logs_created ON dns_query_logs(created_at)',
  'CREATE INDEX IF NOT EXISTS idx_dns_logs_domain ON dns_query_logs(domain)',
  'CREATE INDEX IF NOT EXISTS idx_folio_entries_folio ON folio_entries(folio_id)',
  'CREATE INDEX IF NOT EXISTS idx_reservations_room_dates ON reservations(assigned_room_id, check_in_date, check_out_date)',
  'CREATE INDEX IF NOT EXISTS idx_folio_entries_idempotency ON folio_entries(folio_id, idempotency_key)',
  'CREATE INDEX IF NOT EXISTS idx_hotel_expenses_property_date ON hotel_expenses(property_id, expense_date)',
  'CREATE INDEX IF NOT EXISTS idx_restaurant_bookings_property_date ON restaurant_bookings(property_id, booking_date)',
  'CREATE INDEX IF NOT EXISTS idx_payments_restaurant_booking ON payments(restaurant_booking_id)',
  'CREATE INDEX IF NOT EXISTS idx_folio_entries_date ON folio_entries(date)',
  'CREATE INDEX IF NOT EXISTS idx_restaurant_orders_settled ON restaurant_orders(status, settled_at)',
  'CREATE INDEX IF NOT EXISTS idx_hotel_expenses_status_date ON hotel_expenses(status, expense_date)',
  'CREATE INDEX IF NOT EXISTS idx_payments_created ON payments(created_at)',
  'CREATE INDEX IF NOT EXISTS idx_rooms_operational ON rooms(operational_status)',
  'CREATE INDEX IF NOT EXISTS idx_stays_status_out ON stays(status, expected_check_out)',
  'CREATE INDEX IF NOT EXISTS idx_reservations_checkin ON reservations(check_in_date)',
  'CREATE INDEX IF NOT EXISTS idx_stock_items_property ON stock_items(property_id)',
  'CREATE INDEX IF NOT EXISTS idx_stock_movements_item ON stock_movements(stock_item_id, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_stock_movements_property ON stock_movements(property_id, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_room_qr_property ON room_qr_codes(property_id, is_active)',
  'CREATE INDEX IF NOT EXISTS idx_guest_sessions_stay ON guest_sessions(stay_id, status)',
  'CREATE INDEX IF NOT EXISTS idx_guest_sessions_token ON guest_sessions(token_hash)',
  'CREATE INDEX IF NOT EXISTS idx_guest_requests_property ON guest_requests(property_id, status, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_guest_requests_stay ON guest_requests(stay_id, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_suppliers_property ON suppliers(property_id, status)',
  'CREATE INDEX IF NOT EXISTS idx_purchase_orders_property ON purchase_orders(property_id, order_date)',
  'CREATE INDEX IF NOT EXISTS idx_purchase_order_items_po ON purchase_order_items(purchase_order_id)',
  'CREATE INDEX IF NOT EXISTS idx_menu_addons_item ON menu_addons(menu_item_id)',
  'CREATE INDEX IF NOT EXISTS idx_menu_items_inventory ON menu_items(inventory_item_id)',
  'CREATE INDEX IF NOT EXISTS idx_stock_movements_reference ON stock_movements(reference)',
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_items_code ON stock_items(property_id, code)',
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_items_unique_name ON stock_items(property_id, name COLLATE NOCASE)',
  'CREATE INDEX IF NOT EXISTS idx_room_allocations_room ON room_allocations(property_id, room_id, allocation_status)',
  'CREATE INDEX IF NOT EXISTS idx_room_allocations_reservation ON room_allocations(reservation_id, allocation_status)',
  'CREATE INDEX IF NOT EXISTS idx_room_allocations_stay ON room_allocations(stay_id, allocation_status)',
  'CREATE INDEX IF NOT EXISTS idx_reservations_room_type_dates ON reservations(property_id, room_type_id, check_in_date, check_out_date)',
  'CREATE INDEX IF NOT EXISTS idx_reservations_ota_source ON reservations(property_id, booking_source, ota_reference)',
  'CREATE INDEX IF NOT EXISTS idx_reservations_ota_settlement ON reservations(property_id, settlement_status)',
  'CREATE INDEX IF NOT EXISTS idx_ota_settlements_reservation ON ota_settlements(reservation_id)',
  'CREATE INDEX IF NOT EXISTS idx_ota_settlements_property ON ota_settlements(property_id, settlement_date)',
  'CREATE INDEX IF NOT EXISTS idx_notifications_property ON notifications(property_id, is_read, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_notifications_entity ON notifications(property_id, entity_type, entity_id)',
  'CREATE INDEX IF NOT EXISTS idx_kitchen_tickets_orders ON kitchen_tickets(order_id, round_number)',
  // Hot list screens: every one of these filters by property and a status or a
  // date. Without the index SQLite reads the whole table on each screen open,
  // which is what made a busy hotel's PMS feel slow.
  'CREATE INDEX IF NOT EXISTS idx_stays_property_status ON stays(property_id, status)',
  'CREATE INDEX IF NOT EXISTS idx_stays_property_checkout ON stays(property_id, expected_check_out)',
  'CREATE INDEX IF NOT EXISTS idx_reservations_property_status ON reservations(property_id, status)',
  'CREATE INDEX IF NOT EXISTS idx_reservations_property_checkin ON reservations(property_id, check_in_date)',
  'CREATE INDEX IF NOT EXISTS idx_folios_property_status ON folios(property_id, status)',
  'CREATE INDEX IF NOT EXISTS idx_folios_stay ON folios(stay_id)',
  'CREATE INDEX IF NOT EXISTS idx_guests_property_phone ON guests(property_id, phone)',
  'CREATE INDEX IF NOT EXISTS idx_guests_property_name ON guests(property_id, first_name, last_name)',
  'CREATE INDEX IF NOT EXISTS idx_rooms_property_status ON rooms(property_id, operational_status)',
  'CREATE INDEX IF NOT EXISTS idx_room_types_property ON room_types(property_id)',
  'CREATE INDEX IF NOT EXISTS idx_restaurant_orders_property_status ON restaurant_orders(property_id, status)',
  'CREATE INDEX IF NOT EXISTS idx_restaurant_orders_property_created ON restaurant_orders(property_id, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id)',
  'CREATE INDEX IF NOT EXISTS idx_housekeeping_tasks_property ON housekeeping_tasks(property_id, status)',
  'CREATE INDEX IF NOT EXISTS idx_maintenance_tickets_property ON maintenance_tickets(property_id, status)',
  'CREATE INDEX IF NOT EXISTS idx_menu_items_property ON menu_items(property_id, category_id)',
  'CREATE INDEX IF NOT EXISTS idx_payments_property_created ON payments(property_id, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_audit_logs_property_created ON audit_logs(property_id, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_job_queue_due ON job_queue(status, run_at)'
];

// A property may register an OTA reference only once per platform, ignoring
// case and surrounding whitespace. Cancelled bookings keep their row and its
// reference, so the constraint still blocks a silent overwrite.
const OTA_UNIQUE_INDEX =
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_reservations_ota_unique
   ON reservations(property_id, booking_source,
                  lower(trim(ota_reference)),
                  lower(trim(COALESCE(ota_platform_name, ''))))
   WHERE ota_reference IS NOT NULL AND trim(ota_reference) != ''`;

// Obsolete local-tax date activation fields. Dropped where the SQLite build
// supports it; leaving them on an old build is harmless because nothing reads
// them any more.
const OBSOLETE_COLUMNS = [
  ['properties', 'local_tax_start_date'],
  ['properties', 'local_tax_end_date']
];

async function tableExists(table) {
  const row = await db.get(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    [table]
  );
  return Boolean(row);
}

async function applyMigrations() {
  // Fresh databases created before this release may not have the allocation
  // ledger in schema.sql when restored from an older package.
  await db.exec(`CREATE TABLE IF NOT EXISTS room_allocations (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    reservation_id TEXT,
    stay_id TEXT,
    room_id TEXT NOT NULL,
    guest_id TEXT,
    previous_room_id TEXT,
    allocation_status TEXT NOT NULL DEFAULT 'assigned',
    assigned_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    assigned_by TEXT,
    released_at DATETIME,
    released_by TEXT,
    release_reason TEXT,
    allocation_reason TEXT
  )`);
  // LAN Manager device registry (new in 1.2.2). Additive on every install.
  await db.exec(`CREATE TABLE IF NOT EXISTS lan_devices (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    device_name TEXT NOT NULL,
    device_type TEXT DEFAULT 'staff',
    ip_address TEXT,
    mac_address TEXT,
    assigned_role TEXT,
    authorization_status TEXT DEFAULT 'authorized',
    last_seen DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  // Built-in DNS server (new in 1.2.2). Configuration lives in system_settings.
  await db.exec(`CREATE TABLE IF NOT EXISTS dns_zones (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    ttl INTEGER DEFAULT 300,
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  await db.exec(`CREATE TABLE IF NOT EXISTS dns_records (
    id TEXT PRIMARY KEY,
    zone_id TEXT NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    content TEXT NOT NULL,
    ttl INTEGER,
    priority INTEGER,
    weight INTEGER,
    port INTEGER,
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (zone_id) REFERENCES dns_zones(id) ON DELETE CASCADE
  )`);
  await db.exec(`CREATE TABLE IF NOT EXISTS dns_filters (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL DEFAULT 'block',
    pattern TEXT NOT NULL,
    source TEXT DEFAULT 'manual',
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  await db.exec(`CREATE TABLE IF NOT EXISTS dns_blocklist_sources (
    id TEXT PRIMARY KEY,
    name TEXT,
    url TEXT NOT NULL,
    is_active INTEGER DEFAULT 1,
    entry_count INTEGER DEFAULT 0,
    last_updated DATETIME,
    last_error TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  await db.exec(`CREATE TABLE IF NOT EXISTS dns_query_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_ip TEXT,
    domain TEXT NOT NULL,
    qtype TEXT,
    action TEXT NOT NULL,
    rcode INTEGER DEFAULT 0,
    latency_ms INTEGER,
    upstream TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  // Nexuzy Booking website integration (new in 1.3.0). One row per property.
  // The integration is inert until an administrator enables it.
  await db.exec(`CREATE TABLE IF NOT EXISTS website_integration (
    property_id TEXT PRIMARY KEY,
    is_enabled INTEGER DEFAULT 0,
    integration_name TEXT,
    base_url TEXT,
    key_id TEXT,
    secret_enc TEXT,
    secret_hash TEXT,
    secret_hint TEXT,
    permissions TEXT,
    sync_interval INTEGER DEFAULT 10,
    availability_days INTEGER DEFAULT 90,
    availability_enabled INTEGER DEFAULT 1,
    reservation_enabled INTEGER DEFAULT 1,
    payment_enabled INTEGER DEFAULT 1,
    last_success_at DATETIME,
    last_error TEXT,
    last_error_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id)
  )`);
  await db.exec(`CREATE TABLE IF NOT EXISTS website_sync_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    property_id TEXT NOT NULL,
    direction TEXT NOT NULL,
    event_type TEXT NOT NULL,
    event_id TEXT,
    status TEXT NOT NULL DEFAULT 'ok',
    detail TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  await db.run('CREATE INDEX IF NOT EXISTS idx_website_sync_log_property ON website_sync_log(property_id, created_at)');

  // Pre-checkout guest bills. Each row is an immutable snapshot with its own
  // invoice number. These tables never change a stay, room, folio or payment.
  await db.exec(`CREATE TABLE IF NOT EXISTS generated_bills (
    id TEXT PRIMARY KEY,
    bill_number TEXT NOT NULL UNIQUE,
    property_id TEXT NOT NULL,
    scope_type TEXT NOT NULL,
    scope_id TEXT NOT NULL,
    stay_id TEXT,
    reservation_id TEXT,
    group_id TEXT,
    primary_folio_id TEXT,
    invoice_kind TEXT NOT NULL DEFAULT 'tax_invoice',
    is_tax_invoice INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'issued',
    guest_name TEXT,
    booking_reference TEXT,
    invoice_date TEXT NOT NULL,
    grand_total REAL DEFAULT 0,
    paid_amount REAL DEFAULT 0,
    advance_paid REAL DEFAULT 0,
    balance_due REAL DEFAULT 0,
    total_tax REAL DEFAULT 0,
    fingerprint TEXT,
    cumulative_state_json TEXT,
    payload_json TEXT NOT NULL,
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id)
  )`);
  await db.exec(`CREATE TABLE IF NOT EXISTS generated_bill_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bill_id TEXT NOT NULL,
    property_id TEXT NOT NULL,
    folio_id TEXT,
    stay_id TEXT,
    state_json TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (bill_id) REFERENCES generated_bills(id) ON DELETE CASCADE,
    FOREIGN KEY (property_id) REFERENCES properties(id)
  )`);
  await db.run('CREATE INDEX IF NOT EXISTS idx_generated_bills_scope ON generated_bills(property_id, scope_type, scope_id, created_at)');
  await db.run('CREATE INDEX IF NOT EXISTS idx_generated_bills_stay ON generated_bills(stay_id, created_at)');
  await db.run('CREATE INDEX IF NOT EXISTS idx_generated_bills_folio ON generated_bill_sources(folio_id, id)');

  // Optional guest GSTIN management (new in 1.3.9). Existing invoices keep
  // their original rows; new snapshot columns are added without data loss.
  await db.exec(`CREATE TABLE IF NOT EXISTS gstin_audit_log (
    id TEXT PRIMARY KEY, property_id TEXT NOT NULL, reservation_id TEXT, folio_id TEXT,
    invoice_id TEXT, group_id TEXT, group_room_reservation_id TEXT, guest_id TEXT,
    previous_gstin TEXT, new_gstin TEXT, previous_billing_json TEXT, new_billing_json TEXT,
    changed_by TEXT, reason TEXT, amendment_ref TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  await db.exec(`CREATE TABLE IF NOT EXISTS invoice_amendments (
    id TEXT PRIMARY KEY, property_id TEXT NOT NULL, invoice_id TEXT NOT NULL,
    amendment_number TEXT NOT NULL UNIQUE, previous_gstin TEXT, new_gstin TEXT,
    previous_billing_json TEXT, new_billing_json TEXT, reason TEXT, created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  await db.run('CREATE INDEX IF NOT EXISTS idx_gstin_audit_property ON gstin_audit_log(property_id, created_at)');
  await db.run('CREATE INDEX IF NOT EXISTS idx_gstin_audit_folio ON gstin_audit_log(folio_id)');
  await db.run('CREATE INDEX IF NOT EXISTS idx_invoice_amendments_invoice ON invoice_amendments(invoice_id)');

  const applied = [];
  for (const [table, columns] of Object.entries(COLUMNS)) {
    if (!(await tableExists(table))) continue;
    const existing = await db.all(`PRAGMA table_info("${table}")`);
    const names = new Set(existing.map(c => c.name));
    for (const [name, definition] of columns) {
      if (names.has(name)) continue;
      await db.run(`ALTER TABLE "${table}" ADD COLUMN "${name}" ${definition}`);
      applied.push(`${table}.${name}`);
    }
  }

  // Existing rooms keep the cooling type they already had. A room is never
  // silently promoted to 'both'; the hotel must choose that in Room Management.
  await db.run(
    `UPDATE rooms
     SET cooling_capability = CASE WHEN lower(COALESCE(ac_type, 'ac')) = 'non_ac' THEN 'non_ac' ELSE 'ac' END
     WHERE cooling_capability IS NULL OR trim(cooling_capability) = ''`
  );

  // Every stock item gets a short store code once. The code is what a
  // restaurant drink shows, so the bar and the store speak the same number.
  await db.run(
    `UPDATE stock_items
     SET code = 'STK-' || printf('%04d', rowid)
     WHERE code IS NULL OR trim(code) = ''`
  );

  // Demand-based dynamic room pricing (new in 1.3.4). Additive only: an
  // existing hotel keeps its rates and sees no change until it turns the
  // feature on in Settings.
  await db.exec(`CREATE TABLE IF NOT EXISTS demand_pricing_settings (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL UNIQUE,
    is_enabled INTEGER DEFAULT 0,
    high_demand_enabled INTEGER DEFAULT 1,
    high_demand_threshold REAL DEFAULT 80,
    high_adjustment_type TEXT DEFAULT 'percent',
    high_adjustment_value REAL DEFAULT 15,
    max_increase_percent REAL DEFAULT 30,
    normal_demand_threshold REAL DEFAULT 70,
    low_demand_enabled INTEGER DEFAULT 1,
    low_demand_threshold REAL DEFAULT 40,
    low_adjustment_type TEXT DEFAULT 'percent',
    low_adjustment_value REAL DEFAULT 10,
    max_discount_percent REAL DEFAULT 25,
    automatic_low_discount INTEGER DEFAULT 0,
    min_room_price REAL DEFAULT 0,
    max_room_price REAL DEFAULT 0,
    max_daily_change_percent REAL DEFAULT 20,
    evaluation_interval_minutes INTEGER DEFAULT 15,
    minimum_available_rooms INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  await db.exec(`CREATE TABLE IF NOT EXISTS demand_pricing_snapshots (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    room_type_id TEXT NOT NULL,
    ac_type TEXT NOT NULL,
    stay_date TEXT NOT NULL,
    total_sellable_rooms INTEGER DEFAULT 0,
    booked_rooms INTEGER DEFAULT 0,
    occupancy_percent REAL DEFAULT 0,
    demand_level TEXT DEFAULT 'normal',
    base_rate REAL DEFAULT 0,
    selling_rate REAL DEFAULT 0,
    calculated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  await db.exec(`CREATE TABLE IF NOT EXISTS demand_pricing_recommendations (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    room_type_id TEXT NOT NULL,
    ac_type TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    original_rate REAL DEFAULT 0,
    suggested_rate REAL DEFAULT 0,
    discount_percent REAL DEFAULT 0,
    reason TEXT,
    status TEXT DEFAULT 'pending',
    created_by TEXT,
    approved_by TEXT,
    approved_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  await db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_demand_snapshot_key
    ON demand_pricing_snapshots(property_id, room_type_id, ac_type, stay_date)`);
  await db.exec(`CREATE INDEX IF NOT EXISTS idx_demand_recommendations_property
    ON demand_pricing_recommendations(property_id, status, start_date)`);

  // An active order with no items can never be billed. An older build left
  // these behind after a failed save, and they block the table for ever.
  await db.run(
    `UPDATE restaurant_orders
     SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
     WHERE status = 'active'
       AND NOT EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = restaurant_orders.id)`
  ).catch(() => {});

  // A table must only show OPEN while its order is really open. Older data kept
  // the pointer after the bill was settled, so the floor showed an old order
  // number on a free table.
  await db.run(
    `UPDATE restaurant_tables
     SET status = 'available', current_order_id = NULL
     WHERE current_order_id IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM restaurant_orders o
         WHERE o.id = restaurant_tables.current_order_id AND o.status = 'active'
       )`
  ).catch(() => {});

  // An installation that had the legacy "round to nearest rupee" flag enabled
  // keeps that behaviour when the rounding mode column is first added.
  if (applied.includes('properties.local_tax_rounding_mode')) {
    await db.run(
      "UPDATE properties SET local_tax_rounding_mode = 'round_final' WHERE COALESCE(rounding_enabled, 0) = 1 AND local_tax_rounding_mode = 'none'"
    );
  }

  // Hotel timing defaults changed to 10:00 check-in and 09:30 check-out. A
  // property still on the old defaults is moved once; a hotel that already set
  // its own times keeps them, and the marker stops a later 14:00 choice from
  // being overwritten on the next start.
  const timesMarker = await db.get(
    "SELECT setting_value FROM system_settings WHERE setting_key = 'default_bill_times_v2'"
  ).catch(() => null);
  if (!timesMarker) {
    await db.run("UPDATE properties SET checkin_time = '10:00' WHERE checkin_time IS NULL OR checkin_time = '' OR checkin_time = '14:00'");
    await db.run("UPDATE properties SET checkout_time = '09:30' WHERE checkout_time IS NULL OR checkout_time = '' OR checkout_time = '11:00'");
    await db.run(
      "INSERT OR REPLACE INTO system_settings (setting_key, setting_value, updated_at) VALUES ('default_bill_times_v2', 'done', CURRENT_TIMESTAMP)"
    ).catch(() => {});
  }

  // OTA settlement ledger is additive and safe on every existing install.
  await db.exec(`CREATE TABLE IF NOT EXISTS ota_settlements (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    reservation_id TEXT NOT NULL,
    amount REAL NOT NULL,
    settlement_date TEXT,
    reference TEXT,
    notes TEXT,
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  // Staff notification inbox. Additive: existing alerts are never rewritten.
  await db.exec(`CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    message TEXT,
    severity TEXT DEFAULT 'info',
    entity_type TEXT,
    entity_id TEXT,
    link TEXT,
    metadata TEXT,
    is_read INTEGER DEFAULT 0,
    read_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  for (const [table, column] of OBSOLETE_COLUMNS) {
    if (!(await tableExists(table))) continue;
    const existing = await db.all(`PRAGMA table_info("${table}")`);
    if (!existing.some(c => c.name === column)) continue;
    try {
      await db.run(`ALTER TABLE "${table}" DROP COLUMN "${column}"`);
      applied.push(`${table}.${column} (removed)`);
    } catch (err) {
      // SQLite before 3.35 cannot drop a column. The field is no longer read,
      // so the upgrade is still safe.
      console.warn(`Local tax date column ${table}.${column} left in place: ${err.message}`);
    }
  }

  // One round trip to the database engine instead of one per index. A startup
  // with 60 indexes used to queue 60 separate statements; on a slow disk that
  // was a visible wait before the window opened.
  const indexStatements = [...INDEXES, OTA_UNIQUE_INDEX];
  try {
    await db.exec(`${indexStatements.join(';\n')};`);
  } catch (err) {
    // Older SQLite builds, a restored schema with duplicate OTA references, or
    // one invalid statement must never block startup: retry one at a time so
    // every index that can be created still is.
    for (const sql of indexStatements) {
      try {
        await db.run(sql);
      } catch (inner) {
        if (!/already exists/i.test(inner.message)) {
          console.warn(`Migration index warning: ${inner.message}`);
        }
      }
    }
  }

  // Accounting (new in 1.3.2). Tables are added only when missing and each
  // existing property gets the default chart of accounts once. A hotel that
  // already renamed or added accounts keeps every row it has.
  await ensureAccountingSchema(db);
  await ensureLoyaltySchema(db);
  await ensureGroupCheckoutSchema(db);
  // Nexuzy PMS Cloud is optional and disabled by default. Its tables hold only
  // this hotel's connection settings and a short retry queue, never hotel
  // business records.
  try {
    await require('../services/cloud/config').ensureSchema();
  } catch (err) {
    console.warn(`Cloud connection schema could not be ensured: ${err.message}`);
  }
  const accountsCreated = await ensureAllProperties(db);
  if (accountsCreated) console.log(`✓ Default chart of accounts ready for existing properties`);

  if (applied.length) {
    console.log(`✓ Applied ${applied.length} additive schema migration(s)`);
  }
  return applied;
}

// Repeat guest recognition and loyalty pricing. Every table is additive and
// safe for existing hotel databases. Loyalty stays disabled until configured.
async function ensureLoyaltySchema(conn) {
  await conn.exec(`
    CREATE TABLE IF NOT EXISTS loyalty_settings (
      property_id TEXT PRIMARY KEY, enabled INTEGER DEFAULT 0, auto_recognition INTEGER DEFAULT 1,
      min_booking_nights INTEGER DEFAULT 1, max_discount_percent REAL DEFAULT 100,
      max_discount_per_booking REAL DEFAULT 0, min_room_price REAL DEFAULT 0,
      room_type_ids TEXT, channels TEXT, weekdays TEXT, offer_start TEXT, offer_end TEXT,
      allow_stacking INTEGER DEFAULT 0, allow_manual_override INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS loyalty_tiers (
      id TEXT PRIMARY KEY, property_id TEXT NOT NULL, name TEXT NOT NULL, metric TEXT DEFAULT 'stays',
      min_value REAL DEFAULT 0, max_value REAL, discount_type TEXT DEFAULT 'percent',
      discount_value REAL DEFAULT 0, sort_order INTEGER DEFAULT 0, is_active INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS loyalty_quotes (
      id TEXT PRIMARY KEY, property_id TEXT NOT NULL, guest_id TEXT, room_type_id TEXT,
      check_in TEXT, check_out TEXT, nights INTEGER, rooms INTEGER, channel TEXT,
      breakdown TEXT, created_by TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS loyalty_discount_audit (
      id TEXT PRIMARY KEY, property_id TEXT NOT NULL, guest_id TEXT, booking_id TEXT, stay_id TEXT,
      booking_channel TEXT, loyalty_tier TEXT, completed_stays_at_quote INTEGER DEFAULT 0,
      completed_nights_at_quote INTEGER DEFAULT 0, lifetime_revenue_at_quote REAL DEFAULT 0,
      base_room_amount REAL DEFAULT 0, seasonal_adjustment REAL DEFAULT 0, demand_adjustment REAL DEFAULT 0,
      extra_guest_charges REAL DEFAULT 0, loyalty_discount REAL DEFAULT 0, promotion_discount REAL DEFAULT 0,
      final_room_amount REAL DEFAULT 0, taxable_amount REAL DEFAULT 0, gst_amount REAL DEFAULT 0,
      total_amount REAL DEFAULT 0, staff_id TEXT, override_reason TEXT, breakdown TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_loyalty_tiers_property ON loyalty_tiers(property_id);
    CREATE INDEX IF NOT EXISTS idx_loyalty_quotes_property ON loyalty_quotes(property_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_loyalty_audit_property ON loyalty_discount_audit(property_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_guests_property_phone ON guests(property_id, phone);
    CREATE INDEX IF NOT EXISTS idx_guests_property_email ON guests(property_id, email);
  `);
}

async function ensureGroupCheckoutSchema(conn) {
  await conn.exec(`
    CREATE TABLE IF NOT EXISTS folio_transfers (
      id TEXT PRIMARY KEY, property_id TEXT NOT NULL, group_id TEXT NOT NULL,
      source_folio_id TEXT NOT NULL, destination_folio_id TEXT NOT NULL, amount REAL NOT NULL,
      transfer_reference TEXT NOT NULL UNIQUE, reason TEXT, status TEXT DEFAULT 'posted',
      idempotency_key TEXT, created_by TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      reversed_by TEXT, reversed_at DATETIME, reversal_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_folio_transfers_group ON folio_transfers(property_id, group_id, created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_folio_transfers_idempotency ON folio_transfers(property_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
    CREATE TABLE IF NOT EXISTS group_advance_allocations (
      id TEXT PRIMARY KEY, property_id TEXT NOT NULL, group_id TEXT NOT NULL,
      room_slot_id TEXT, folio_id TEXT, allocation_amount REAL NOT NULL,
      allocation_type TEXT NOT NULL, reference_id TEXT, notes TEXT,
      status TEXT DEFAULT 'active', applied_at DATETIME, created_by TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP, reversed_by TEXT,
      reversed_at DATETIME, reversal_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_group_advance_alloc_group ON group_advance_allocations(property_id, group_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_group_advance_alloc_room ON group_advance_allocations(group_id, room_slot_id, status);
    CREATE TABLE IF NOT EXISTS group_settlement_snapshots (
      id TEXT PRIMARY KEY, property_id TEXT NOT NULL, group_id TEXT NOT NULL,
      document_id TEXT, document_number TEXT, total_charges REAL DEFAULT 0,
      total_payments REAL DEFAULT 0, total_advance REAL DEFAULT 0,
      transferred_balance REAL DEFAULT 0, outstanding REAL DEFAULT 0,
      snapshot_data TEXT, created_by TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_group_settlement_group ON group_settlement_snapshots(group_id, created_at);
  `);
}

module.exports = { applyMigrations, COLUMNS, ensureLoyaltySchema, ensureGroupCheckoutSchema };
