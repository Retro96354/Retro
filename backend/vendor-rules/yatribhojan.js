
"use strict";

/**
 * VENDOR: YATRIBHOJAN
 * Sender domain : yatribhojan.com
 * Transport     : Zoho Mail (ZohoMail)
 * Content-Type  : text/html / plain text
 *
 * DOM PARSING: LINE-BASED PATH (parseLineBasedOrder in backend.js).
 * AI fallback used only when line-based parsing returns null.
 *
 * DATE FORMATS SUPPORTED:
 *
 * 1. DD-MM-YYYY
 *    Example: 20-06-2026 -> 2026-06-20
 *
 * 2. MM-DD-YYYY
 *    Example: 06-20-2026 -> 2026-06-20
 *
 * DATABASE FORMAT:
 *    Always YYYY-MM-DD
 *
 * DATE DETECTION:
 * - First value > 12  => DD-MM-YYYY
 * - Second value > 12 => MM-DD-YYYY
 * - Both values <= 12 => MM-DD-YYYY (default)
 *
 * IMPORTANT:
 * Dates where both day and month are <= 12 are ambiguous.
 * The default is MM-DD-YYYY based on the latest verified emails.
 * Such dates cannot be reliably distinguished without knowing
 * the vendor's date convention for that particular email.
 *
 * TIME:
 *    ETA: HH:MM
 *
 * COACH:
 *    COACH: S4, SEAT: 37 -> S4/37
 *
 * ITEMS:
 *    Item Name X quantity
 *
 * TOTAL:
 *    NET TOTAL: Rs 175
 */

const domConfig = {
  lineBased: true,

  lineBasedFields: {
    orderNo: {
      match: /^ORDER NO:\s*(.+)$/i,
      transform: v => v.replace(/\D/g, '') || v.trim(),
    },

    paymentType: {
      match: /^PAYMODE:\s*(.+)$/i,
      transform: v => {
        const u = v.trim().toUpperCase();

        if (
          u === 'COD' ||
          u === 'CASH-ON-DELIVERY' ||
          u === 'CASH_ON_DELIVERY'
        ) {
          return 'COD';
        }

        if (
          ['PREPAID', 'PRE-PAID', 'ONLINE', 'PAID'].includes(u)
        ) {
          return 'Prepaid';
        }

        return 'COD';
      },
    },

    _deliveryRaw: {
      match: /^DELIVERY:\s*(.+)$/i,
      transform: v => v.trim(),
    },

    trainInfo: {
      match: /^TRAIN:\s*(.+)$/i,
      transform: v => v.trim() || null,
    },

    station: {
      match: /^STATION:\s*(.+)$/i,
      transform: v => v.trim() || null,
    },

    _coachRaw: {
      match: /^COACH:\s*(.+)$/i,
      transform: v => v.trim(),
    },

    customerName: {
      match: /^NAME:\s*(.+)$/i,
      transform: v => v.trim() || null,
    },

    contactNo: {
      match: /^MOB:\s*(.+)$/i,
      transform: v => {
        const digits = v.replace(/\D/g, '');

        if (digits.length === 12 && digits.startsWith('91')) {
          return digits.slice(2);
        }

        if (digits.length === 10) {
          return digits;
        }

        return digits.slice(-10) || null;
      },
    },

    totalAmount: {
      match: /^NET TOTAL:\s*(.+)$/i,
      transform: v => parseFloat(v.replace(/[^\d.]/g, '')) || 0,
    },

    deliveryCharge: {
      match: /^DELIVERY CHARGE:\s*(.+)$/i,
      transform: v => parseFloat(v.replace(/[^\d.]/g, '')) || 0,
    },
  },

  lineBasedItems: {
    startMarker: 'ITEM DETAILS',
    endMarker: /^DELIVERY CHARGE:/i,
    skipPattern: /^\*+$/,
    itemLineMatch: /^(.+?)\s*[xX]\s*(\d+)\s*$/,
  },

  postProcess(order) {

    // =====================================================
    // DELIVERY DATE PARSING
    // Supports DD-MM-YYYY and MM-DD-YYYY
    // Output always YYYY-MM-DD
    // =====================================================

    const raw = order._deliveryRaw || '';

    const m = raw.match(
      /(\d{1,2})-(\d{1,2})-(\d{4}),?\s*ETA:\s*(\d{1,2}:\d{2})/i
    );

    if (m) {

      const first = parseInt(m[1], 10);
      const second = parseInt(m[2], 10);
      const year = parseInt(m[3], 10);

      let day;
      let month;

      if (first > 12) {

        // DD-MM-YYYY
        day = first;
        month = second;

      } else if (second > 12) {

        // MM-DD-YYYY
        month = first;
        day = second;

      } else {

        // Ambiguous date:
        // Default to MM-DD-YYYY based on verified
        // latest YatriBhojan email samples.

        month = first;
        day = second;
      }

      // Strict date validation

      const date = new Date(
        Date.UTC(year, month - 1, day)
      );

      if (
        date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day
      ) {

        // Always save as YYYY-MM-DD

        order.deliveryDate =
          `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

        // Normalize time to HH:MM

        order.deliveryTime = m[4].padStart(5, '0');

      } else {

        order.deliveryDate = null;
        order.deliveryTime = null;
      }

    } else {

      order.deliveryDate = null;
      order.deliveryTime = null;
    }

    delete order._deliveryRaw;


    // =====================================================
    // COACH + SEAT PARSING
    // Example: S4, SEAT: 37 -> S4/37
    // =====================================================

    const coachRaw = order._coachRaw || '';

    const cm = coachRaw.match(
      /^(.+?),\s*SEAT:\s*(\S+)/i
    );

    order.coach = cm
      ? `${cm[1].trim()}/${cm[2].trim()}`
      : (coachRaw || null);

    delete order._coachRaw;

    return order;
  },
};


// =========================================================
// VENDOR MATCHERS
// =========================================================

const matchers = [
  {
    match: "yatribhojan",
    name: "YatriBhojan",
    type: "yatribhojan",
  },
];

const type = "yatribhojan";


// =========================================================
// AI FALLBACK RULE
// =========================================================

const rule = `VENDOR: YATRIBHOJAN

ORDER NO:
Field label is "ORDER NO".
Value is a plain integer.
Use this as orderNo.

EMAIL FORMAT:
HTML or plain text email.
Fields are on separate lines with KEY: VALUE format.

EXACT EMAIL STRUCTURE:

  ORDER NO: 57510466
  PAYMODE: CASH-ON-DELIVERY
  -----
  DELIVERY: 03-03-2026, ETA: 21:35
  STATION: VADODARA (BRC)
  TRAIN: 09562, OKHA BDTS SPL
  COACH: S2, SEAT: 1
  -----
  ITEM DETAILS
  ************
  Veg Hydrabadi Biriyani X 3
  ************
  DELIVERY CHARGE: Rs 0
  NET TOTAL: Rs 594
  -----
  CUSTOMER DETAILS
  NAME: SUMIT SANJAY CHAVAN
  MOB: 9321434178

PARSING RULES:

- ORDER NO:
  Extract ORDER NO value.
  Strip any leading # and non-digit characters.

- PAYMENT:
  PAYMODE: COD -> COD
  PAYMODE: CASH-ON-DELIVERY -> COD
  PAYMODE: ONLINE -> Prepaid
  PAYMODE: PREPAID -> Prepaid

- DELIVERY DATE:
  Supports DD-MM-YYYY and MM-DD-YYYY.
  Examples:
  20-06-2026 -> 2026-06-20
  06-20-2026 -> 2026-06-20

  Always return deliveryDate in YYYY-MM-DD format.

  When both date components are <= 12,
  the format is ambiguous.
  Default to MM-DD-YYYY based on latest verified samples.

- DELIVERY TIME:
  Extract time after ETA: in HH:MM format.

- STATION:
  Extract full STATION value.

- TRAIN:
  Extract full TRAIN value.
  Example: 09562, OKHA BDTS SPL

- COACH:
  COACH and SEAT appear on the same line.
  Example: COACH: S2, SEAT: 1
  Combine as S2/1.

- ITEMS:
  Each item appears on its own line.
  Format: Item Name X quantity.
  Extract quantity after X or x.
  Multiple items must be extracted separately.

- PRICE:
  Individual item prices are not provided.
  Set each item price to 0.

- CUSTOMER:
  Extract NAME field.

- CONTACT:
  Extract MOB field.
  Return 10-digit mobile number.

- DELIVERY CHARGE:
  Extract DELIVERY CHARGE value.
  Strip Rs prefix.

- TOTAL:
  Extract NET TOTAL value.
  Strip Rs prefix.
  Use NET TOTAL as the order total.

IMPORTANT:
Preserve all item names and quantities.
Do not invent individual item prices.
Do not confuse email received date with delivery date.
Always normalize deliveryDate to YYYY-MM-DD.`;

module.exports = { matchers, type, rule, domConfig, };
