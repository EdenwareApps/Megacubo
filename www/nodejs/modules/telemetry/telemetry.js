// Anonymous, aggregated, opt-out telemetry for Megacubo.
//
// Design constraints (do not weaken without a new privacy review):
// - No installation id, session id, journey id, account, license key, list,
//   channel, URL, search term or any other identifier is ever collected.
// - Events and properties are allowlisted. Anything else is REJECTED as a
//   whole (never silently stripped-and-sent), so a caller bug cannot leak
//   a field this module was not reviewed for.
// - Counts are aggregated in memory only, keyed by (event, coarse
//   properties). Nothing is persisted to disk besides the opt-out flag
//   itself, which lives in the normal app config (`telemetry-opt-out`).
// - Transport is OFF by default and stays off until BOTH an anonymous
//   endpoint is configured (env/build) AND the transport flag is
//   explicitly enabled. The current Edenware telemetry SDK/server require
//   consent=GRANTED plus persistent installation/session UUIDs, which is
//   incompatible with this anonymous protocol, so this module deliberately
//   does not use that SDK and sends nothing until a server endpoint that
//   accepts aggregate counts without identifiers exists.
//
// This module has no imports on purpose: dependencies (config, fetch,
// version/platform/locale) are injected by main.mjs, which keeps it
// unit-testable and out of the Premium bundle (Premium only touches
// `global.telemetry` if present).

export const TELEMETRY_OPT_OUT_KEY = 'telemetry-opt-out';

export const ALLOWED_EVENTS = Object.freeze([
    'app_open',
    'feature_used',
    'paywall_view',
    'purchase_clicked',
    'purchase_completed',
    'session_summary',
    'feature_error'
]);

export const ALLOWED_PROPERTIES = Object.freeze([
    'app_version',
    'platform',
    'locale',
    'feature',
    'error_code',
    'product_id',
    'currency',
    'price',
    'duration_seconds',
    'campaign_id',
    'variant'
]);

const EVENT_SET = new Set(ALLOWED_EVENTS);
const PROPERTY_SET = new Set(ALLOWED_PROPERTIES);
const PLATFORMS = new Set(['win32', 'darwin', 'linux', 'android', 'ios', 'freebsd', 'openbsd', 'sunos', 'aix']);

// Coarse slugs only: lowercase words joined by '-' or '_'. This rejects
// URLs, e-mails, keys, paths, free text and anything with punctuation
// that could smuggle an identifier through an allowed property.
const SLUG_RE = /^[a-z][a-z0-9_-]{0,47}$/;
const VARIANT_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const LOCALE_RE = /^[a-z]{2,3}(-[a-z]{2,4})?$/;
const VERSION_RE = /^\d+\.\d+\.\d+([-.][a-z0-9]+)?$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
// Belt and braces: even inside an allowed property, these shapes are
// treated as identifiers/PII and reject the whole event.
const SUSPICIOUS_RE = /(https?:|www\.|@|\/|\\)/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// duration_seconds is bucketed to the lower bound of a coarse range so
// an exact session length can never fingerprint a user.
const DURATION_BUCKETS = [0, 10, 30, 60, 300, 900, 1800, 3600, 7200];

export function bucketDurationSeconds(value) {
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    let bucket = 0;
    for (const bound of DURATION_BUCKETS) {
        if (seconds >= bound) bucket = bound;
    }
    return bucket;
}

function sanitizeProperty(key, value) {
    switch (key) {
        case 'app_version': {
            const v = String(value).trim().toLowerCase();
            return VERSION_RE.test(v) ? v : null;
        }
        case 'platform': {
            const v = String(value).trim().toLowerCase();
            return PLATFORMS.has(v) ? v : null;
        }
        case 'locale': {
            const v = String(value).trim().toLowerCase().replace('_', '-');
            return LOCALE_RE.test(v) ? v : null;
        }
        case 'feature':
        case 'error_code':
        case 'product_id':
        case 'campaign_id': {
            const v = String(value).trim().toLowerCase();
            if (!SLUG_RE.test(v) || SUSPICIOUS_RE.test(v) || UUID_RE.test(v)) return null;
            return v;
        }
        case 'variant': {
            // Variant names are coarse buckets (e.g. an A/B arm), never a
            // per-user assignment id.
            const v = String(value).trim().toLowerCase();
            if (!VARIANT_RE.test(v) || SUSPICIOUS_RE.test(v) || UUID_RE.test(v)) return null;
            return v;
        }
        case 'currency': {
            const v = String(value).trim().toUpperCase();
            return CURRENCY_RE.test(v) ? v : null;
        }
        case 'price': {
            const v = Number(value);
            if (!Number.isFinite(v) || v < 0 || v > 100000) return null;
            return Math.round(v * 100) / 100;
        }
        case 'duration_seconds':
            return bucketDurationSeconds(value);
        default:
            return null;
    }
}

/**
 * Validates one event against the allowlists.
 * Returns { event, properties } with sanitized/bucketed properties, or
 * null when the event must be rejected (unknown event, unknown property,
 * or a value that looks like PII / a URL / a token / a key / an id).
 * null/undefined property values are treated as absent.
 */
export function sanitizeTelemetryEvent(event, properties = {}) {
    if (typeof event !== 'string' || !EVENT_SET.has(event)) return null;
    if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return null;
    const clean = {};
    for (const [key, value] of Object.entries(properties)) {
        if (value === null || typeof value === 'undefined') continue;
        if (!PROPERTY_SET.has(key)) return null;
        if (typeof value === 'object' || typeof value === 'function') return null;
        const sanitized = sanitizeProperty(key, value);
        if (sanitized === null) return null;
        clean[key] = sanitized;
    }
    return { event, properties: clean };
}

/**
 * Transport configuration from the environment. Both pieces are required
 * before anything can be sent: an endpoint AND the explicit enable flag.
 * An endpoint alone never turns transport on.
 */
export function telemetryTransportFromEnv(env = {}) {
    const source = env && typeof env === 'object' ? env : {};
    const flag = String(source.MEGACUBO_TELEMETRY_ENABLED || '').trim().toLowerCase();
    return {
        enabled: flag === '1' || flag === 'true',
        endpoint: String(source.MEGACUBO_TELEMETRY_ENDPOINT || '').trim()
    };
}

function isAllowedEndpoint(endpoint) {
    let parsed;
    try {
        parsed = new URL(endpoint);
    } catch {
        return false;
    }
    if (parsed.protocol === 'https:') return true;
    // Plain HTTP only for a local development endpoint.
    return parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname);
}

export class AnonymousTelemetry {
    /**
     * @param {object} [opts]
     * @param {object} [opts.config] app config with get/set/on (opt-out flag)
     * @param {boolean} [opts.enabled] transport flag; default false (off)
     * @param {string} [opts.endpoint] anonymous aggregate endpoint
     * @param {Function} [opts.fetchImpl] fetch implementation (tests)
     * @param {string} [opts.appVersion]
     * @param {string} [opts.platform]
     * @param {string|Function} [opts.locale] value or getter
     * @param {number} [opts.maxBuckets] distinct aggregate buckets kept
     */
    constructor(opts = {}) {
        this.config = opts.config || null;
        this.enabled = opts.enabled === true;
        this.endpoint = typeof opts.endpoint === 'string' ? opts.endpoint.trim() : '';
        this.fetchImpl = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : null;
        this.appVersion = opts.appVersion;
        this.platform = opts.platform;
        this.locale = opts.locale;
        this.maxBuckets = Number.isInteger(opts.maxBuckets) && opts.maxBuckets > 0 ? opts.maxBuckets : 200;
        this._counts = new Map();
        this._optOut = this.config ? this.config.get(TELEMETRY_OPT_OUT_KEY) === true : false;
        if (this.config && typeof this.config.on === 'function') {
            this.config.on('change', keys => {
                if (Array.isArray(keys) && keys.includes(TELEMETRY_OPT_OUT_KEY)) {
                    this._optOut = this.config.get(TELEMETRY_OPT_OUT_KEY) === true;
                    if (this._optOut) this.clear();
                }
            });
        }
    }

    isOptedOut() {
        if (this.config) return this.config.get(TELEMETRY_OPT_OUT_KEY) === true;
        return this._optOut === true;
    }

    /**
     * Persists the opt-out choice through the app config. Turning
     * telemetry off immediately drops every counter/queued aggregate.
     */
    setOptOut(optOut) {
        const value = optOut === true;
        this._optOut = value;
        if (value) this.clear();
        if (this.config && typeof this.config.set === 'function') {
            this.config.set(TELEMETRY_OPT_OUT_KEY, value);
        }
        if (value) this.clear();
        return value;
    }

    clear() {
        this._counts.clear();
    }

    get size() {
        return this._counts.size;
    }

    _defaults() {
        const defaults = {};
        if (typeof this.appVersion !== 'undefined') defaults.app_version = this.appVersion;
        if (typeof this.platform !== 'undefined') defaults.platform = this.platform;
        const locale = typeof this.locale === 'function' ? this.locale() : this.locale;
        if (typeof locale !== 'undefined' && locale !== null && locale !== '') defaults.locale = locale;
        return defaults;
    }

    /**
     * Records one aggregated count. Returns true when counted, false when
     * opted out, rejected by the allowlist, or the bucket cap is full.
     * Never throws: telemetry must not break the app.
     */
    track(event, properties = {}) {
        try {
            if (this.isOptedOut()) return false;
            const merged = { ...this._defaults(), ...(properties || {}) };
            const clean = sanitizeTelemetryEvent(event, merged);
            if (!clean) return false;
            const key = JSON.stringify([clean.event, Object.keys(clean.properties).sort().map(k => [k, clean.properties[k]])]);
            const existing = this._counts.get(key);
            if (existing) {
                existing.count += 1;
                return true;
            }
            if (this._counts.size >= this.maxBuckets) return false;
            this._counts.set(key, { event: clean.event, properties: clean.properties, count: 1 });
            return true;
        } catch {
            return false;
        }
    }

    appOpen(properties) { return this.track('app_open', properties); }
    featureUsed(feature, properties = {}) { return this.track('feature_used', { ...properties, feature }); }
    paywallView(properties) { return this.track('paywall_view', properties); }
    purchaseClicked(properties) { return this.track('purchase_clicked', properties); }
    purchaseCompleted(properties) { return this.track('purchase_completed', properties); }
    sessionSummary(durationSeconds, properties = {}) {
        return this.track('session_summary', { ...properties, duration_seconds: durationSeconds });
    }
    featureError(feature, errorCode, properties = {}) {
        return this.track('feature_error', { ...properties, feature, error_code: errorCode });
    }

    /**
     * Aggregate payload: counts only. No identifiers, no timestamps.
     */
    snapshot() {
        return {
            schema: 1,
            app: 'megacubo',
            counts: [...this._counts.values()].map(entry => ({
                event: entry.event,
                properties: { ...entry.properties },
                count: entry.count
            }))
        };
    }

    /**
     * Sends the aggregate snapshot IF transport was explicitly enabled
     * and an anonymous endpoint is configured. Otherwise this is a no-op
     * and counts stay in memory (bounded) until the process ends.
     * Returns { sent, reason?, status? } and never throws.
     */
    async flush() {
        if (this.isOptedOut()) {
            this.clear();
            return { sent: false, reason: 'opt-out' };
        }
        if (!this.enabled || !this.endpoint) {
            return { sent: false, reason: 'transport-disabled' };
        }
        if (!isAllowedEndpoint(this.endpoint)) {
            return { sent: false, reason: 'invalid-endpoint' };
        }
        if (!this._counts.size) return { sent: false, reason: 'empty' };
        const fetchImpl = this.fetchImpl || (typeof fetch === 'function' ? fetch : null);
        if (!fetchImpl) return { sent: false, reason: 'no-fetch' };
        const payload = this.snapshot();
        const sentCounts = new Map([...this._counts.entries()].map(([k, v]) => [k, v.count]));
        try {
            const response = await fetchImpl(this.endpoint, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const status = response && typeof response.status === 'number' ? response.status : 0;
            const ok = response ? (typeof response.ok === 'boolean' ? response.ok : status >= 200 && status < 300) : false;
            if (!ok) return { sent: false, reason: 'http-error', status };
            // Subtract only what was sent; counts recorded while the
            // request was in flight are kept for the next flush.
            for (const [key, count] of sentCounts) {
                const entry = this._counts.get(key);
                if (!entry) continue;
                entry.count -= count;
                if (entry.count <= 0) this._counts.delete(key);
            }
            return { sent: true, status };
        } catch {
            return { sent: false, reason: 'network-error' };
        }
    }
}

export function createTelemetry(opts = {}) {
    return new AnonymousTelemetry(opts);
}

export default AnonymousTelemetry;
