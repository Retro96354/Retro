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
 * DATE DETECTION (resolveDeliveryDate):
 * - First value  > 12 => DD-MM-YYYY   (clear)
 * - Second value > 12 => MM-DD-YYYY   (clear)
 * - Both values <= 12 => AMBIGUOUS. Resolved using the email RECEIVED date
 *   (ctx.receivedAt, passed from backend.js):
 *     1. Build both candidates (DD-MM and MM-DD).
 *     2. Keep candidates that fall within [received - 1 day, received + 10 days].
 *     3. Pick the one closest to the received date.
 *     4. Tie / no received date / nothing in window => DD-MM-YYYY.
 *
 * Example: DELIVERY: 07-12-2026, email received 07 Dec 2026
 *   DD-MM => 2026-12-07 (0 days from received)  <- chosen
 *   MM-DD => 2026-07-12 (~5 months away)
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

// =========================================================
// DATE HELPERS
// =========================================================

const DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

// Delivery is expected between (received - 1 day) and (received + 10 days)
const WINDOW_MIN_DAYS = -1;
const WINDOW_MAX_DAYS = 10;

function isValidYMD(y, m, d) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

// Received Date -> start of that day in IST (as UTC ms), for day-diff math
function istDayStart(date) {
  const t = date.getTime() + IST_OFFSET_MS;
  return Math.floor(t / DAY_MS) * DAY_MS;
}

/**
 * Returns { day, month } or null if the date is invalid.
 * receivedAt: Date object of when the email was received (optional).
 */
function resolveDeliveryDate(first, second, year, receivedAt) {
  const asDDMM = { day: first, month: second };
  const asMMDD = { day: second, month: first };

  // Clear cases
  if (first > 12) {
    return isValidYMD(year, second, first) ? asDDMM : null;
  }
  if (second > 12) {
    return isValidYMD(year, first, second) ? asMMDD : null;
  }

  // Ambiguous: both <= 12
  if (first === second) {
    return isValidYMD(year, second, first) ? asDDMM : null;
  }

  const candidates = [asDDMM, asMMDD].filter((c) =>
    isValidYMD(year, c.month, c.day)
  );
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];

  // No usable received date -> default DD-MM-YYYY
  if (!(receivedAt instanceof Date) || isNaN(receivedAt.getTime())) {
    return asDDMM;
  }

  const recv = istDayStart(receivedAt);

  const scored = candidates.map((c) => {
    const t = Date.UTC(year, c.month - 1, c.day);
    return { c, diffDays: Math.round((t - recv) / DAY_MS) };
  });

  const inWindow = scored.filter(
    (s) => s.diffDays >= WINDOW_MIN_DAYS && s.diffDays <= WINDOW_MAX_DAYS
  );
  const pool = inWindow.length ? inWindow : scored;

  // Closest to received date wins; tie => DD-MM
  pool.sort((a, b) => {
    const d = Math.abs(a.diffDays) - Math.abs(b.diffDays);
    if (d !== 0) return d;
    return a.c === asDDMM ? -1 : 1;
  });

  return pool[0].c;
}

// =========================================================
// DOM CONFIG
// =========================================================

const domConfig = {
  lineBased: true,

  lineBasedFields: {
    orderNo: {
      match: /^ORDER NO:\s*(.+)$/i,
      transform: (v) => v.replace(/\D/g, "") || v.trim(),
    },

    paymentType: {
      match: /^PAYMODE:\s*(.+)$/i,
      transform: (v) => {
        const u = v.trim().toUpperCase();

        if (
          u === "COD" ||
          u === "CASH-ON-DELIVERY" ||
          u === "CASH_ON_DELIVERY"
        ) {
          return "COD";
        }

        if (["PREPAID", "PRE-PAID", "ONLINE", "PAID"].includes(u)) {
          return "Prepaid";
        }

        return "COD";
      },
    },

    _deliveryRaw: {
      match: /^DELIVERY:\s*(.+)$/i,
      transform: (v) => v.trim(),
    },

    trainInfo: {
      match: /^TRAIN:\s*(.+)$/i,
      transform: (v) => v.trim() || null,
    },

    station: {
      match: /^STATION:\s*(.+)$/i,
      transform: (v) => v.trim() || null,
    },

    _coachRaw: {
      match: /^COACH:\s*(.+)$/i,
      transform: (v) => v.trim(),
    },

    customerName: {
      match: /^NAME:\s*(.+)$/i,
      transform: (v) => v.trim() || null,
    },

    contactNo: {
      match: /^MOB:\s*(.+)$/i,
      transform: (v) => {
        const digits = v.replace(/\D/g, "");

        if (digits.length === 12 && digits.startsWith("91")) {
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
      transform: (v) => parseFloat(v.replace(/[^\d.]/g, "")) || 0,
    },

    deliveryCharge: {
      match: /^DELIVERY CHARGE:\s*(.+)$/i,
      transform: (v) => parseFloat(v.replace(/[^\d.]/g, "")) || 0,
    },
  },

  lineBasedItems: {
    startMarker: "ITEM DETAILS",
    endMarker: /^DELIVERY CHARGE:/i,
    skipPattern: /^\*+$/,
    itemLineMatch: /^(.+?)\s*[xX]\s*(\d+)\s*$/,
  },

  // ctx = { receivedAt: Date }  (passed from backend.js -> parseLineBasedOrder)
  postProcess(order, ctx = {}) {
    // =====================================================
    // DELIVERY DATE PARSING
    // Supports DD-MM-YYYY and MM-DD-YYYY
    // Ambiguous dates resolved via email received date
    // Output always YYYY-MM-DD
    // =====================================================

    const raw = order._deliveryRaw || "";

    const m = raw.match(
      /(\d{1,2})-(\d{1,2})-(\d{4}),?\s*ETA:\s*(\d{1,2}:\d{2})/i
    );

    order.deliveryDate = null;
    order.deliveryTime = null;

    if (m) {
      const first = parseInt(m[1], 10);
      const second = parseInt(m[2], 10);
      const year = parseInt(m[3], 10);

      const r = resolveDeliveryDate(first, second, year, ctx.receivedAt);

      if (r) {
        // Always save as YYYY-MM-DD
        order.deliveryDate = `${year}-${String(r.month).padStart(2, "0")}-${String(r.day).padStart(2, "0")}`;

        // Normalize time to HH:MM
        order.deliveryTime = m[4].padStart(5, "0");
      }
    }

    delete order._deliveryRaw;

    // =====================================================
    // COACH + SEAT PARSING
    // Example: S4, SEAT: 37 -> S4/37
    // =====================================================

    const coachRaw = order._coachRaw || "";

    const cm = coachRaw.match(/^(.+?),\s*SEAT:\s*(\S+)/i);

    order.coach = cm ? `${cm[1].trim()}/${cm[2].trim()}` : coachRaw || null;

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
  The date in the DELIVERY line can be DD-MM-YYYY or MM-DD-YYYY.
  Examples:
  20-06-2026 -> 2026-06-20
  06-20-2026 -> 2026-06-20

  Always return deliveryDate in YYYY-MM-DD format.

  If the first number is greater than 12, it is DD-MM-YYYY.
  If the second number is greater than 12, it is MM-DD-YYYY.

  When both numbers are <= 12 the date is ambiguous.
  Build both possible dates (day-first and month-first) and choose the one
  that is closest to the EMAIL RECEIVED DATE given in the prompt.
  The delivery date is normally between 1 day before and 10 days after the
  email received date. If the received date is not available, use DD-MM-YYYY.

  Example: DELIVERY: 07-12-2026 and email received 2026-12-07
  -> 2026-12-07 (NOT 2026-07-12).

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
Do not use the email received date as the delivery date; use it only to
resolve an ambiguous day/month order.
Always normalize deliveryDate to YYYY-MM-DD.`;

module.exports = { matchers, type, rule, domConfig };
