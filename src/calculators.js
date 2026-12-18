'use strict';

/**
 * Public calculation logic for three free local-lead tools:
 *   1. Pay-per-lead economics (max payable price, break-even, sensitivity)
 *   2. Invalid-lead credit cap (20% of counted submissions, rounded up)
 *   3. UTM link naming and batch generation (one code per placement)
 *
 * These are pure functions: no network calls, no storage, no tracking,
 * and no personal data. They run entirely wherever the caller runs them
 * (in the live tools, that is the visitor's own browser).
 *
 * Nothing here predicts lead volume, close rates, or income. Every result
 * is arithmetic on numbers the user supplies.
 */

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

function requireNumber(value, name) {
  if (value === undefined || value === null ||
      (typeof value === 'string' && value.trim() === '')) {
    throw new TypeError(`${name} is required and must not be empty`);
  }
  const n = typeof value === 'string' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) {
    throw new TypeError(`${name} must be a finite number`);
  }
  return n;
}

function requirePercent(value, name) {
  const n = requireNumber(value, name);
  if (n < 0 || n > 100) {
    throw new RangeError(`${name} must be between 0 and 100 (percent)`);
  }
  return n;
}

function requireNonNegative(value, name) {
  const n = requireNumber(value, name);
  if (n < 0) {
    throw new RangeError(`${name} must not be negative`);
  }
  return n;
}

function requireCount(value, name, { allowZero = false } = {}) {
  const n = requireNumber(value, name);
  if (!Number.isInteger(n)) {
    throw new RangeError(`${name} must be a whole number`);
  }
  if (allowZero ? n < 0 : n <= 0) {
    throw new RangeError(
      allowZero ? `${name} must not be negative` : `${name} must be greater than 0`
    );
  }
  return n;
}

/** Round a money amount to cents, avoiding binary floating-point noise. */
function roundMoney(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

// ---------------------------------------------------------------------------
// 1. Pay-per-lead economics
// ---------------------------------------------------------------------------
//
// Definitions (all rates are percentages, 0-100):
//   contactRatePercent = contacted leads / all leads
//   closeRatePercent   = closed jobs / contacted leads
//   grossMarginPercent = gross profit / job value, before lead cost
//
//   grossProfitPerJob            = averageJobValue * grossMarginPercent / 100
//   expectedClosedJobsPerLead    = (contactRate/100) * (closeRate/100)
//   maxPayablePricePerLead       = grossProfitPerJob * expectedClosedJobsPerLead
//                                  (the break-even ceiling: paying exactly
//                                  this leaves zero expected gross profit
//                                  after lead cost, before any other costs)
//   costPerClosedJob             = pricePerLead / expectedClosedJobsPerLead
//                                  (null when no lead is expected to close)
//   breakEvenCloseRatePercent    = pricePerLead /
//                                    (grossProfitPerJob * contactRate/100) * 100
//                                  (null when it cannot be reached, e.g.
//                                  margin or contact rate is 0; a value over
//                                  100 means break-even is impossible at
//                                  this price)
//
// Expected closed jobs can be fractional. That is an expected value over
// many leads, not a promise that a fraction of a job will close.

function calculateLeadEconomics(input = {}) {
  const averageJobValue = requireNumber(input.averageJobValue, 'averageJobValue');
  if (averageJobValue <= 0) {
    throw new RangeError('averageJobValue must be greater than 0');
  }
  const grossMarginPercent = requirePercent(input.grossMarginPercent, 'grossMarginPercent');
  const contactRatePercent = requirePercent(input.contactRatePercent, 'contactRatePercent');
  const closeRatePercent = requirePercent(input.closeRatePercent, 'closeRatePercent');
  const pricePerLead = requireNonNegative(input.pricePerLead, 'pricePerLead');
  const leadCount = input.leadCount === undefined
    ? 1
    : requireCount(input.leadCount, 'leadCount');

  const grossProfitPerJob = averageJobValue * (grossMarginPercent / 100);
  const expectedClosedJobsPerLead =
    (contactRatePercent / 100) * (closeRatePercent / 100);
  const maxPayablePricePerLead = grossProfitPerJob * expectedClosedJobsPerLead;

  const expectedClosedJobs = expectedClosedJobsPerLead * leadCount;
  const totalLeadCost = pricePerLead * leadCount;
  const expectedGrossProfit = grossProfitPerJob * expectedClosedJobs;
  const expectedGrossProfitAfterLeadCost = expectedGrossProfit - totalLeadCost;

  const costPerClosedJob = expectedClosedJobsPerLead > 0
    ? pricePerLead / expectedClosedJobsPerLead
    : null;

  let breakEvenCloseRatePercent;
  if (pricePerLead === 0) {
    breakEvenCloseRatePercent = 0;
  } else if (grossProfitPerJob > 0 && contactRatePercent > 0) {
    breakEvenCloseRatePercent =
      (pricePerLead / (grossProfitPerJob * (contactRatePercent / 100))) * 100;
  } else {
    breakEvenCloseRatePercent = null; // unreachable at any close rate
  }

  return {
    inputs: {
      averageJobValue,
      grossMarginPercent,
      contactRatePercent,
      closeRatePercent,
      pricePerLead,
      leadCount,
    },
    grossProfitPerJob: roundMoney(grossProfitPerJob),
    expectedClosedJobsPerLead,
    expectedClosedJobs,
    maxPayablePricePerLead: roundMoney(maxPayablePricePerLead),
    totalLeadCost: roundMoney(totalLeadCost),
    costPerClosedJob: costPerClosedJob === null ? null : roundMoney(costPerClosedJob),
    breakEvenCloseRatePercent,
    breakEvenPossible:
      breakEvenCloseRatePercent !== null && breakEvenCloseRatePercent <= 100,
    expectedGrossProfit: roundMoney(expectedGrossProfit),
    expectedGrossProfitAfterLeadCost: roundMoney(expectedGrossProfitAfterLeadCost),
    priceIsAtOrBelowCeiling: pricePerLead <= maxPayablePricePerLead,
  };
}

/**
 * Sensitivity of the ceiling to the close rate: one row per close rate,
 * everything else held at the base inputs. Duplicate close rates are
 * de-duplicated, preserving first-seen order.
 */
function buildSensitivityTable(baseInput = {}, closeRatePercents) {
  if (!Array.isArray(closeRatePercents) || closeRatePercents.length === 0) {
    throw new TypeError('closeRatePercents must be a non-empty array');
  }
  const seen = new Set();
  const rows = [];
  for (const raw of closeRatePercents) {
    const closeRatePercent = requirePercent(raw, 'closeRatePercent');
    if (seen.has(closeRatePercent)) continue;
    seen.add(closeRatePercent);
    const r = calculateLeadEconomics({ ...baseInput, closeRatePercent, leadCount: 1 });
    rows.push({
      closeRatePercent,
      maxPayablePricePerLead: r.maxPayablePricePerLead,
      costPerClosedJob: r.costPerClosedJob,
      expectedGrossProfitAfterLeadCostPerLead: r.expectedGrossProfitAfterLeadCost,
    });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// 2. Invalid-lead credit cap
// ---------------------------------------------------------------------------
//
// Rule: in one billing cycle, standard invalid-lead credits are capped at
// 20% of counted submissions, rounded UP:
//
//   creditCap        = ceil(0.20 * countedSubmissions)
//   creditableClaims = min(invalidClaims, creditCap)
//   overCapClaims    = max(0, invalidClaims - creditCap)
//   billableLeads    = countedSubmissions - creditableClaims
//   amountDue        = billableLeads * pricePerLead
//
// Claims over the cap are NOT credited automatically; under the published
// rule they need redacted evidence plus written confirmation from both
// sides. TEST submissions are never counted: pass them separately as
// testSubmissions and they are excluded from every figure. Only counts
// are entered here — never a homeowner's name, phone, or address.

const INVALID_CREDIT_CAP_PERCENT = 20;

function invalidCreditCap(countedSubmissions) {
  const counted = requireCount(countedSubmissions, 'countedSubmissions', { allowZero: true });
  return Math.ceil((INVALID_CREDIT_CAP_PERCENT / 100) * counted);
}

function calculateInvalidLeadCap(input = {}) {
  const countedSubmissions = requireCount(
    input.countedSubmissions, 'countedSubmissions', { allowZero: true });
  const invalidClaims = requireCount(
    input.invalidClaims, 'invalidClaims', { allowZero: true });
  const testSubmissions = input.testSubmissions === undefined
    ? 0
    : requireCount(input.testSubmissions, 'testSubmissions', { allowZero: true });
  const pricePerLead = requireNonNegative(input.pricePerLead, 'pricePerLead');

  if (invalidClaims > countedSubmissions) {
    throw new RangeError('invalidClaims cannot exceed countedSubmissions');
  }

  const creditCap = invalidCreditCap(countedSubmissions);
  const creditableClaims = Math.min(invalidClaims, creditCap);
  const overCapClaims = Math.max(0, invalidClaims - creditCap);
  const billableLeads = countedSubmissions - creditableClaims;

  const grossAmount = countedSubmissions * pricePerLead;
  const creditAmount = creditableClaims * pricePerLead;
  const amountDue = billableLeads * pricePerLead;

  return {
    countedSubmissions,
    testSubmissionsExcluded: testSubmissions,
    invalidClaims,
    capPercent: INVALID_CREDIT_CAP_PERCENT,
    creditCap,
    creditableClaims,
    overCapClaims,
    overCapRequiresRedactedEvidenceAndWrittenConfirmation: overCapClaims > 0,
    billableLeads,
    pricePerLead,
    grossAmount: roundMoney(grossAmount),
    creditAmount: roundMoney(creditAmount),
    amountDue: roundMoney(amountDue),
  };
}

// ---------------------------------------------------------------------------
// 3. UTM naming and batch generation
// ---------------------------------------------------------------------------
//
// Naming rule for every UTM value: lowercase ASCII letters, digits, and
// single hyphens. Normalization trims, lowercases, and replaces every run
// of other characters (spaces, underscores, dots, punctuation) with one
// hyphen, then strips leading/trailing hyphens:
//   "Roswell Roofing_Video 1.5" -> "roswell-roofing-video-1-5"
// A value that normalizes to empty is rejected. Use ASCII codes; a value
// written only in non-ASCII characters normalizes to empty and is rejected.
//
// Batch rule (matching the live tool): one code per placement, appended to
// utm_campaign as "<campaign>-<code>", so a submission can be traced back to
// the exact video or placement. Blank codes are skipped and duplicates
// (after normalization) are removed, preserving first-seen order.

function normalizeUtmValue(value, name = 'utm value') {
  if (value === undefined || value === null ||
      (typeof value !== 'string' && typeof value !== 'number')) {
    throw new TypeError(`${name} is required and must be a string`);
  }
  const normalized = String(value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (normalized === '') {
    throw new RangeError(`${name} must contain at least one letter or digit`);
  }
  return normalized;
}

/** Channel presets for local short-video campaigns (source/medium pairs). */
const UTM_PRESETS = Object.freeze({
  tiktok: Object.freeze({ source: 'tiktok', medium: 'organic-social' }),
  instagram: Object.freeze({ source: 'instagram', medium: 'organic-social' }),
  youtubeShorts: Object.freeze({ source: 'youtube', medium: 'organic-social' }),
});

function buildUtmUrl(input = {}) {
  if (typeof input.baseUrl !== 'string' || input.baseUrl.trim() === '') {
    throw new TypeError('baseUrl is required');
  }
  let url;
  try {
    url = new URL(input.baseUrl.trim());
  } catch {
    throw new TypeError('baseUrl must be a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new RangeError('baseUrl must start with http:// or https://');
  }

  // Existing utm_* parameters are overwritten, never duplicated.
  url.searchParams.set('utm_source', normalizeUtmValue(input.source, 'source'));
  url.searchParams.set('utm_medium', normalizeUtmValue(input.medium, 'medium'));
  url.searchParams.set('utm_campaign', normalizeUtmValue(input.campaign, 'campaign'));
  if (input.term !== undefined && input.term !== null && String(input.term).trim() !== '') {
    url.searchParams.set('utm_term', normalizeUtmValue(input.term, 'term'));
  }
  if (input.content !== undefined && input.content !== null && String(input.content).trim() !== '') {
    url.searchParams.set('utm_content', normalizeUtmValue(input.content, 'content'));
  }
  return url.toString();
}

/**
 * Build one tracked link per placement code.
 * `codes` items are either strings or objects:
 *   { code, source?, medium?, campaign?, term? }
 * Per-item fields override the batch-level source/medium/campaign.
 * Returns [{ code, url }] with normalized codes, in input order.
 */
function buildUtmBatch(input = {}) {
  const { baseUrl, source, medium, campaign, codes } = input;
  if (!Array.isArray(codes) || codes.length === 0) {
    throw new TypeError('codes must be a non-empty array');
  }
  const seen = new Set();
  const rows = [];
  for (const item of codes) {
    const entry = typeof item === 'string' || typeof item === 'number'
      ? { code: item }
      : item;
    if (entry === null || typeof entry !== 'object') {
      throw new TypeError('each code must be a string or an object with a code field');
    }
    if (entry.code === undefined || entry.code === null ||
        String(entry.code).trim() === '') {
      continue; // blank lines are skipped, as in the live tool
    }
    const code = normalizeUtmValue(entry.code, 'code');
    if (seen.has(code)) continue; // duplicates removed, first-seen order kept
    seen.add(code);
    const baseCampaign = entry.campaign !== undefined ? entry.campaign : campaign;
    rows.push({
      code,
      url: buildUtmUrl({
        baseUrl,
        source: entry.source !== undefined ? entry.source : source,
        medium: entry.medium !== undefined ? entry.medium : medium,
        campaign: `${normalizeUtmValue(baseCampaign, 'campaign')}-${code}`,
        term: entry.term,
        content: entry.content,
      }),
    });
  }
  if (rows.length === 0) {
    throw new RangeError('codes must contain at least one non-blank code');
  }
  return rows;
}

/** Serialize batch rows to CSV (header: code,url) with standard quoting. */
function utmBatchToCsv(rows) {
  if (!Array.isArray(rows)) {
    throw new TypeError('rows must be an array');
  }
  const escape = (field) => {
    const s = String(field);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = ['code,url'];
  for (const row of rows) {
    lines.push(`${escape(row.code)},${escape(row.url)}`);
  }
  return lines.join('\n') + '\n';
}

module.exports = {
  calculateLeadEconomics,
  buildSensitivityTable,
  INVALID_CREDIT_CAP_PERCENT,
  invalidCreditCap,
  calculateInvalidLeadCap,
  normalizeUtmValue,
  UTM_PRESETS,
  buildUtmUrl,
  buildUtmBatch,
  utmBatchToCsv,
};
