const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const {
  normalizeSmtpConfig,
  serializeSmtpConfig,
  describeSmtpError,
  verifySmtp,
  sendMail
} = require('../../services/mailer');
const secretBox = require('../../services/secret-box');
const db = require('../../config/database');
const { authenticateToken, requireRoles } = require('../../middleware/auth');
const { logAudit } = require('../../middleware/audit');
const { LOCAL_TAX_TYPES, ROUNDING_MODES } = require('../../services/tax');
const gdrive = require('../../services/gdrive');
const loyalty = require('../../services/loyalty');
const bookingTypes = require('../../services/booking-types');

const INVOICE_DATE_FORMATS = ['DDMMYYYY', 'YYYYMMDD', 'DD-MM-YYYY', 'YYYY-MM-DD'];
const INVOICE_RESET_MODES = ['daily', 'monthly', 'yearly', 'never'];

// GET /api/v1/settings
// Returns all operational and integration settings
router.get('/', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  try {
    let property = await db.get('SELECT * FROM properties WHERE id = ?', [req.user.property_id]);
    if (!property) return res.status(404).json({ success: false, error: 'Property not found' });

    // An address saved by an older release can point at the staff port or at a
    // previous router. Repair it before the form shows the value, so the
    // administrator never copies a dead URL into a printed QR poster.
    try {
      await require('../../services/roomqr').autoConfigureGuestUrl();
      property = await db.get('SELECT * FROM properties WHERE id = ?', [req.user.property_id]);
    } catch (err) { /* settings must still load without the network */ }
    try {
      const wi = await require('../../services/website-sync').getConfig(req.user.property_id);
      property.review_qr_enabled = !(wi && wi.review_qr_enabled !== undefined && wi.review_qr_enabled !== null && Number(wi.review_qr_enabled) === 0);
    } catch (err) { property.review_qr_enabled = true; }

    const smtpRow = await db.get("SELECT setting_value FROM system_settings WHERE setting_key = 'smtp_config'");
    let smtp = smtpRow ? JSON.parse(smtpRow.setting_value) : { host: '', port: 587, secure: false, user: '', pass: '', from_email: '' };
    // Mask password in response
    if (smtp.pass) smtp.pass = '••••••••';

    const driveConfig = await gdrive.getConfig();
    const drive = { ...driveConfig };
    // The private key is a secret: report only whether one is saved.
    drive.has_key = Boolean(drive.private_key);
    delete drive.private_key;

    res.json({
      success: true,
      property,
      smtp,
      gdrive: drive
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /api/v1/settings/property
// Update Hotel Profile, Bank, UPI, and Tax configuration
router.patch('/property', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const {
      name, gstin, address, city, state, country, phone, email,
      website_name, website_url,
      currency, currency_symbol, checkin_time, checkout_time,
      bank_name, bank_account_number, bank_ifsc, bank_branch,
      upi_id, upi_name, default_room_tax_rate, default_restaurant_tax_rate,
      require_advance_for_confirmation, advance_percentage, advance_due_days, invoice_prefix,
      bill_note, invoice_terms, invoice_date_format, invoice_sequence_padding,
      invoice_start_number, invoice_reset,
      phone_country_code,
      restaurant_tax_enabled, local_tax_enabled, local_tax_name, local_tax_amount,
      local_tax_max_guests, local_tax_calculation_type, local_tax_rounding_mode, rounding_enabled,
      room_qr_enabled, guest_portal_enabled, guest_order_enabled, guest_bill_enabled,
      guest_service_enabled, guest_help_enabled, review_qr_enabled, lan_guest_url, wifi_instructions,
      wifi_name, wifi_password,
      guest_brand_tagline, guest_brand_primary_color, guest_brand_accent_color, guest_brand_banner_url,
      reception_contact, emergency_contact,
      room_assignment_mode, booking_edit_enabled, generate_bill_enabled, without_gst_billing_enabled,
      without_gst_auto_delete_enabled,
      auto_assign_on_booking, auto_assign_on_checkin,
      require_inspected_for_checkin,
      advance_bill_show_room, group_advance_bill_show_room, default_ac_preference,
      hourly_stay_enabled, hourly_base_price, hourly_min_hours, hourly_max_hours,
      hourly_extra_hour_price, hourly_grace_minutes, hourly_late_checkout_charge,
      hourly_custom_duration_enabled,
      same_day_enabled, same_day_rate, same_day_checkin_time, same_day_checkout_time,
      same_day_late_checkout_charge, same_day_grace_minutes
    } = req.body;

    const prop = await db.get('SELECT * FROM properties WHERE id = ?', [req.user.property_id]);
    if (!prop) return res.status(404).json({ success: false, error: 'Property not found for this property' });

    // Strict validation of tax and guest configuration.
    for (const [label, value] of [['Room GST', default_room_tax_rate], ['Restaurant GST', default_restaurant_tax_rate]]) {
      if (value !== undefined && (!Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 28)) {
        return res.status(400).json({ success: false, error: `${label} must be between 0 and 28 percent` });
      }
    }
    if (local_tax_amount !== undefined && (!Number.isFinite(Number(local_tax_amount)) || Number(local_tax_amount) < 0)) {
      return res.status(400).json({ success: false, error: 'Local tax amount must be zero or greater' });
    }
    if (local_tax_max_guests !== undefined && (!Number.isInteger(Number(local_tax_max_guests)) || Number(local_tax_max_guests) < 0)) {
      return res.status(400).json({ success: false, error: 'Eligible guest count must be a whole number of zero or more' });
    }
    if (local_tax_calculation_type !== undefined && !LOCAL_TAX_TYPES.includes(String(local_tax_calculation_type))) {
      return res.status(400).json({ success: false, error: 'Local tax calculation type is not recognised' });
    }
    if (local_tax_rounding_mode !== undefined && !ROUNDING_MODES.includes(String(local_tax_rounding_mode))) {
      return res.status(400).json({ success: false, error: 'Local tax rounding method is not recognised' });
    }
    // Older clients and scripts still send the boolean rounding flag; honour it
    // by translating it to the equivalent rounding mode.
    const effectiveRoundingMode = local_tax_rounding_mode !== undefined
      ? String(local_tax_rounding_mode)
      : (rounding_enabled !== undefined ? (rounding_enabled ? 'round_final' : 'none') : null);
    const effectiveRoundingFlag = rounding_enabled !== undefined
      ? (rounding_enabled ? 1 : 0)
      : (local_tax_rounding_mode !== undefined ? (String(local_tax_rounding_mode) === 'round_final' ? 1 : 0) : null);
    const effectiveType = local_tax_calculation_type !== undefined
      ? String(local_tax_calculation_type)
      : String(prop.local_tax_calculation_type || 'per_person_per_night');
    const effectiveAmount = local_tax_amount !== undefined
      ? Number(local_tax_amount)
      : Number(prop.local_tax_amount || 0);
    if (effectiveType === 'percent_of_room_tariff' && effectiveAmount > 100) {
      return res.status(400).json({ success: false, error: 'Local tax percentage cannot exceed 100%' });
    }
    if (effectiveType !== 'percent_of_room_tariff' && effectiveAmount > 100000) {
      return res.status(400).json({ success: false, error: 'Local tax amount is too large' });
    }
    if (local_tax_max_guests !== undefined && Number(local_tax_max_guests) > 50) {
      return res.status(400).json({ success: false, error: 'Eligible guest count cannot exceed 50' });
    }
    if (room_assignment_mode !== undefined && !['auto', 'manual'].includes(String(room_assignment_mode))) {
      return res.status(400).json({ success: false, error: 'Room assignment mode must be auto or manual' });
    }
    if (default_ac_preference !== undefined && !['ac', 'non_ac'].includes(String(default_ac_preference))) {
      return res.status(400).json({ success: false, error: 'Default cooling policy must be AC or Non-AC' });
    }
    // Hourly Stay and Same-Day pricing validation. Bad numbers are rejected
    // instead of being saved as zero or negative tariffs.
    const moneyFields = [
      ['hourly_base_price', 'Hourly base price'],
      ['hourly_extra_hour_price', 'Additional-hour price'],
      ['hourly_late_checkout_charge', 'Hourly late checkout charge'],
      ['same_day_rate', 'Same-day rate'],
      ['same_day_late_checkout_charge', 'Same-day late checkout charge']
    ];
    for (const [field, label] of moneyFields) {
      const value = req.body[field];
      if (value !== undefined && (!Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 1000000)) {
        return res.status(400).json({ success: false, error: `${label} must be between 0 and 10,00,000` });
      }
    }
    const minHours = hourly_min_hours === undefined ? undefined : Number(hourly_min_hours);
    const maxHours = hourly_max_hours === undefined ? undefined : Number(hourly_max_hours);
    if (minHours !== undefined && (!Number.isFinite(minHours) || minHours <= 0 || minHours > 24)) {
      return res.status(400).json({ success: false, error: 'Minimum hourly duration must be between 0.5 and 24 hours' });
    }
    if (maxHours !== undefined && (!Number.isFinite(maxHours) || maxHours <= 0 || maxHours > 24)) {
      return res.status(400).json({ success: false, error: 'Maximum hourly duration must be between 0.5 and 24 hours' });
    }
    const effectiveMinHours = minHours === undefined ? Number(prop.hourly_min_hours || 1) : minHours;
    const effectiveMaxHours = maxHours === undefined ? Number(prop.hourly_max_hours || 12) : maxHours;
    if (effectiveMaxHours < effectiveMinHours) {
      return res.status(400).json({ success: false, error: 'Maximum hourly duration cannot be less than the minimum hourly duration' });
    }
    for (const [field, label] of [['hourly_grace_minutes', 'Hourly grace period'], ['same_day_grace_minutes', 'Same-day grace period']]) {
      const value = req.body[field];
      if (value !== undefined && (!Number.isInteger(Number(value)) || Number(value) < 0 || Number(value) > 240)) {
        return res.status(400).json({ success: false, error: `${label} must be a whole number of minutes between 0 and 240` });
      }
    }
    let normalizedSameDayCheckin;
    let normalizedSameDayCheckout;
    try {
      if (same_day_checkin_time !== undefined) normalizedSameDayCheckin = bookingTypes.normalizeTime(same_day_checkin_time, 'Same-day check-in time');
      if (same_day_checkout_time !== undefined) normalizedSameDayCheckout = bookingTypes.normalizeTime(same_day_checkout_time, 'Same-day checkout time');
    } catch (timeErr) {
      return res.status(400).json({ success: false, error: timeErr.message });
    }
    const effectiveSameDayCheckin = normalizedSameDayCheckin || String(prop.same_day_checkin_time || '09:00');
    const effectiveSameDayCheckout = normalizedSameDayCheckout || String(prop.same_day_checkout_time || '18:00');
    if (effectiveSameDayCheckout <= effectiveSameDayCheckin) {
      return res.status(400).json({ success: false, error: 'Same-day checkout time must be after check-in time' });
    }
    const normalizedGstin = gstin === undefined ? undefined : String(gstin || '').trim().toUpperCase();
    if (normalizedGstin) {
      if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(normalizedGstin)) {
        return res.status(400).json({ success: false, error: 'GSTIN must be a valid 15-character Indian GST number, e.g. 29AABCN1234F1Z5.' });
      }
    }
    // Website URL is optional. When given, accept a plain domain as well as a
    // full link and store one clean http(s) URL. Empty clears the saved value.
    let normalizedWebsiteUrl = undefined;
    if (website_url !== undefined) {
      const rawWebsite = String(website_url || '').trim();
      if (!rawWebsite) {
        normalizedWebsiteUrl = '';
      } else {
        const candidate = /^https?:\/\//i.test(rawWebsite) ? rawWebsite : `https://${rawWebsite}`;
        try {
          const parsed = new URL(candidate);
          if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname.includes('.')) {
            return res.status(400).json({ success: false, error: 'Website URL must be a valid address such as https://www.hotel.com.' });
          }
          normalizedWebsiteUrl = parsed.toString().replace(/\/$/, '');
        } catch (urlErr) {
          return res.status(400).json({ success: false, error: 'Website URL must be a valid address such as https://www.hotel.com.' });
        }
      }
    }
    if (lan_guest_url) {
      const url = String(lan_guest_url).trim();
      if (!/^https?:\/\/[^\s/]+/i.test(url)) {
        return res.status(400).json({ success: false, error: 'Guest portal LAN address must start with http:// or https://' });
      }
      if (/^(https?:\/\/)?(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(url) && process.env.NODE_ENV !== 'test' && !process.env.NEXUZY_ALLOW_LOOPBACK_GUEST_URL) {
        return res.status(400).json({ success: false, error: 'Guest portal address must be the private LAN address of this computer, not localhost/127.0.0.1. Use the detected Wi-Fi address and the port shown in Local Network settings.' });
      }
    }
    // Guest Portal branding (dual branding: hotel brand plus Nexuzy PMS).
    for (const [field, label] of [['guest_brand_primary_color', 'Primary brand colour'], ['guest_brand_accent_color', 'Accent brand colour']]) {
      const value = req.body[field];
      if (value !== undefined && value !== null && String(value).trim() !== '' && !/^#[0-9a-fA-F]{3,8}$/.test(String(value).trim())) {
        return res.status(400).json({ success: false, error: `${label} must be a hex colour such as #0f766e.` });
      }
    }
    let normalizedBannerUrl;
    if (guest_brand_banner_url !== undefined) {
      const rawBanner = String(guest_brand_banner_url || '').trim();
      if (!rawBanner) normalizedBannerUrl = '';
      else if (/^\/uploads\/[A-Za-z0-9._\-/]+$/.test(rawBanner)) normalizedBannerUrl = rawBanner;
      else {
        try {
          const parsedBanner = new URL(rawBanner);
          if (!['http:', 'https:'].includes(parsedBanner.protocol)) throw new Error('scheme');
          normalizedBannerUrl = parsedBanner.toString().slice(0, 500);
        } catch (bannerErr) {
          return res.status(400).json({ success: false, error: 'Guest portal banner must be an http(s) image address.' });
        }
      }
    }

    await db.run(
      `UPDATE properties
       SET name = COALESCE(?, name),
           gstin = COALESCE(?, gstin),
           address = COALESCE(?, address),
           city = COALESCE(?, city),
           state = COALESCE(?, state),
           country = COALESCE(?, country),
           phone = COALESCE(?, phone),
           email = COALESCE(?, email),
           website_name = COALESCE(?, website_name),
           website_url = COALESCE(?, website_url),
           currency = COALESCE(?, currency),
           currency_symbol = COALESCE(?, currency_symbol),
           checkin_time = COALESCE(?, checkin_time),
           checkout_time = COALESCE(?, checkout_time),
           bank_name = COALESCE(?, bank_name),
           bank_account_number = COALESCE(?, bank_account_number),
           bank_ifsc = COALESCE(?, bank_ifsc),
           bank_branch = COALESCE(?, bank_branch),
           upi_id = COALESCE(?, upi_id),
           upi_name = COALESCE(?, upi_name),
           default_room_tax_rate = COALESCE(?, default_room_tax_rate),
           default_restaurant_tax_rate = COALESCE(?, default_restaurant_tax_rate),
           require_advance_for_confirmation = COALESCE(?, require_advance_for_confirmation),
           advance_percentage = COALESCE(?, advance_percentage),
           advance_due_days = COALESCE(?, advance_due_days),
           invoice_prefix = COALESCE(?, invoice_prefix),
           bill_note = COALESCE(?, bill_note),
           invoice_terms = COALESCE(?, invoice_terms),
           invoice_date_format = COALESCE(?, invoice_date_format),
           invoice_sequence_padding = COALESCE(?, invoice_sequence_padding),
           invoice_start_number = COALESCE(?, invoice_start_number),
           invoice_reset = COALESCE(?, invoice_reset),
           phone_country_code = COALESCE(?, phone_country_code),
           restaurant_tax_enabled = COALESCE(?, restaurant_tax_enabled),
           local_tax_enabled = COALESCE(?, local_tax_enabled),
           local_tax_name = COALESCE(?, local_tax_name),
           local_tax_amount = COALESCE(?, local_tax_amount),
           local_tax_max_guests = COALESCE(?, local_tax_max_guests),
           local_tax_calculation_type = COALESCE(?, local_tax_calculation_type),
           local_tax_rounding_mode = COALESCE(?, local_tax_rounding_mode),
           rounding_enabled = COALESCE(?, rounding_enabled),
           room_qr_enabled = COALESCE(?, room_qr_enabled),
           guest_portal_enabled = COALESCE(?, guest_portal_enabled),
           guest_order_enabled = COALESCE(?, guest_order_enabled),
           guest_bill_enabled = COALESCE(?, guest_bill_enabled),
           guest_service_enabled = COALESCE(?, guest_service_enabled),
           guest_help_enabled = COALESCE(?, guest_help_enabled),
           lan_guest_url = COALESCE(?, lan_guest_url),
           wifi_instructions = COALESCE(?, wifi_instructions),
           wifi_name = COALESCE(?, wifi_name),
           wifi_password = COALESCE(?, wifi_password),
           reception_contact = COALESCE(?, reception_contact),
           emergency_contact = COALESCE(?, emergency_contact),
           guest_brand_tagline = COALESCE(?, guest_brand_tagline),
           guest_brand_primary_color = COALESCE(?, guest_brand_primary_color),
           guest_brand_accent_color = COALESCE(?, guest_brand_accent_color),
           guest_brand_banner_url = COALESCE(?, guest_brand_banner_url),
           room_assignment_mode = COALESCE(?, room_assignment_mode),
           booking_edit_enabled = COALESCE(?, booking_edit_enabled),
           generate_bill_enabled = COALESCE(?, generate_bill_enabled),
           without_gst_billing_enabled = COALESCE(?, without_gst_billing_enabled),
           without_gst_auto_delete_enabled = COALESCE(?, without_gst_auto_delete_enabled),
           auto_assign_on_booking = COALESCE(?, auto_assign_on_booking),
           auto_assign_on_checkin = COALESCE(?, auto_assign_on_checkin),
           require_inspected_for_checkin = COALESCE(?, require_inspected_for_checkin),
           advance_bill_show_room = COALESCE(?, advance_bill_show_room),
           group_advance_bill_show_room = COALESCE(?, group_advance_bill_show_room),
           default_ac_preference = COALESCE(?, default_ac_preference),
           hourly_stay_enabled = COALESCE(?, hourly_stay_enabled),
           hourly_base_price = COALESCE(?, hourly_base_price),
           hourly_min_hours = COALESCE(?, hourly_min_hours),
           hourly_max_hours = COALESCE(?, hourly_max_hours),
           hourly_extra_hour_price = COALESCE(?, hourly_extra_hour_price),
           hourly_grace_minutes = COALESCE(?, hourly_grace_minutes),
           hourly_late_checkout_charge = COALESCE(?, hourly_late_checkout_charge),
           hourly_custom_duration_enabled = COALESCE(?, hourly_custom_duration_enabled),
           same_day_enabled = COALESCE(?, same_day_enabled),
           same_day_rate = COALESCE(?, same_day_rate),
           same_day_checkin_time = COALESCE(?, same_day_checkin_time),
           same_day_checkout_time = COALESCE(?, same_day_checkout_time),
           same_day_late_checkout_charge = COALESCE(?, same_day_late_checkout_charge),
           same_day_grace_minutes = COALESCE(?, same_day_grace_minutes)
       WHERE id = ?`,
      [
        name, normalizedGstin, address, city, state, country, phone, email,
        website_name === undefined ? null : String(website_name || '').trim().slice(0, 180),
        normalizedWebsiteUrl === undefined ? null : normalizedWebsiteUrl.slice(0, 300),
        currency, currency_symbol, checkin_time, checkout_time,
        bank_name, bank_account_number, bank_ifsc, bank_branch,
        upi_id, upi_name, default_room_tax_rate, default_restaurant_tax_rate,
        require_advance_for_confirmation === undefined ? null : (require_advance_for_confirmation ? 1 : 0),
        advance_percentage, advance_due_days, invoice_prefix,
        // An empty string clears the note or the terms; leaving the field out
        // keeps the saved value.
        bill_note === undefined ? null : String(bill_note || '').slice(0, 1000),
        invoice_terms === undefined ? null : String(invoice_terms || '').slice(0, 4000),
        invoice_date_format === undefined ? null : (INVOICE_DATE_FORMATS.includes(String(invoice_date_format)) ? String(invoice_date_format) : 'DDMMYYYY'),
        invoice_sequence_padding === undefined ? null : Math.min(8, Math.max(2, Math.floor(Number(invoice_sequence_padding) || 3))),
        invoice_start_number === undefined ? null : Math.max(1, Math.floor(Number(invoice_start_number) || 1)),
        invoice_reset === undefined ? null : (INVOICE_RESET_MODES.includes(String(invoice_reset)) ? String(invoice_reset) : 'daily'),
        phone_country_code,
        restaurant_tax_enabled === undefined ? null : (restaurant_tax_enabled ? 1 : 0),
        local_tax_enabled === undefined ? null : (local_tax_enabled ? 1 : 0),
        local_tax_name,
        local_tax_amount === undefined ? null : Number(local_tax_amount),
        local_tax_max_guests === undefined ? null : Number(local_tax_max_guests),
        local_tax_calculation_type === undefined ? null : String(local_tax_calculation_type),
        effectiveRoundingMode,
        effectiveRoundingFlag,
        room_qr_enabled === undefined ? null : (room_qr_enabled ? 1 : 0),
        guest_portal_enabled === undefined ? null : (guest_portal_enabled ? 1 : 0),
        guest_order_enabled === undefined ? null : (guest_order_enabled ? 1 : 0),
        guest_bill_enabled === undefined ? null : (guest_bill_enabled ? 1 : 0),
        guest_service_enabled === undefined ? null : (guest_service_enabled ? 1 : 0),
        guest_help_enabled === undefined ? null : (guest_help_enabled ? 1 : 0),
        lan_guest_url,
        wifi_instructions,
        wifi_name,
        wifi_password,
        reception_contact,
        emergency_contact,
        guest_brand_tagline === undefined ? null : String(guest_brand_tagline || '').trim().slice(0, 160),
        guest_brand_primary_color === undefined ? null : (String(guest_brand_primary_color || '').trim() || '#0f766e'),
        guest_brand_accent_color === undefined ? null : (String(guest_brand_accent_color || '').trim() || '#f59e0b'),
        normalizedBannerUrl === undefined ? null : normalizedBannerUrl,
        room_assignment_mode === undefined ? null : String(room_assignment_mode),
        booking_edit_enabled === undefined ? null : (booking_edit_enabled ? 1 : 0),
        generate_bill_enabled === undefined ? null : (generate_bill_enabled ? 1 : 0),
        without_gst_billing_enabled === undefined ? null : (without_gst_billing_enabled ? 1 : 0),
        without_gst_auto_delete_enabled === undefined ? null : (without_gst_auto_delete_enabled ? 1 : 0),
        auto_assign_on_booking === undefined ? null : (auto_assign_on_booking ? 1 : 0),
        auto_assign_on_checkin === undefined ? null : (auto_assign_on_checkin ? 1 : 0),
        require_inspected_for_checkin === undefined ? null : (require_inspected_for_checkin ? 1 : 0),
        advance_bill_show_room === undefined ? null : (advance_bill_show_room ? 1 : 0),
        group_advance_bill_show_room === undefined ? null : (group_advance_bill_show_room ? 1 : 0),
        default_ac_preference === undefined ? null : String(default_ac_preference),
        hourly_stay_enabled === undefined ? null : (hourly_stay_enabled ? 1 : 0),
        hourly_base_price === undefined ? null : Number(hourly_base_price),
        minHours === undefined ? null : minHours,
        maxHours === undefined ? null : maxHours,
        hourly_extra_hour_price === undefined ? null : Number(hourly_extra_hour_price),
        hourly_grace_minutes === undefined ? null : Number(hourly_grace_minutes),
        hourly_late_checkout_charge === undefined ? null : Number(hourly_late_checkout_charge),
        hourly_custom_duration_enabled === undefined ? null : (hourly_custom_duration_enabled ? 1 : 0),
        same_day_enabled === undefined ? null : (same_day_enabled ? 1 : 0),
        same_day_rate === undefined ? null : Number(same_day_rate),
        normalizedSameDayCheckin === undefined ? null : normalizedSameDayCheckin,
        normalizedSameDayCheckout === undefined ? null : normalizedSameDayCheckout,
        same_day_late_checkout_charge === undefined ? null : Number(same_day_late_checkout_charge),
        same_day_grace_minutes === undefined ? null : Number(same_day_grace_minutes),
        prop.id
      ]
    );

    // Guest Review QR enable/disable is stored on the website integration row,
    // where the automatic review QR sync also reads it.
    if (review_qr_enabled !== undefined) {
      try {
        const syncSvc = require('../../services/website-sync');
        await syncSvc.ensureConfig(prop.id);
        await syncSvc.saveConfig(prop.id, { review_qr_enabled: review_qr_enabled ? 1 : 0 });
        const reviewQr = require('../../services/review-qr');
        await reviewQr.syncEnabledState(prop.id, Boolean(review_qr_enabled)).catch(() => null);
      } catch (err) { /* the setting must still save when the website is offline */ }
    }

    // A changed address must move the weather marker too. Clear a saved point
    // only when the address or place fields really changed, so saving the same
    // profile does not throw away an exact building location.
    const locationFields = ['address', 'city', 'state', 'country'];
    const locationChanged = locationFields.some(field =>
      req.body[field] !== undefined && String(req.body[field] || '').trim() !== String(prop[field] || '').trim()
    );
    if (locationChanged) {
      await db.run(
        'UPDATE properties SET weather_lat = NULL, weather_lon = NULL, weather_place = NULL WHERE id = ?',
        [prop.id]
      );
    }

    await logAudit({
      propertyId: prop.id,
      userId: req.user.id,
      action: 'UPDATE_HOTEL_SETTINGS',
      entityType: 'property',
      entityId: prop.id,
      details: req.body,
      req
    });

    const updated = await db.get('SELECT * FROM properties WHERE id = ?', [prop.id]);
    if (review_qr_enabled !== undefined) updated.review_qr_enabled = Boolean(review_qr_enabled);
    else {
      try {
        const wi = await require('../../services/website-sync').getConfig(prop.id);
        updated.review_qr_enabled = !(wi && wi.review_qr_enabled !== undefined && wi.review_qr_enabled !== null && Number(wi.review_qr_enabled) === 0);
      } catch (err) { updated.review_qr_enabled = true; }
    }
    if (updated && Number(updated.without_gst_auto_delete_enabled || 0) === 1) {
      try {
        require('../../services/without-gst-cleanup').runForProperty(prop.id).catch(() => null);
      } catch (cleanupErr) { /* cleanup runs again on the periodic sweep */ }
    }
    res.json({ success: true, message: 'Hotel settings updated successfully', property: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/settings/logo
// Accepts a base64 data URL from the admin's logo file. Images are stored
// beside the database so backups and property moves keep the branding.
router.post('/logo', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const dataUrl = String(req.body.data_url || '');
    const match = dataUrl.match(/^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=\s]+)$/);
    if (!match) {
      return res.status(400).json({ success: false, error: 'Upload a PNG, JPG or WebP image file.' });
    }
    const buffer = Buffer.from(match[2].replace(/\s/g, ''), 'base64');
    if (!buffer.length) return res.status(400).json({ success: false, error: 'The selected logo file is empty.' });
    if (buffer.length > 1.5 * 1024 * 1024) {
      return res.status(400).json({ success: false, error: 'Logo must be 1.5 MB or smaller. Resize the image and try again.' });
    }

    const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : (match[1].toLowerCase() === 'jpg' ? 'jpg' : match[1].toLowerCase());
    const dataDir = process.env.DB_PATH
      ? path.dirname(process.env.DB_PATH)
      : path.join(__dirname, '..', '..', '..', 'data');
    const uploadDir = path.join(dataDir, 'uploads');
    fs.mkdirSync(uploadDir, { recursive: true });
    const filename = `hotel-logo-${Date.now()}.${ext}`;
    fs.writeFileSync(path.join(uploadDir, filename), buffer);

    const prop = await db.get('SELECT id, logo_url FROM properties WHERE id = ?', [req.user.property_id]);
    if (!prop) return res.status(404).json({ success: false, error: 'Property not found' });
    const logoUrl = `/uploads/${filename}`;
    await db.run('UPDATE properties SET logo_url = ? WHERE id = ?', [logoUrl, prop.id]);

    // Remove the previous uploaded logo once the new one is saved.
    if (prop.logo_url && String(prop.logo_url).startsWith('/uploads/')) {
      try { fs.rmSync(path.join(dataDir, String(prop.logo_url).replace(/^\/+/, '')), { force: true }); } catch (err) { /* ignore */ }
    }

    await logAudit({
      propertyId: prop.id,
      userId: req.user.id,
      action: 'UPDATE_HOTEL_LOGO',
      entityType: 'property',
      entityId: prop.id,
      details: { logo_url: logoUrl, bytes: buffer.length },
      req
    });

    res.json({ success: true, message: 'Hotel logo updated. It now appears in the app header and on PDF bills.', logo_url: logoUrl });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/v1/settings/logo — restore the Nexuzy default mark
router.delete('/logo', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const prop = await db.get('SELECT id, logo_url FROM properties WHERE id = ?', [req.user.property_id]);
    if (!prop) return res.status(404).json({ success: false, error: 'Property not found' });
    await db.run("UPDATE properties SET logo_url = '/logo.png' WHERE id = ?", [prop.id]);
    await logAudit({
      propertyId: prop.id,
      userId: req.user.id,
      action: 'RESET_HOTEL_LOGO',
      entityType: 'property',
      entityId: prop.id,
      req
    });
    res.json({ success: true, message: 'Hotel logo reset to the default mark.', logo_url: '/logo.png' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/settings/signature
// Owner/manager signature for PDF bills, invoices and advance receipts. The
// image is optional: a hotel can print only the name and designation.
router.post('/signature', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const { saveHotelSignatureDataUrl, removeUploadedImage } = require('../../services/branding');
    const body = req.body || {};
    const prop = await db.get('SELECT id, signature_url FROM properties WHERE id = ?', [req.user.property_id]);
    if (!prop) return res.status(404).json({ success: false, error: 'Property not found' });

    const name = body.signatory_name === undefined ? null : String(body.signatory_name || '').trim();
    const title = body.signatory_title === undefined ? null : String(body.signatory_title || '').trim();
    if ((name && name.length > 120) || (title && title.length > 120)) {
      return res.status(400).json({ success: false, error: 'Signature name and designation must be 120 characters or fewer.' });
    }

    let signatureUrl = prop.signature_url || null;
    let bytes = 0;
    if (body.data_url) {
      const saved = saveHotelSignatureDataUrl(body.data_url);
      signatureUrl = saved.logoUrl;
      bytes = saved.bytes;
    }

    await db.run(
      `UPDATE properties
       SET signature_url = ?,
           signatory_name = COALESCE(?, signatory_name),
           signatory_title = COALESCE(?, signatory_title)
       WHERE id = ?`,
      [signatureUrl, name, title, prop.id]
    );

    // Delete the replaced image only after the new row is saved.
    if (bytes && prop.signature_url && prop.signature_url !== signatureUrl) {
      removeUploadedImage(prop.signature_url);
    }

    await logAudit({
      propertyId: prop.id,
      userId: req.user.id,
      action: 'UPDATE_HOTEL_SIGNATURE',
      entityType: 'property',
      entityId: prop.id,
      details: { signature_url: signatureUrl, signatory_name: name, bytes },
      req
    });

    const updated = await db.get('SELECT signature_url, signatory_name, signatory_title FROM properties WHERE id = ?', [prop.id]);
    res.json({
      success: true,
      message: signatureUrl
        ? 'Signature saved. It now appears on PDF bills, tax invoices and advance receipts.'
        : 'Signatory name saved. Upload a signature image to print it on PDF bills.',
      ...updated
    });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

// DELETE /api/v1/settings/signature — remove the image and the caption
router.delete('/signature', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const { removeUploadedImage } = require('../../services/branding');
    const prop = await db.get('SELECT id, signature_url FROM properties WHERE id = ?', [req.user.property_id]);
    if (!prop) return res.status(404).json({ success: false, error: 'Property not found' });
    await db.run(
      'UPDATE properties SET signature_url = NULL, signatory_name = NULL, signatory_title = NULL WHERE id = ?',
      [prop.id]
    );
    removeUploadedImage(prop.signature_url);
    await logAudit({
      propertyId: prop.id,
      userId: req.user.id,
      action: 'RESET_HOTEL_SIGNATURE',
      entityType: 'property',
      entityId: prop.id,
      req
    });
    res.json({ success: true, message: 'Signature removed from PDF bills.', signature_url: null, signatory_name: null, signatory_title: null });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/settings/smtp
router.post('/smtp', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const { host, port = 587, secure = false, user, pass, from_email } = req.body;

    // Retain the saved password when the field is masked or left empty: the
    // form never shows the real value, so a blank field means "unchanged" and
    // must not wipe a working mailbox password.
    let finalPass = pass;
    if (pass === '••••••••' || !String(pass === undefined || pass === null ? '' : pass).trim()) {
      const existing = await db.get("SELECT setting_value FROM system_settings WHERE setting_key = 'smtp_config'");
      if (existing) {
        try {
          const stored = JSON.parse(existing.setting_value);
          finalPass = secretBox.open(stored.pass || '') || '';
        } catch (err) { /* a corrupt row must not block saving */ }
      }
    }

    const config = normalizeSmtpConfig({
      host: host || '',
      port: Number(port) || 587,
      secure: Boolean(secure),
      user: user || '',
      pass: finalPass || '',
      from_email: from_email || user || ''
    });

    await db.run(
      `INSERT OR REPLACE INTO system_settings (setting_key, setting_value, updated_at) VALUES ('smtp_config', ?, CURRENT_TIMESTAMP)`,
      [serializeSmtpConfig(config)]
    );

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'UPDATE_SMTP_SETTINGS',
      entityType: 'settings',
      details: { host, port, user },
      req
    });

    const note = config.secure && !secure
      ? ` Port ${config.port} always uses SSL/TLS, so it was enabled automatically.`
      : '';
    res.json({ success: true, message: `SMTP Mail settings saved successfully.${note}`, smtp: config });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/settings/test-email
router.post('/test-email', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const { target_email } = req.body;
    if (!target_email) return res.status(400).json({ success: false, error: 'Recipient target email required' });

    const smtpRow = await db.get("SELECT setting_value FROM system_settings WHERE setting_key = 'smtp_config'");
    if (!smtpRow) {
      return res.status(400).json({ success: false, error: 'Please configure SMTP settings first.' });
    }

    const rawSmtp = JSON.parse(smtpRow.setting_value);
    if (rawSmtp && rawSmtp.pass !== undefined) rawSmtp.pass = secretBox.open(rawSmtp.pass);
    const stored = normalizeSmtpConfig(rawSmtp);
    if (!stored.host || !stored.user) {
      return res.status(400).json({ success: false, error: 'SMTP host and username are missing.' });
    }
    if (!stored.pass) {
      return res.status(400).json({ success: false, error: 'The SMTP password is missing. Re-enter the mailbox password and save.' });
    }

    // Verify the connection and login first, so a credential or port problem is
    // reported as such instead of as a generic send failure. verifySmtp also
    // reports the security setting that worked, so the fix is saved once and
    // later document emails use it without retrying.
    let config = stored;
    try {
      config = await verifySmtp(stored);
    } catch (err) {
      console.error('Mail verify error:', err);
      return res.status(400).json({
        success: false,
        error: describeSmtpError(err, stored),
        smtp: { host: stored.host, port: stored.port, secure: stored.secure },
        detail: err.message
      });
    }
    if (config.port !== stored.port || config.secure !== stored.secure) {
      await db.run(
        "INSERT OR REPLACE INTO system_settings (setting_key, setting_value, updated_at) VALUES ('smtp_config', ?, CURRENT_TIMESTAMP)",
        [serializeSmtpConfig(config)]
      );
    }

    const prop = await db.get('SELECT name FROM properties WHERE id = ?', [req.user.property_id]);
    const hotelName = prop ? prop.name : 'Nexuzy PMS';

    await sendMail(config, {
      from_name: hotelName,
      to: target_email,
      subject: `Nexuzy PMS - SMTP Test Email (${hotelName})`,
      html: `
        <div style="font-family: Arial, sans-serif; padding: 20px; background: #f8fafc; color: #1e293b;">
          <h2 style="color: #4f46e5;">Nexuzy PMS Email System Connected!</h2>
          <p>This is a verification test email from your property management system.</p>
          <p><strong>Property:</strong> ${hotelName}</p>
          <p><strong>Timestamp:</strong> ${new Date().toLocaleString()}</p>
          <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 20px 0;">
          <p style="font-size: 12px; color: #64748b;">Powered by Nexuzy PMS</p>
        </div>
      `
    });

    const switched = config.port !== stored.port
      ? ` The working setting was port ${config.port}${config.secure ? ' with SSL/TLS' : ' with STARTTLS'}, and it has been saved.`
      : '';
    res.json({
      success: true,
      message: `Test email sent successfully to ${target_email}!${switched}`,
      smtp: { host: config.host, port: config.port, secure: config.secure }
    });
  } catch (err) {
    console.error('Mail test error:', err);
    res.status(400).json({
      success: false,
      // Name the addresses the server saw, and keep its own reply in detail so
      // the screen can show why a message that worked before was rejected.
      error: describeSmtpError(err, { from_email: err.mailFrom, to: err.mailTo }),
      detail: err.message
    });
  }
});

// POST /api/v1/settings/gdrive
// Saves the Drive folder and the service account key. A blank key field keeps
// the saved key, so changing the folder does not break the connection.
router.post('/gdrive', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const { folder_id, desktop_folder, mode, enabled = true, auto_every_entry = true, service_account_json } = req.body;
    const existing = await gdrive.getConfig();
    const driveMode = mode === 'api' ? 'api' : 'desktop';

    let clientEmail = String(existing.client_email || '').trim();
    let privateKey = String(existing.private_key || '');
    const raw = String(service_account_json || '').trim();
    if (raw) {
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        return res.status(400).json({ success: false, error: 'That is not a valid service account JSON file. In Google Cloud, open the service account, create a JSON key and paste the whole file.' });
      }
      if (!parsed.client_email || !parsed.private_key) {
        return res.status(400).json({ success: false, error: 'The JSON file has no client_email or private_key. Use the JSON key of a Google service account.' });
      }
      clientEmail = String(parsed.client_email).trim();
      privateKey = String(parsed.private_key);
    }

    const folderId = String(folder_id || '').trim();
    const desktopFolder = String(desktop_folder || '').trim();
    if (folderId && !/^[A-Za-z0-9_-]{10,120}$/.test(folderId)) {
      return res.status(400).json({ success: false, error: 'The Google Drive folder ID is not valid. Open the folder in a browser and copy the long ID from the address bar.' });
    }
    const config = {
      mode: driveMode,
      folder_id: folderId,
      desktop_folder: desktopFolder,
      enabled: Boolean(enabled),
      auto_every_entry: auto_every_entry !== false,
      client_email: clientEmail,
      private_key: privateKey,
      status: 'Not configured',
      last_sync: existing.last_sync || null,
      last_file: existing.last_file || null,
      last_error: null
    };

    if (driveMode === 'desktop') {
      const problem = gdrive.desktopFolderProblem(config);
      if (problem) return res.status(400).json({ success: false, error: problem });
      config.status = 'Google Drive folder ready';
    } else {
      config.status = clientEmail && privateKey && folderId ? 'Ready to sync' : 'Service account key or folder missing';
    }

    await gdrive.saveConfig(config);

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'UPDATE_GDRIVE_SETTINGS',
      entityType: 'settings',
      details: { mode: driveMode, folder_id: folderId, desktop_folder: driveMode === 'desktop' ? desktopFolder : null, enabled: Boolean(enabled), auto_every_entry: auto_every_entry !== false, service_account: clientEmail || null, key_changed: Boolean(raw) },
      req
    });

    res.json({
      success: true,
      message: driveMode === 'desktop'
        ? 'Google Drive folder saved. Use “Create backup in Google Drive now” to write a full backup there. No API key is needed.'
        : (clientEmail && privateKey && folderId
          ? `Google Drive settings saved. Share the Drive folder with ${clientEmail} as Editor, then press “Sync to Google Drive Now”.`
          : 'Google Drive settings saved. Paste the service account JSON key to enable real uploads.')
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/settings/loyalty — repeat guest loyalty policy and tiers.
router.get('/loyalty', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  try {
    const settings = await loyalty.getSettings(req.user.property_id);
    const tiers = await loyalty.listTiers(req.user.property_id);
    res.json({ success: true, settings, tiers, defaults: loyalty.DEFAULT_TIERS });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /api/v1/settings/loyalty — save loyalty controls.
router.patch('/loyalty', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const settings = await loyalty.saveSettings(req.user.property_id, req.body || {}, req.user.id);
    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'UPDATE_LOYALTY_SETTINGS',
      entityType: 'settings',
      entityId: req.user.property_id,
      details: {
        enabled: settings.enabled, auto_recognition: settings.auto_recognition,
        min_booking_nights: settings.min_booking_nights, max_discount_percent: settings.max_discount_percent,
        max_discount_per_booking: settings.max_discount_per_booking, min_room_price: settings.min_room_price,
        channels: settings.channels, room_types: settings.room_type_ids, weekdays: settings.weekdays,
        offer_start: settings.offer_start, offer_end: settings.offer_end,
        allow_stacking: settings.allow_stacking, allow_manual_override: settings.allow_manual_override
      },
      req
    });
    res.json({ success: true, message: 'Loyalty settings saved', settings });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// PUT /api/v1/settings/loyalty/tiers — replace the full tier list for this hotel.
router.put('/loyalty/tiers', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const body = req.body || {};
    const tiers = await loyalty.replaceTiers(req.user.property_id, body.tiers || body || []);
    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'UPDATE_LOYALTY_TIERS',
      entityType: 'settings',
      entityId: req.user.property_id,
      details: { count: tiers.length, tiers: tiers.map(t => ({ name: t.name, metric: t.metric, min: t.min_value, max: t.max_value, discount: t.discount_value })) },
      req
    });
    res.json({ success: true, message: 'Loyalty tiers saved', tiers });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

module.exports = router;
