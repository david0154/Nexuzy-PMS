-- Nexuzy PMS Database Schema (SQLite compatible)
-- Conforms to Nexuzy PMS PRD: Hotel, Restaurant, POS, Folios, GST, Group Stays, Inventory

PRAGMA foreign_keys = ON;

-- Properties
CREATE TABLE IF NOT EXISTS properties (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    code TEXT NOT NULL UNIQUE,
    gstin TEXT,
    address TEXT,
    city TEXT,
    state TEXT,
    country TEXT DEFAULT 'India',
    phone TEXT,
    email TEXT,
    currency TEXT DEFAULT 'INR',
    currency_symbol TEXT DEFAULT '₹',
    timezone TEXT DEFAULT 'Asia/Kolkata',
    business_date TEXT NOT NULL,
    checkin_time TEXT DEFAULT '10:00',
    checkout_time TEXT DEFAULT '09:30',
    bank_name TEXT,
    bank_account_number TEXT,
    bank_ifsc TEXT,
    bank_branch TEXT,
    upi_id TEXT,
    upi_name TEXT,
    default_room_tax_rate REAL DEFAULT 12.0,
    default_restaurant_tax_rate REAL DEFAULT 5.0,
    restaurant_tax_enabled INTEGER DEFAULT 0,
    local_tax_enabled INTEGER DEFAULT 0,
    local_tax_name TEXT DEFAULT 'Local Tax',
    local_tax_amount REAL DEFAULT 0,
    local_tax_max_guests INTEGER DEFAULT 0,
    local_tax_calculation_type TEXT DEFAULT 'per_person_per_night',
    local_tax_rounding_mode TEXT DEFAULT 'none',
    rounding_enabled INTEGER DEFAULT 0,
    room_qr_enabled INTEGER DEFAULT 1,
    guest_portal_enabled INTEGER DEFAULT 1,
    guest_order_enabled INTEGER DEFAULT 1,
    guest_bill_enabled INTEGER DEFAULT 1,
    guest_service_enabled INTEGER DEFAULT 1,
    guest_help_enabled INTEGER DEFAULT 1,
    lan_guest_url TEXT,
    -- Guest Portal branding shown on local and internet Room QR pages.
    guest_brand_tagline TEXT,
    guest_brand_primary_color TEXT DEFAULT '#0f766e',
    guest_brand_accent_color TEXT DEFAULT '#f59e0b',
    guest_brand_banner_url TEXT,
    wifi_instructions TEXT,
    wifi_name TEXT,
    wifi_password TEXT,
    reception_contact TEXT,
    emergency_contact TEXT,
    require_advance_for_confirmation INTEGER DEFAULT 0,
    advance_percentage REAL DEFAULT 30.0,
    advance_due_days INTEGER DEFAULT 3,
    invoice_prefix TEXT DEFAULT 'INV',
    logo_url TEXT DEFAULT '/logo.png',
    website_name TEXT,
    website_url TEXT,
    signature_url TEXT,
    signatory_name TEXT,
    signatory_title TEXT,
    -- Optional free text printed on every guest bill (advance receipt, tax
    -- invoice, checkout bill and restaurant bill). Empty hides the NOTE block.
    bill_note TEXT,
    -- Editable terms and conditions printed on advance and checkout bills.
    invoice_terms TEXT,
    -- Invoice reference PREFIX-DATE-SEQUENCE settings.
    invoice_date_format TEXT DEFAULT 'DDMMYYYY',
    invoice_sequence_padding INTEGER DEFAULT 3,
    invoice_start_number INTEGER DEFAULT 1,
    invoice_reset TEXT DEFAULT 'daily',
    phone_country_code TEXT DEFAULT '91',
    default_ac_preference TEXT DEFAULT 'ac', -- policy for a mixed category with no choice
    room_assignment_mode TEXT DEFAULT 'manual', -- 'auto' or 'manual'
    booking_edit_enabled INTEGER DEFAULT 0, -- admin/GM can edit dates, room, rate and guest name
    generate_bill_enabled INTEGER DEFAULT 1, -- Generate Bill without checkout button and route
    without_gst_billing_enabled INTEGER DEFAULT 1, -- show With GST / Without GST choice at reservation and group checkout
    without_gst_auto_delete_enabled INTEGER DEFAULT 0, -- auto-delete Without GST records 20 minutes after checkout
    auto_assign_on_booking INTEGER DEFAULT 0,
    auto_assign_on_checkin INTEGER DEFAULT 1,
    require_inspected_for_checkin INTEGER DEFAULT 1,
    advance_bill_show_room INTEGER DEFAULT 1, -- room number on a reservation advance bill
    group_advance_bill_show_room INTEGER DEFAULT 1, -- room number on a group advance bill
    -- Hourly Stay and Same-Day Check-in & Checkout (new in 1.3.8). Both are
    -- disabled by default and operate independently from each other.
    hourly_stay_enabled INTEGER DEFAULT 0,
    hourly_base_price REAL DEFAULT 0,
    hourly_min_hours REAL DEFAULT 1,
    hourly_max_hours REAL DEFAULT 12,
    hourly_extra_hour_price REAL DEFAULT 0,
    hourly_grace_minutes INTEGER DEFAULT 15,
    hourly_late_checkout_charge REAL DEFAULT 0,
    hourly_custom_duration_enabled INTEGER DEFAULT 0,
    same_day_enabled INTEGER DEFAULT 0,
    same_day_rate REAL DEFAULT 0,
    same_day_checkin_time TEXT DEFAULT '09:00',
    same_day_checkout_time TEXT DEFAULT '18:00',
    same_day_late_checkout_charge REAL DEFAULT 0,
    same_day_grace_minutes INTEGER DEFAULT 15,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- System & Integration Settings (SMTP, Google Drive, Backups)
CREATE TABLE IF NOT EXISTS system_settings (
    setting_key TEXT PRIMARY KEY,
    setting_value TEXT NOT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Users & Roles
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    property_id TEXT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    full_name TEXT NOT NULL,
    email TEXT,
    phone TEXT,
    role TEXT NOT NULL, -- 'admin', 'general_manager', 'front_desk', 'cashier', 'captain', 'waiter', 'kitchen', 'housekeeping', 'maintenance', 'inventory', 'accountant'
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id)
);

-- Room Types
CREATE TABLE IF NOT EXISTS room_types (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    name TEXT NOT NULL,
    code TEXT NOT NULL,
    base_rate REAL NOT NULL,
    -- Independent AC / Non-AC pricing (new in 1.3.2). Disabled by default so
    -- an upgraded hotel keeps its single legacy base_rate until it opts in.
    ac_pricing_enabled INTEGER DEFAULT 0,
    ac_sale_mode TEXT DEFAULT 'both',            -- 'ac', 'non_ac', 'both'
    ac_base_rate REAL,
    non_ac_base_rate REAL,
    -- Optional category-specific tariffs for hourly and same-day bookings.
    hourly_rate REAL,
    same_day_rate REAL,
    max_occupancy INTEGER DEFAULT 2,
    extra_adult_rate REAL DEFAULT 500,
    tax_rate REAL DEFAULT 12.0, -- GST rate %
    hsn_sac TEXT DEFAULT '996311',
    amenities TEXT, -- JSON string or comma-separated
    description TEXT,
    FOREIGN KEY (property_id) REFERENCES properties(id)
);

-- Individual Rooms
CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    room_number TEXT NOT NULL,
    room_type_id TEXT NOT NULL,
    floor TEXT,
    building TEXT DEFAULT 'Main Wing',
    operational_status TEXT DEFAULT 'available', -- 'available', 'occupied', 'out_of_order', 'out_of_service', 'blocked'
    housekeeping_status TEXT DEFAULT 'clean',    -- 'clean', 'dirty', 'cleaning', 'inspected', 'dnd'
    maintenance_status TEXT DEFAULT 'ok',        -- 'ok', 'reported', 'under_repair'
    rate_override REAL,
    features TEXT,
    bed_type TEXT DEFAULT 'queen',               -- 'single', 'double', 'queen', 'king', 'twin'
    ac_type TEXT DEFAULT 'ac',                   -- 'ac', 'non_ac' (legacy default)
    cooling_capability TEXT DEFAULT 'ac',        -- 'ac', 'non_ac', 'both'
    smoking_allowed INTEGER DEFAULT 0,
    accessible INTEGER DEFAULT 0,
    view_type TEXT,
    max_occupancy INTEGER,
    UNIQUE(property_id, room_number),
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (room_type_id) REFERENCES room_types(id)
);

-- Guests
-- Property loyalty settings for repeat guest pricing (disabled by default).
CREATE TABLE IF NOT EXISTS loyalty_settings (
    property_id TEXT PRIMARY KEY,
    enabled INTEGER DEFAULT 0,
    auto_recognition INTEGER DEFAULT 1,
    min_booking_nights INTEGER DEFAULT 1,
    max_discount_percent REAL DEFAULT 100,
    max_discount_per_booking REAL DEFAULT 0,
    min_room_price REAL DEFAULT 0,
    room_type_ids TEXT,
    channels TEXT,
    weekdays TEXT,
    offer_start TEXT,
    offer_end TEXT,
    allow_stacking INTEGER DEFAULT 0,
    allow_manual_override INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id)
);

CREATE TABLE IF NOT EXISTS loyalty_tiers (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    name TEXT NOT NULL,
    metric TEXT DEFAULT 'stays',
    min_value REAL DEFAULT 0,
    max_value REAL,
    discount_type TEXT DEFAULT 'percent',
    discount_value REAL DEFAULT 0,
    sort_order INTEGER DEFAULT 0,
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id)
);

CREATE TABLE IF NOT EXISTS loyalty_quotes (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    guest_id TEXT,
    room_type_id TEXT,
    check_in TEXT,
    check_out TEXT,
    nights INTEGER,
    rooms INTEGER,
    channel TEXT,
    breakdown TEXT,
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS loyalty_discount_audit (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    guest_id TEXT,
    booking_id TEXT,
    stay_id TEXT,
    booking_channel TEXT,
    loyalty_tier TEXT,
    completed_stays_at_quote INTEGER DEFAULT 0,
    completed_nights_at_quote INTEGER DEFAULT 0,
    lifetime_revenue_at_quote REAL DEFAULT 0,
    base_room_amount REAL DEFAULT 0,
    seasonal_adjustment REAL DEFAULT 0,
    demand_adjustment REAL DEFAULT 0,
    extra_guest_charges REAL DEFAULT 0,
    loyalty_discount REAL DEFAULT 0,
    promotion_discount REAL DEFAULT 0,
    final_room_amount REAL DEFAULT 0,
    taxable_amount REAL DEFAULT 0,
    gst_amount REAL DEFAULT 0,
    total_amount REAL DEFAULT 0,
    staff_id TEXT,
    override_reason TEXT,
    breakdown TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS guests (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    first_name TEXT NOT NULL,
    last_name TEXT,
    phone TEXT NOT NULL,
    email TEXT,
    id_type TEXT, -- 'aadhaar', 'passport', 'driving_license', 'voter_id'
    id_number TEXT,
    address TEXT,
    city TEXT,
    state TEXT,
    country TEXT DEFAULT 'India',
    company_name TEXT,
    gstin TEXT,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id)
);

-- Group Master Reservations
CREATE TABLE IF NOT EXISTS group_reservations (
    id TEXT PRIMARY KEY,
    group_booking_number TEXT NOT NULL UNIQUE,
    property_id TEXT NOT NULL,
    group_name TEXT NOT NULL,
    contact_name TEXT NOT NULL,
    contact_phone TEXT NOT NULL,
    contact_email TEXT,
    address TEXT,
    city TEXT,
    state TEXT,
    country TEXT,
    booking_source TEXT DEFAULT 'direct', -- 'direct', 'corporate', 'agent', 'event'
    planned_start_date TEXT NOT NULL,
    planned_end_date TEXT NOT NULL,
    total_rooms INTEGER DEFAULT 1,
    adult_count INTEGER DEFAULT 1,
    child_count INTEGER DEFAULT 0,
    status TEXT DEFAULT 'confirmed', -- 'confirmed', 'partially_checked_in', 'fully_checked_in', 'partially_checked_out', 'completed', 'cancelled'
    notes TEXT,
    master_folio_id TEXT,
    billing_gstin TEXT,
    billing_name TEXT,
    billing_address TEXT,
    billing_city TEXT,
    billing_state TEXT,
    billing_email TEXT,
    billing_phone TEXT,
    deposit_amount REAL DEFAULT 0,
    deposit_allocated REAL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id)
);

-- Individual Reservations
CREATE TABLE IF NOT EXISTS reservations (
    id TEXT PRIMARY KEY,
    booking_reference TEXT NOT NULL UNIQUE,
    property_id TEXT NOT NULL,
    guest_id TEXT NOT NULL,
    check_in_date TEXT NOT NULL,
    check_out_date TEXT NOT NULL,
    room_type_id TEXT NOT NULL,
    assigned_room_id TEXT,
    adult_count INTEGER DEFAULT 1,
    child_count INTEGER DEFAULT 0,
    rate_per_night REAL NOT NULL,
    deposit_required REAL DEFAULT 0,
    deposit_paid REAL DEFAULT 0,
    status TEXT DEFAULT 'confirmed', -- enquiry, tentative, awaiting_advance, confirmed, partially_paid, fully_prepaid, checked_in, checked_out, cancelled, no_show
    booking_source TEXT DEFAULT 'direct',
    special_requests TEXT,
    room_count INTEGER DEFAULT 1,
    bill_number TEXT, -- custom invoice reference printed on the booking bill
    ota_platform_name TEXT,
    ota_reference TEXT,
    ota_booking_status TEXT,
    ota_booking_date TEXT,
    ota_payment_status TEXT,
    ota_paid_amount REAL DEFAULT 0,
    ota_total_amount REAL DEFAULT 0,
    ota_additional_charges REAL DEFAULT 0,
    ota_discount REAL DEFAULT 0,
    hotel_received_amount REAL DEFAULT 0,
    ota_commission_type TEXT,
    ota_commission_rate REAL DEFAULT 0,
    ota_commission_amount REAL DEFAULT 0,
    expected_settlement REAL DEFAULT 0,
    actual_settlement REAL DEFAULT 0,
    settlement_status TEXT DEFAULT 'not_settled',
    settlement_date TEXT,
    settlement_reference TEXT,
    settlement_notes TEXT,
    ota_booking_notes TEXT,
    ota_payment_method TEXT,
    ota_payment_reference TEXT,
    ota_payment_date TEXT,
    hotel_collection_status TEXT DEFAULT 'not_received',
    internal_notes TEXT,
    ota_modified_at DATETIME,
    local_tax_estimate REAL DEFAULT 0,
    tax_snapshot TEXT,
    confirmation_required INTEGER DEFAULT 0,
    total_amount REAL DEFAULT 0,
    advance_required REAL DEFAULT 0,
    advance_due_date TEXT,
    payment_status TEXT DEFAULT 'unpaid', -- unpaid, partially_paid, fully_prepaid, refunded
    rate_plan TEXT DEFAULT 'standard',
    cancellation_reason TEXT,
    cancelled_at DATETIME,
    cancelled_by TEXT,
    refunded_amount REAL DEFAULT 0,
    confirmed_at DATETIME,
    confirmed_by TEXT,
    updated_at DATETIME,
    version INTEGER DEFAULT 1,
    bed_preference TEXT,
    ac_preference TEXT DEFAULT 'any',
    floor_preference TEXT,
    accessibility_required INTEGER DEFAULT 0,
    smoking_preference TEXT DEFAULT 'any',
    amenities_preference TEXT,
    assignment_mode TEXT DEFAULT 'manual',
    assignment_reason TEXT,
    preference_notes TEXT,
    -- Booking type: 'overnight' (default), 'hourly' or 'same_day'.
    booking_type TEXT DEFAULT 'overnight',
    check_in_at TEXT,
    check_out_at TEXT,
    hourly_hours REAL,
    hourly_rate REAL,
    same_day_rate REAL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (guest_id) REFERENCES guests(id),
    FOREIGN KEY (room_type_id) REFERENCES room_types(id),
    FOREIGN KEY (assigned_room_id) REFERENCES rooms(id)
);

-- Permanent room allocation history. Rows are never deleted or overwritten;
-- a reassignment closes the previous row and inserts a new one.
CREATE TABLE IF NOT EXISTS room_allocations (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    reservation_id TEXT,
    stay_id TEXT,
    room_id TEXT NOT NULL,
    guest_id TEXT,
    previous_room_id TEXT,
    allocation_status TEXT NOT NULL DEFAULT 'assigned', -- assigned, checked_in, released, transferred, cancelled
    assigned_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    assigned_by TEXT,
    released_at DATETIME,
    released_by TEXT,
    release_reason TEXT,
    allocation_reason TEXT,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (reservation_id) REFERENCES reservations(id),
    FOREIGN KEY (stay_id) REFERENCES stays(id),
    FOREIGN KEY (room_id) REFERENCES rooms(id)
);

-- Group Room Reservations (Sub-record for each room in a group reservation)
CREATE TABLE IF NOT EXISTS group_room_reservations (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL,
    room_type_id TEXT NOT NULL,
    assigned_room_id TEXT,
    guest_id TEXT,
    guest_name TEXT,
    planned_check_in TEXT NOT NULL,
    planned_check_out TEXT NOT NULL,
    actual_check_in DATETIME,
    actual_check_out DATETIME,
    nightly_rate REAL NOT NULL,
    ac_type TEXT DEFAULT 'ac', -- cooling type sold for this room slot
    rate_breakdown TEXT, -- JSON nightly rates captured when the slot was sold
    status TEXT DEFAULT 'reserved', -- 'reserved', 'checked_in', 'checked_out', 'cancelled', 'no_show'
    stay_id TEXT,
    notes TEXT,
    booking_type TEXT DEFAULT 'overnight',
    check_in_at TEXT,
    check_out_at TEXT,
    hourly_hours REAL,
    FOREIGN KEY (group_id) REFERENCES group_reservations(id) ON DELETE CASCADE,
    FOREIGN KEY (room_type_id) REFERENCES room_types(id),
    FOREIGN KEY (assigned_room_id) REFERENCES rooms(id),
    FOREIGN KEY (guest_id) REFERENCES guests(id)
);

-- Stays (Active / Checked-in records for both individual & group stays)
CREATE TABLE IF NOT EXISTS stays (
    id TEXT PRIMARY KEY,
    stay_number TEXT NOT NULL UNIQUE,
    property_id TEXT NOT NULL,
    reservation_id TEXT,
    group_room_reservation_id TEXT,
    room_id TEXT NOT NULL,
    primary_guest_id TEXT NOT NULL,
    check_in_time DATETIME NOT NULL,
    expected_check_out TEXT NOT NULL,
    actual_check_out_time DATETIME,
    status TEXT DEFAULT 'occupied', -- 'occupied', 'checked_out', 'extended'
    nightly_rate REAL NOT NULL,
    adults INTEGER DEFAULT 1,
    children INTEGER DEFAULT 0,
    checked_in_by TEXT,
    checked_out_by TEXT,
    booking_type TEXT DEFAULT 'overnight',
    ac_preference TEXT,
    expected_check_out_at TEXT,
    hourly_hours REAL,
    hourly_rate REAL,
    same_day_rate REAL,
    late_checkout_charge REAL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (reservation_id) REFERENCES reservations(id),
    FOREIGN KEY (group_room_reservation_id) REFERENCES group_room_reservations(id),
    FOREIGN KEY (room_id) REFERENCES rooms(id),
    FOREIGN KEY (primary_guest_id) REFERENCES guests(id)
);

-- Folios (One or more per stay, plus group master folios)
CREATE TABLE IF NOT EXISTS folios (
    id TEXT PRIMARY KEY,
    folio_number TEXT NOT NULL UNIQUE,
    property_id TEXT NOT NULL,
    stay_id TEXT,
    group_reservation_id TEXT,
    folio_type TEXT NOT NULL, -- 'room', 'group_master', 'restaurant_direct'
    status TEXT DEFAULT 'open', -- 'open', 'settled', 'closed'
    total_charges REAL DEFAULT 0,
    total_payments REAL DEFAULT 0,
    balance REAL DEFAULT 0,
    closed_at DATETIME,
    closed_by TEXT,
    invoice_id TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (stay_id) REFERENCES stays(id),
    FOREIGN KEY (group_reservation_id) REFERENCES group_reservations(id)
);

-- Folio Entries (Audit-trailed ledger charges)
CREATE TABLE IF NOT EXISTS folio_entries (
    id TEXT PRIMARY KEY,
    folio_id TEXT NOT NULL,
    date TEXT NOT NULL,
    department TEXT NOT NULL, -- 'room_rent', 'restaurant', 'room_service', 'laundry', 'extra_bed', 'tax', 'discount', 'other'
    description TEXT NOT NULL,
    quantity REAL DEFAULT 1,
    unit_price REAL NOT NULL,
    tax_rate REAL DEFAULT 0,
    tax_amount REAL DEFAULT 0,
    total_amount REAL NOT NULL,
    reference_id TEXT, -- e.g. restaurant_order_id
    reference_type TEXT,
    created_by TEXT,
    is_transferred INTEGER DEFAULT 0,
    transferred_to_folio_id TEXT,
    idempotency_key TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (folio_id) REFERENCES folios(id)
);

-- Payments
CREATE TABLE IF NOT EXISTS payments (
    id TEXT PRIMARY KEY,
    receipt_number TEXT NOT NULL UNIQUE,
    property_id TEXT NOT NULL,
    folio_id TEXT,
    reservation_id TEXT,
    group_id TEXT,
    amount REAL NOT NULL,
    payment_method TEXT NOT NULL, -- 'cash', 'card', 'upi', 'bank_transfer'
    payment_type TEXT DEFAULT 'settlement', -- 'advance_deposit', 'settlement', 'interim'
    cashier_id TEXT,
    shift_id TEXT,
    transaction_ref TEXT,
    notes TEXT,
    restaurant_order_id TEXT,
    restaurant_booking_id TEXT,
    status TEXT DEFAULT 'posted', -- 'posted', 'reversed'
    idempotency_key TEXT,
    reversed_at DATETIME,
    reversal_reason TEXT,
    device TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (folio_id) REFERENCES folios(id),
    FOREIGN KEY (cashier_id) REFERENCES users(id)
);

-- Invoices (GST Compliant Invoices)
CREATE TABLE IF NOT EXISTS invoices (
    id TEXT PRIMARY KEY,
    invoice_number TEXT NOT NULL UNIQUE,
    property_id TEXT NOT NULL,
    folio_id TEXT,
    guest_id TEXT,
    invoice_date TEXT NOT NULL,
    subtotal REAL NOT NULL,
    cgst_amount REAL DEFAULT 0,
    sgst_amount REAL DEFAULT 0,
    igst_amount REAL DEFAULT 0,
    total_tax REAL DEFAULT 0,
    grand_total REAL NOT NULL,
    paid_amount REAL DEFAULT 0,
    balance_due REAL DEFAULT 0,
    invoice_type TEXT DEFAULT 'tax_invoice', -- 'tax_invoice', 'proforma', 'advance_receipt', 'restaurant_bill'
    status TEXT DEFAULT 'issued', -- 'issued', 'cancelled', 'paid'
    document_type TEXT DEFAULT 'tax_invoice',
    place_of_supply TEXT,
    customer_name TEXT,
    customer_company TEXT,
    customer_gstin TEXT,
    billing_address TEXT,
    billing_city TEXT,
    billing_state TEXT,
    billing_email TEXT,
    billing_phone TEXT,
    tax_breakdown TEXT,
    billing_mode TEXT DEFAULT 'with_gst',
    snapshot_id TEXT,
    confirmed_by TEXT,
    confirmed_at DATETIME,
    is_locked INTEGER DEFAULT 0,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (folio_id) REFERENCES folios(id),
    FOREIGN KEY (guest_id) REFERENCES guests(id)
);

-- Optional GSTIN / billing change history and invoice amendment references
CREATE TABLE IF NOT EXISTS gstin_audit_log (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    reservation_id TEXT,
    folio_id TEXT,
    invoice_id TEXT,
    group_id TEXT,
    group_room_reservation_id TEXT,
    guest_id TEXT,
    previous_gstin TEXT,
    new_gstin TEXT,
    previous_billing_json TEXT,
    new_billing_json TEXT,
    changed_by TEXT,
    reason TEXT,
    amendment_ref TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id)
);
CREATE TABLE IF NOT EXISTS invoice_amendments (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    invoice_id TEXT NOT NULL,
    amendment_number TEXT NOT NULL UNIQUE,
    previous_gstin TEXT,
    new_gstin TEXT,
    previous_billing_json TEXT,
    new_billing_json TEXT,
    reason TEXT,
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (invoice_id) REFERENCES invoices(id)
);

-- Group folio balance transfers (receivable reallocation, never a new sale or payment)
CREATE TABLE IF NOT EXISTS folio_transfers (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    source_folio_id TEXT NOT NULL,
    destination_folio_id TEXT NOT NULL,
    amount REAL NOT NULL,
    transfer_reference TEXT NOT NULL UNIQUE,
    reason TEXT,
    status TEXT DEFAULT 'posted', -- posted, reversed
    idempotency_key TEXT,
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    reversed_by TEXT,
    reversed_at DATETIME,
    reversal_reason TEXT,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (group_id) REFERENCES group_reservations(id),
    FOREIGN KEY (source_folio_id) REFERENCES folios(id),
    FOREIGN KEY (destination_folio_id) REFERENCES folios(id)
);
CREATE INDEX IF NOT EXISTS idx_folio_transfers_group ON folio_transfers(property_id, group_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_folio_transfers_idempotency ON folio_transfers(property_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- Group advance allocation history. Each row is an auditable allocation event.
CREATE TABLE IF NOT EXISTS group_advance_allocations (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    room_slot_id TEXT,
    folio_id TEXT,
    allocation_amount REAL NOT NULL,
    allocation_type TEXT NOT NULL, -- initial, manual, redistribution, checkin, removal_reversal
    reference_id TEXT,
    notes TEXT,
    status TEXT DEFAULT 'active', -- active, reversed
    applied_at DATETIME,
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    reversed_by TEXT,
    reversed_at DATETIME,
    reversal_reason TEXT,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (group_id) REFERENCES group_reservations(id),
    FOREIGN KEY (room_slot_id) REFERENCES group_room_reservations(id),
    FOREIGN KEY (folio_id) REFERENCES folios(id)
);
CREATE INDEX IF NOT EXISTS idx_group_advance_alloc_group ON group_advance_allocations(property_id, group_id, created_at);
CREATE INDEX IF NOT EXISTS idx_group_advance_alloc_room ON group_advance_allocations(group_id, room_slot_id, status);

-- Immutable group checkout settlement statement snapshots
CREATE TABLE IF NOT EXISTS group_settlement_snapshots (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    document_id TEXT,
    document_number TEXT,
    total_charges REAL DEFAULT 0,
    total_payments REAL DEFAULT 0,
    total_advance REAL DEFAULT 0,
    transferred_balance REAL DEFAULT 0,
    outstanding REAL DEFAULT 0,
    snapshot_data TEXT,
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (group_id) REFERENCES group_reservations(id)
);
CREATE INDEX IF NOT EXISTS idx_group_settlement_group ON group_settlement_snapshots(group_id, created_at);

-- Restaurant Tables
CREATE TABLE IF NOT EXISTS restaurant_tables (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    table_number TEXT NOT NULL,
    capacity INTEGER DEFAULT 4,
    section TEXT DEFAULT 'Main Dining',
    status TEXT DEFAULT 'available', -- 'available', 'occupied', 'reserved', 'billed', 'cleaning'
    current_order_id TEXT,
    is_active INTEGER DEFAULT 1,
    UNIQUE(property_id, table_number),
    FOREIGN KEY (property_id) REFERENCES properties(id)
);

-- Restaurant Menu Categories
CREATE TABLE IF NOT EXISTS menu_categories (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    name TEXT NOT NULL,
    display_order INTEGER DEFAULT 0,
    is_active INTEGER DEFAULT 1,
    FOREIGN KEY (property_id) REFERENCES properties(id)
);

-- Restaurant Menu Items
CREATE TABLE IF NOT EXISTS menu_items (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    category_id TEXT NOT NULL,
    name TEXT NOT NULL,
    code TEXT NOT NULL,
    description TEXT,
    price REAL NOT NULL,
    unit TEXT DEFAULT 'portion',
    station TEXT DEFAULT 'kitchen', -- 'kitchen', 'bar', 'bakery'
    tax_rate REAL DEFAULT 5.0,      -- GST rate % (Restaurant standard: 5%)
    hsn_sac TEXT DEFAULT '996331',
    is_available INTEGER DEFAULT 1,
    is_veg INTEGER DEFAULT 1,
    -- Optional stock link: the dish takes stock_per_unit of this stock item
    -- off the store each time it is served.
    inventory_item_id TEXT,
    stock_per_unit REAL DEFAULT 0,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (category_id) REFERENCES menu_categories(id)
);

-- Menu Item Variants
CREATE TABLE IF NOT EXISTS menu_variants (
    id TEXT PRIMARY KEY,
    menu_item_id TEXT NOT NULL,
    variant_name TEXT NOT NULL, -- 'Half', 'Full', 'Small', 'Large'
    price REAL NOT NULL,
    FOREIGN KEY (menu_item_id) REFERENCES menu_items(id) ON DELETE CASCADE
);

-- Restaurant Orders
CREATE TABLE IF NOT EXISTS restaurant_orders (
    id TEXT PRIMARY KEY,
    order_number TEXT NOT NULL UNIQUE,
    property_id TEXT NOT NULL,
    table_id TEXT,
    order_type TEXT DEFAULT 'dine_in', -- 'dine_in', 'takeaway', 'room_service'
    stay_id TEXT,                      -- Linked when room service or posted to room
    room_id TEXT,
    status TEXT DEFAULT 'active',      -- 'draft', 'active', 'billed', 'settled', 'posted_to_room', 'cancelled'
    subtotal REAL DEFAULT 0,
    tax_amount REAL DEFAULT 0,
    total_amount REAL DEFAULT 0,
    settlement_method TEXT,            -- 'cash', 'card', 'upi', 'room_folio'
    settled_at DATETIME,
    waiter_name TEXT,
    outlet_id TEXT,
    bill_number TEXT,
    payment_status TEXT DEFAULT 'unpaid', -- unpaid, paid, posted_to_room, refunded
    posted_folio_id TEXT,
    idempotency_key TEXT,
    guest_name TEXT,
    guest_instructions TEXT,
    discount_amount REAL DEFAULT 0,
    updated_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (table_id) REFERENCES restaurant_tables(id),
    FOREIGN KEY (stay_id) REFERENCES stays(id),
    FOREIGN KEY (room_id) REFERENCES rooms(id)
);

-- Restaurant Order Items
CREATE TABLE IF NOT EXISTS order_items (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL,
    menu_item_id TEXT NOT NULL,
    item_name TEXT NOT NULL,
    variant_name TEXT,
    quantity INTEGER NOT NULL DEFAULT 1,
    unit_price REAL NOT NULL,
    tax_rate REAL DEFAULT 5.0,
    tax_amount REAL DEFAULT 0,
    total_amount REAL NOT NULL,
    status TEXT DEFAULT 'new', -- 'new', 'preparing', 'ready', 'served', 'cancelled'
    kot_id TEXT,
    notes TEXT,
    addons_json TEXT,
    kot_round INTEGER DEFAULT 0,
    stock_deducted INTEGER DEFAULT 0, -- 1 once the linked store stock is cut
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (order_id) REFERENCES restaurant_orders(id) ON DELETE CASCADE,
    FOREIGN KEY (menu_item_id) REFERENCES menu_items(id)
);

-- Kitchen Order Tickets (KOT)
CREATE TABLE IF NOT EXISTS kitchen_tickets (
    id TEXT PRIMARY KEY,
    kot_number TEXT NOT NULL UNIQUE,
    order_id TEXT NOT NULL,
    table_id TEXT,
    room_id TEXT,
    station TEXT DEFAULT 'kitchen',
    status TEXT DEFAULT 'new', -- 'new', 'preparing', 'ready', 'served', 'cancelled'
    round_number INTEGER DEFAULT 1,
    notes TEXT,
    guest_instructions TEXT,
    print_count INTEGER DEFAULT 0,
    printed_at DATETIME,
    cancel_reason TEXT,
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (order_id) REFERENCES restaurant_orders(id) ON DELETE CASCADE
);

-- Housekeeping Tasks
CREATE TABLE IF NOT EXISTS housekeeping_tasks (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    room_id TEXT NOT NULL,
    task_type TEXT DEFAULT 'checkout_cleaning', -- 'daily_cleaning', 'checkout_cleaning', 'deep_clean', 'inspection'
    status TEXT DEFAULT 'dirty',                 -- 'dirty', 'cleaning', 'cleaned', 'inspected', 'ready'
    priority TEXT DEFAULT 'normal',              -- 'low', 'normal', 'high', 'urgent'
    assigned_to TEXT,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    completed_at DATETIME,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (room_id) REFERENCES rooms(id)
);

-- Maintenance Tickets
CREATE TABLE IF NOT EXISTS maintenance_tickets (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    room_id TEXT,
    title TEXT NOT NULL,
    description TEXT,
    category TEXT DEFAULT 'general', -- 'electrical', 'plumbing', 'hvac', 'furniture', 'appliance', 'general'
    priority TEXT DEFAULT 'medium',   -- 'low', 'medium', 'high', 'urgent'
    status TEXT DEFAULT 'open',       -- 'open', 'in_progress', 'completed', 'waiting_parts'
    blocks_room INTEGER DEFAULT 0,    -- 1 if room should be marked out_of_order
    reported_by TEXT,
    assigned_to TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    resolved_at DATETIME,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (room_id) REFERENCES rooms(id)
);

-- Cashier Shifts
CREATE TABLE IF NOT EXISTS cashier_shifts (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    opening_time DATETIME NOT NULL,
    closing_time DATETIME,
    opening_float REAL DEFAULT 0,
    total_cash REAL DEFAULT 0,
    total_card REAL DEFAULT 0,
    total_upi REAL DEFAULT 0,
    total_room_postings REAL DEFAULT 0,
    closing_cash REAL,
    variance REAL DEFAULT 0,
    status TEXT DEFAULT 'open', -- 'open', 'closed'
    notes TEXT,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (user_id) REFERENCES users(id)
);

-- Inventory Stock Items
CREATE TABLE IF NOT EXISTS stock_items (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    name TEXT NOT NULL,
    category TEXT NOT NULL, -- 'kitchen_ingredients', 'beverages', 'housekeeping_supplies', 'amenities'
    unit TEXT NOT NULL,     -- 'kg', 'ltr', 'pcs', 'bottle', 'box'
    code TEXT,              -- short store code, e.g. STK-0007 (unique per property)
    current_stock REAL DEFAULT 0,
    min_stock REAL DEFAULT 10,
    cost_price REAL DEFAULT 0,
    reorder_level REAL DEFAULT 15,
    FOREIGN KEY (property_id) REFERENCES properties(id)
);

-- Inventory Stock Movements (permanent ledger; rows are never edited)
CREATE TABLE IF NOT EXISTS stock_movements (
    id TEXT PRIMARY KEY,
    property_id TEXT,
    stock_item_id TEXT NOT NULL,
    movement_type TEXT NOT NULL, -- 'purchase','issue','wastage','return','adjustment','transfer_in','transfer_out'
    quantity REAL NOT NULL,
    unit_cost REAL,
    previous_stock REAL,
    new_stock REAL,
    reference TEXT,
    reason TEXT,
    movement_group TEXT,
    approved_by TEXT,
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (stock_item_id) REFERENCES stock_items(id),
    FOREIGN KEY (property_id) REFERENCES properties(id)
);

-- Suppliers
CREATE TABLE IF NOT EXISTS suppliers (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    name TEXT NOT NULL,
    company TEXT,
    contact_person TEXT,
    phone TEXT,
    email TEXT,
    address TEXT,
    gstin TEXT,
    payment_terms TEXT,
    outstanding_balance REAL DEFAULT 0,
    status TEXT DEFAULT 'active', -- 'active', 'archived'
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(property_id, name),
    FOREIGN KEY (property_id) REFERENCES properties(id)
);

-- Purchase Orders
CREATE TABLE IF NOT EXISTS purchase_orders (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    po_number TEXT NOT NULL UNIQUE,
    supplier_id TEXT NOT NULL,
    order_date TEXT NOT NULL,
    expected_date TEXT,
    status TEXT DEFAULT 'draft', -- draft, pending_approval, approved, partially_received, received, cancelled
    subtotal REAL DEFAULT 0,
    tax_amount REAL DEFAULT 0,
    total_amount REAL DEFAULT 0,
    notes TEXT,
    approved_by TEXT,
    approved_at DATETIME,
    received_at DATETIME,
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (supplier_id) REFERENCES suppliers(id)
);

CREATE TABLE IF NOT EXISTS supplier_payments (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    supplier_id TEXT NOT NULL,
    purchase_order_id TEXT,
    amount REAL NOT NULL,
    payment_method TEXT DEFAULT 'cash',
    reference TEXT,
    notes TEXT,
    paid_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (supplier_id) REFERENCES suppliers(id)
);

CREATE TABLE IF NOT EXISTS purchase_order_items (
    id TEXT PRIMARY KEY,
    purchase_order_id TEXT NOT NULL,
    stock_item_id TEXT NOT NULL,
    description TEXT,
    quantity REAL NOT NULL,
    received_quantity REAL DEFAULT 0,
    unit_cost REAL NOT NULL,
    tax_rate REAL DEFAULT 0,
    line_total REAL NOT NULL,
    FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE CASCADE,
    FOREIGN KEY (stock_item_id) REFERENCES stock_items(id)
);

-- Permanent room-wise QR identities. One row per room, survives checkouts;
-- rotating the QR replaces the token and revokes older printed posters.
CREATE TABLE IF NOT EXISTS room_qr_codes (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    room_id TEXT NOT NULL UNIQUE,
    qr_token TEXT NOT NULL UNIQUE,
    is_active INTEGER DEFAULT 1,
    generated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    rotated_at DATETIME,
    created_by TEXT,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
);

-- Temporary, stay-bound guest sessions. Only the SHA-256 hash is stored.
CREATE TABLE IF NOT EXISTS guest_sessions (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    room_id TEXT NOT NULL,
    stay_id TEXT NOT NULL,
    guest_id TEXT,
    token_hash TEXT NOT NULL UNIQUE,
    token_prefix TEXT,
    status TEXT DEFAULT 'active', -- active, revoked, expired
    expires_at DATETIME NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    last_seen_at DATETIME,
    revoked_at DATETIME,
    revoked_by TEXT,
    created_ip TEXT,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (room_id) REFERENCES rooms(id),
    FOREIGN KEY (stay_id) REFERENCES stays(id)
);

-- Guest service requests (reception, housekeeping, maintenance, room service)
CREATE TABLE IF NOT EXISTS guest_requests (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    room_id TEXT NOT NULL,
    stay_id TEXT NOT NULL,
    guest_session_id TEXT,
    category TEXT NOT NULL, -- reception, housekeeping, towels, cleaning, maintenance, room_service, general, problem
    description TEXT,
    priority TEXT DEFAULT 'normal', -- low, normal, high, urgent
    status TEXT DEFAULT 'pending', -- pending, accepted, in_progress, completed, rejected
    assigned_to TEXT,
    resolution_notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME,
    completed_at DATETIME,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (room_id) REFERENCES rooms(id),
    FOREIGN KEY (stay_id) REFERENCES stays(id),
    FOREIGN KEY (assigned_to) REFERENCES users(id)
);

-- Add-on prices are authoritative in the database; the browser may only send
-- an add-on id, never a price.
CREATE TABLE IF NOT EXISTS menu_addons (
    id TEXT PRIMARY KEY,
    menu_item_id TEXT NOT NULL,
    name TEXT NOT NULL,
    price REAL NOT NULL DEFAULT 0,
    is_active INTEGER DEFAULT 1,
    FOREIGN KEY (menu_item_id) REFERENCES menu_items(id) ON DELETE CASCADE
);

-- Idempotency ledger for non-financial duplicate protection (guest orders, KOTs)
CREATE TABLE IF NOT EXISTS idempotency_records (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    scope TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    reference_id TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(property_id, scope, idempotency_key)
);

-- Night Audit Logs
CREATE TABLE IF NOT EXISTS night_audit_logs (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    business_date TEXT NOT NULL,
    new_business_date TEXT NOT NULL,
    rooms_charged INTEGER DEFAULT 0,
    total_room_revenue REAL DEFAULT 0,
    total_tax REAL DEFAULT 0,
    run_by TEXT,
    status TEXT DEFAULT 'success',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id)
);

-- Audit Logs
CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    property_id TEXT,
    user_id TEXT,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT,
    details TEXT,
    before_value TEXT,
    after_value TEXT,
    device TEXT,
    ip_address TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Document number series (quotation, confirmation, receipts, invoices, credit notes)
CREATE TABLE IF NOT EXISTS document_sequences (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    document_type TEXT NOT NULL,
    prefix TEXT NOT NULL,
    next_number INTEGER DEFAULT 1,
    padding INTEGER DEFAULT 5,
    -- The period the counter belongs to (day, month or year), so a daily series
    -- restarts at the configured start number instead of running for ever.
    period_key TEXT,
    UNIQUE(property_id, document_type),
    FOREIGN KEY (property_id) REFERENCES properties(id)
);

-- Issued booking documents (quotation / confirmation / receipts / credit notes)
CREATE TABLE IF NOT EXISTS booking_documents (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    reservation_id TEXT,
    group_id TEXT,
    folio_id TEXT,
    document_type TEXT NOT NULL,
    document_number TEXT NOT NULL UNIQUE,
    version INTEGER DEFAULT 1,
    status TEXT DEFAULT 'issued', -- issued, superseded, sent, cancelled
    delivery_status TEXT DEFAULT 'not_sent',
    delivery_note TEXT,
    payload TEXT,
    total_amount REAL DEFAULT 0,
    balance_amount REAL DEFAULT 0,
    issued_by TEXT,
    sent_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (reservation_id) REFERENCES reservations(id),
    FOREIGN KEY (folio_id) REFERENCES folios(id)
);

-- Pre-checkout guest bills. Immutable snapshots that do not change stay or room state.
CREATE TABLE IF NOT EXISTS generated_bills (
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
);

CREATE TABLE IF NOT EXISTS generated_bill_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bill_id TEXT NOT NULL,
    property_id TEXT NOT NULL,
    folio_id TEXT,
    stay_id TEXT,
    state_json TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (bill_id) REFERENCES generated_bills(id) ON DELETE CASCADE,
    FOREIGN KEY (property_id) REFERENCES properties(id)
);

-- Immutable checkout bill preview snapshots
CREATE TABLE IF NOT EXISTS checkout_snapshots (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    stay_id TEXT NOT NULL,
    folio_id TEXT NOT NULL,
    snapshot_json TEXT NOT NULL,
    total_charges REAL DEFAULT 0,
    total_tax REAL DEFAULT 0,
    total_payments REAL DEFAULT 0,
    balance REAL DEFAULT 0,
    refund_due REAL DEFAULT 0,
    status TEXT DEFAULT 'preview', -- preview, confirmed, invoice_issued, cancelled
    confirmed_by TEXT,
    confirmed_at DATETIME,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (stay_id) REFERENCES stays(id),
    FOREIGN KEY (folio_id) REFERENCES folios(id)
);

-- Refund ledger. Original payment rows are never edited.
CREATE TABLE IF NOT EXISTS payment_refunds (
    id TEXT PRIMARY KEY,
    receipt_number TEXT NOT NULL UNIQUE,
    property_id TEXT NOT NULL,
    payment_id TEXT,
    reservation_id TEXT,
    folio_id TEXT,
    group_id TEXT,
    amount REAL NOT NULL,
    restaurant_booking_id TEXT,
    refund_method TEXT NOT NULL DEFAULT 'cash',
    reason TEXT NOT NULL,
    transaction_ref TEXT,
    approved_by TEXT,
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (payment_id) REFERENCES payments(id)
);

-- Device sessions for LAN / multi-device sign-in and revocation
CREATE TABLE IF NOT EXISTS lan_sessions (
    id TEXT PRIMARY KEY,
    property_id TEXT,
    user_id TEXT,
    username TEXT,
    device_label TEXT,
    ip_address TEXT,
    user_agent TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    last_seen_at DATETIME,
    revoked_at DATETIME,
    revoked_by TEXT,
    is_active INTEGER DEFAULT 1,
    FOREIGN KEY (user_id) REFERENCES users(id)
);

-- Known LAN devices for the Nexuzy LAN Manager.
-- Registration is administrative metadata; MAC addresses are advisory only and
-- never used as an authentication factor.
CREATE TABLE IF NOT EXISTS lan_devices (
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
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id)
);

-- Built-in DNS server: authoritative zones, records, filtering and query log.
CREATE TABLE IF NOT EXISTS dns_zones (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    ttl INTEGER DEFAULT 300,
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS dns_records (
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
);

CREATE TABLE IF NOT EXISTS dns_filters (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL DEFAULT 'block',
    pattern TEXT NOT NULL,
    source TEXT DEFAULT 'manual',
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS dns_blocklist_sources (
    id TEXT PRIMARY KEY,
    name TEXT,
    url TEXT NOT NULL,
    is_active INTEGER DEFAULT 1,
    entry_count INTEGER DEFAULT 0,
    last_updated DATETIME,
    last_error TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS dns_query_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_ip TEXT,
    domain TEXT NOT NULL,
    qtype TEXT,
    action TEXT NOT NULL,
    rcode INTEGER DEFAULT 0,
    latency_ms INTEGER,
    upstream TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Hotel Operating Expenses (cash-out ledger, separate from guest folios)
CREATE TABLE IF NOT EXISTS hotel_expenses (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    expense_date TEXT NOT NULL,
    category TEXT NOT NULL,
    vendor TEXT,
    description TEXT NOT NULL,
    amount REAL NOT NULL,
    tax_amount REAL DEFAULT 0,
    payment_mode TEXT DEFAULT 'cash', -- 'cash', 'upi', 'card', 'bank_transfer', 'netbanking', 'credit'
    reference TEXT,
    paid_by TEXT,
    notes TEXT,
    status TEXT DEFAULT 'posted', -- 'posted', 'void'
    void_reason TEXT,
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id)
);

-- Restaurant Table Advance Bookings
CREATE TABLE IF NOT EXISTS restaurant_bookings (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    booking_number TEXT NOT NULL UNIQUE,
    guest_name TEXT NOT NULL,
    guest_phone TEXT NOT NULL,
    guest_email TEXT,
    booking_date TEXT NOT NULL,
    booking_time TEXT NOT NULL,
    guest_count INTEGER DEFAULT 2,
    table_id TEXT,
    advance_amount REAL DEFAULT 0,
    payment_mode TEXT,
    transaction_ref TEXT,
    idempotency_key TEXT,
    status TEXT DEFAULT 'pending', -- 'pending', 'confirmed', 'seated', 'completed', 'cancelled', 'no_show'
    notes TEXT,
    order_id TEXT,
    payment_id TEXT,
    confirmed_at DATETIME,
    cancelled_at DATETIME,
    cancel_reason TEXT,
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (table_id) REFERENCES restaurant_tables(id)
);

-- OTA settlement ledger. Kept separate from guest payments so an OTA
-- remittance is never recorded as cash received at reception.
CREATE TABLE IF NOT EXISTS ota_settlements (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    reservation_id TEXT NOT NULL,
    amount REAL NOT NULL,
    settlement_date TEXT,
    reference TEXT,
    notes TEXT,
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id),
    FOREIGN KEY (reservation_id) REFERENCES reservations(id)
);

-- Seasonal, weekend and custom room rate rules. Additive: a hotel that never
-- creates a rule is priced exactly from its category rate.
CREATE TABLE IF NOT EXISTS rate_rules (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    room_type_id TEXT,
    name TEXT,
    rule_type TEXT DEFAULT 'seasonal',           -- 'seasonal', 'weekend', 'custom'
    start_date TEXT,
    end_date TEXT,
    days_of_week TEXT,                           -- comma list, 0 = Sunday
    adjustment_type TEXT DEFAULT 'percent',      -- 'percent', 'fixed', 'price'
    adjustment_value REAL DEFAULT 0,
    price REAL,
    priority INTEGER DEFAULT 0,
    min_nights INTEGER DEFAULT 0,
    stop_sell INTEGER DEFAULT 0,
    ac_type TEXT DEFAULT 'any',                  -- 'any', 'ac', 'non_ac'
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id)
);

-- Demand-based dynamic room pricing (new in 1.3.4). One settings row per
-- property; dynamic pricing stays off until the hotel turns it on.
CREATE TABLE IF NOT EXISTS demand_pricing_settings (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL UNIQUE,
    is_enabled INTEGER DEFAULT 0,
    high_demand_enabled INTEGER DEFAULT 1,
    high_demand_threshold REAL DEFAULT 80,
    high_adjustment_type TEXT DEFAULT 'percent',   -- 'percent', 'fixed'
    high_adjustment_value REAL DEFAULT 15,
    max_increase_percent REAL DEFAULT 30,
    normal_demand_threshold REAL DEFAULT 70,       -- recovery threshold (hysteresis)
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
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id)
);

CREATE TABLE IF NOT EXISTS demand_pricing_snapshots (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    room_type_id TEXT NOT NULL,
    ac_type TEXT NOT NULL,                        -- 'ac', 'non_ac'
    stay_date TEXT NOT NULL,
    total_sellable_rooms INTEGER DEFAULT 0,
    booked_rooms INTEGER DEFAULT 0,
    occupancy_percent REAL DEFAULT 0,
    demand_level TEXT DEFAULT 'normal',            -- 'normal', 'high', 'low'
    base_rate REAL DEFAULT 0,
    selling_rate REAL DEFAULT 0,
    calculated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id)
);

CREATE TABLE IF NOT EXISTS demand_pricing_recommendations (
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
    status TEXT DEFAULT 'pending',                 -- 'pending', 'approved', 'rejected', 'expired'
    created_by TEXT,
    approved_by TEXT,
    approved_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id)
);

-- Indexes that depend on columns added by migrations are created by
-- server/config/migrations.js after the columns exist.

-- Staff notification inbox (new bookings, including unpaid website requests).
CREATE TABLE IF NOT EXISTS notifications (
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
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id)
);


-- Background jobs: work that must survive a restart and be retried instead of
-- logged and forgotten (external pushes, mail, scheduled housekeeping).
CREATE TABLE IF NOT EXISTS job_queue (
    id TEXT PRIMARY KEY,
    property_id TEXT,
    type TEXT NOT NULL,
    payload TEXT,
    status TEXT DEFAULT 'pending',
    attempts INTEGER DEFAULT 0,
    max_attempts INTEGER DEFAULT 5,
    run_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    last_error TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    completed_at DATETIME
);

CREATE INDEX IF NOT EXISTS idx_job_queue_due ON job_queue (status, run_at);
