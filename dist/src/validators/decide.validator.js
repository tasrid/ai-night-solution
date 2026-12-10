"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DecideValidationError = void 0;
exports.validateEventPayloadStructure = validateEventPayloadStructure;
exports.validateSessionAndAccounts = validateSessionAndAccounts;
const types_1 = require("../modules/rules/types");
const time_1 = require("../utils/time");
class DecideValidationError extends Error {
    httpStatus = 400;
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
        this.name = 'DecideValidationError';
    }
}
exports.DecideValidationError = DecideValidationError;
const VALID_EVENT_TYPE_SET = new Set(types_1.OFFICIAL_EVENT_TYPES);
const VALID_RAILS = new Set(['NPSB', 'BEFTN', 'RTGS', 'INTERNAL']);
const VALID_SEGMENTS = new Set([
    'STUDENT',
    'SALARIED',
    'BUSINESS',
    'ELDERLY',
    'EXPAT_FAMILY',
    'GENERAL',
]);
const VALID_AGE_BANDS = new Set(['18-25', '26-35', '36-45', '46-59', '60+']);
const VALID_ENTRY_MODES = new Set(['ONLINE', 'POS']);
const VALID_VERDICTS = new Set(['FRAUD', 'LEGIT']);
const VALID_DECISIONS = new Set(['APPROVE', 'HOLD', 'DECLINE']);
const VALID_REASONS = new Set([
    'ACCOUNT_TAKEOVER',
    'MULE_ACTIVITY',
    'SOCIAL_ENGINEERING_SCAM',
    'CARD_TESTING',
    'DORMANT_REACTIVATION',
    'NONE',
]);
function isPlainObject(val) {
    return typeof val === 'object' && val !== null && !Array.isArray(val);
}
function isPositiveInt(val) {
    return typeof val === 'number' && Number.isInteger(val) && Number.isSafeInteger(val) && val > 0;
}
function isNonNegativeInt(val) {
    return typeof val === 'number' && Number.isInteger(val) && Number.isSafeInteger(val) && val >= 0;
}
function isInt(val) {
    return typeof val === 'number' && Number.isInteger(val) && Number.isSafeInteger(val);
}
function isNonEmptyString(val) {
    return typeof val === 'string' && val.trim().length > 0;
}
function requirePresent(obj, key) {
    if (!(key in obj) || obj[key] === undefined || obj[key] === null) {
        throw new DecideValidationError('MISSING_FIELD', `Missing or null required field: ${key}`);
    }
    return obj[key];
}
function validateCustomerBlock(raw) {
    if (!isPlainObject(raw)) {
        throw new DecideValidationError('INVALID_FIELD', 'customer must be an object');
    }
    if (!isNonEmptyString(requirePresent(raw, 'id'))) {
        throw new DecideValidationError('INVALID_FIELD', 'customer.id must be a non-empty string');
    }
    const segment = requirePresent(raw, 'segment');
    if (typeof segment !== 'string' || !VALID_SEGMENTS.has(segment)) {
        throw new DecideValidationError('INVALID_FIELD', 'customer.segment is invalid');
    }
    const ageBand = requirePresent(raw, 'age_band');
    if (typeof ageBand !== 'string' || !VALID_AGE_BANDS.has(ageBand)) {
        throw new DecideValidationError('INVALID_FIELD', 'customer.age_band is invalid');
    }
    if (!isNonNegativeInt(requirePresent(raw, 'account_age_days'))) {
        throw new DecideValidationError('INVALID_FIELD', 'customer.account_age_days must be non-negative integer');
    }
    if (!isNonNegativeInt(requirePresent(raw, 'last_active_days'))) {
        throw new DecideValidationError('INVALID_FIELD', 'customer.last_active_days must be non-negative integer');
    }
    if (!isNonNegativeInt(requirePresent(raw, 'avg_monthly_out'))) {
        throw new DecideValidationError('INVALID_FIELD', 'customer.avg_monthly_out must be non-negative integer');
    }
    if (!isNonEmptyString(requirePresent(raw, 'home_geo'))) {
        throw new DecideValidationError('INVALID_FIELD', 'customer.home_geo must be a non-empty string');
    }
}
function validateCounterpartyBlock(raw) {
    if (!isPlainObject(raw)) {
        throw new DecideValidationError('INVALID_FIELD', 'counterparty must be an object');
    }
    const accountId = requirePresent(raw, 'account_id');
    if (!isNonEmptyString(accountId)) {
        throw new DecideValidationError('INVALID_FIELD', 'counterparty.account_id must be a non-empty string');
    }
    if (!isNonEmptyString(requirePresent(raw, 'bank'))) {
        throw new DecideValidationError('INVALID_FIELD', 'counterparty.bank must be a non-empty string');
    }
    if (!isNonEmptyString(requirePresent(raw, 'name'))) {
        throw new DecideValidationError('INVALID_FIELD', 'counterparty.name must be a non-empty string');
    }
    if (!('first_seen' in raw) || raw.first_seen === undefined) {
        throw new DecideValidationError('MISSING_FIELD', 'counterparty.first_seen key is required');
    }
    if (raw.first_seen !== null) {
        if (typeof raw.first_seen !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.first_seen)) {
            throw new DecideValidationError('INVALID_FIELD', 'counterparty.first_seen must be YYYY-MM-DD or null');
        }
    }
    return { accountId };
}
function validateBeneficiaryBlock(raw) {
    if (!isPlainObject(raw)) {
        throw new DecideValidationError('INVALID_FIELD', 'beneficiary must be an object');
    }
    if (!isNonEmptyString(requirePresent(raw, 'account_id'))) {
        throw new DecideValidationError('INVALID_FIELD', 'beneficiary.account_id must be a non-empty string');
    }
    if (!isNonEmptyString(requirePresent(raw, 'bank'))) {
        throw new DecideValidationError('INVALID_FIELD', 'beneficiary.bank must be a non-empty string');
    }
    if (!isNonEmptyString(requirePresent(raw, 'name'))) {
        throw new DecideValidationError('INVALID_FIELD', 'beneficiary.name must be a non-empty string');
    }
}
function validateMerchantBlock(raw) {
    if (!isPlainObject(raw)) {
        throw new DecideValidationError('INVALID_FIELD', 'merchant must be an object');
    }
    if (!isNonEmptyString(requirePresent(raw, 'id'))) {
        throw new DecideValidationError('INVALID_FIELD', 'merchant.id must be a non-empty string');
    }
    if (!isNonEmptyString(requirePresent(raw, 'category'))) {
        throw new DecideValidationError('INVALID_FIELD', 'merchant.category must be a non-empty string');
    }
    if (!isNonEmptyString(requirePresent(raw, 'country'))) {
        throw new DecideValidationError('INVALID_FIELD', 'merchant.country must be a non-empty string');
    }
}
function validateRulesetObject(raw) {
    if (!isPlainObject(raw)) {
        throw new DecideValidationError('INVALID_FIELD', 'rules must be an object');
    }
    if (!isNonEmptyString(requirePresent(raw, 'version'))) {
        throw new DecideValidationError('INVALID_FIELD', 'rules.version must be a non-empty string');
    }
    const def = requirePresent(raw, 'default');
    if (!isPlainObject(def)) {
        throw new DecideValidationError('INVALID_FIELD', 'rules.default must be an object');
    }
    const defDecision = requirePresent(def, 'decision');
    if (typeof defDecision !== 'string' || !VALID_DECISIONS.has(defDecision)) {
        throw new DecideValidationError('INVALID_FIELD', 'rules.default.decision is invalid');
    }
    const defReason = requirePresent(def, 'reason');
    if (typeof defReason !== 'string' || !VALID_REASONS.has(defReason)) {
        throw new DecideValidationError('INVALID_FIELD', 'rules.default.reason is invalid');
    }
    const rulesArr = requirePresent(raw, 'rules');
    if (!Array.isArray(rulesArr)) {
        throw new DecideValidationError('INVALID_FIELD', 'rules.rules must be an array');
    }
    for (const r of rulesArr) {
        if (!isPlainObject(r)) {
            throw new DecideValidationError('INVALID_FIELD', 'each rule must be an object');
        }
        if (!isNonEmptyString(requirePresent(r, 'id'))) {
            throw new DecideValidationError('INVALID_FIELD', 'rule.id must be a non-empty string');
        }
        if (!isInt(requirePresent(r, 'priority'))) {
            throw new DecideValidationError('INVALID_FIELD', 'rule.priority must be an integer');
        }
        if (typeof requirePresent(r, 'enabled') !== 'boolean') {
            throw new DecideValidationError('INVALID_FIELD', 'rule.enabled must be a boolean');
        }
        if (typeof requirePresent(r, 'text') !== 'string') {
            throw new DecideValidationError('INVALID_FIELD', 'rule.text must be a string');
        }
    }
}
function validateSessionConfig(raw) {
    if (!isPlainObject(raw)) {
        throw new DecideValidationError('INVALID_FIELD', 'config must be an object');
    }
    if (!(0, time_1.isValidDhakaTimestamp)(requirePresent(raw, 'night_start'))) {
        throw new DecideValidationError('INVALID_FIELD', 'config.night_start must be a valid Dhaka timestamp');
    }
    if (!(0, time_1.isValidDhakaTimestamp)(requirePresent(raw, 'night_end'))) {
        throw new DecideValidationError('INVALID_FIELD', 'config.night_end must be a valid Dhaka timestamp');
    }
    if (!isNonNegativeInt(requirePresent(raw, 'hold_capacity_per_hour'))) {
        throw new DecideValidationError('INVALID_FIELD', 'config.hold_capacity_per_hour must be non-negative integer');
    }
    if (!isNonNegativeInt(requirePresent(raw, 'gap_timeout_ms'))) {
        throw new DecideValidationError('INVALID_FIELD', 'config.gap_timeout_ms must be non-negative integer');
    }
    const accounts = requirePresent(raw, 'accounts');
    if (!Array.isArray(accounts)) {
        throw new DecideValidationError('INVALID_FIELD', 'config.accounts must be an array');
    }
    for (const acc of accounts) {
        if (!isPlainObject(acc)) {
            throw new DecideValidationError('INVALID_FIELD', 'account entry must be an object');
        }
        if (!isNonEmptyString(requirePresent(acc, 'account_id'))) {
            throw new DecideValidationError('INVALID_FIELD', 'account.account_id must be a non-empty string');
        }
        if (!isNonEmptyString(requirePresent(acc, 'customer_id'))) {
            throw new DecideValidationError('INVALID_FIELD', 'account.customer_id must be a non-empty string');
        }
        if (!isNonNegativeInt(requirePresent(acc, 'balance'))) {
            throw new DecideValidationError('INVALID_FIELD', 'account.balance must be a non-negative integer');
        }
    }
    validateRulesetObject(requirePresent(raw, 'rules'));
}
function validateOptionalMemo(obj) {
    if ('memo' in obj && obj.memo !== undefined && obj.memo !== null) {
        if (typeof obj.memo !== 'string') {
            throw new DecideValidationError('INVALID_FIELD', 'memo must be a string or null');
        }
    }
}
function validateEventPayloadStructure(rawBody) {
    if (!isPlainObject(rawBody)) {
        throw new DecideValidationError('MALFORMED_JSON', 'Request body must be a JSON object');
    }
    const sessionId = requirePresent(rawBody, 'session_id');
    if (!isNonEmptyString(sessionId)) {
        throw new DecideValidationError('INVALID_FIELD', 'session_id must be a non-empty string');
    }
    const seq = requirePresent(rawBody, 'seq');
    if (!isPositiveInt(seq)) {
        throw new DecideValidationError('INVALID_FIELD', 'seq must be a positive integer');
    }
    const type = requirePresent(rawBody, 'type');
    if (typeof type !== 'string' || type.trim().length === 0) {
        throw new DecideValidationError('INVALID_FIELD', 'type must be a non-empty string');
    }
    if (!VALID_EVENT_TYPE_SET.has(type)) {
        throw new DecideValidationError('UNKNOWN_TYPE', `Unknown event type: ${type}`);
    }
    if (!(0, time_1.isValidDhakaTimestamp)(requirePresent(rawBody, 'ts'))) {
        throw new DecideValidationError('INVALID_FIELD', 'ts must be a valid YYYY-MM-DDTHH:MM:SS+06:00 timestamp');
    }
    if (!(0, time_1.isValidDhakaTimestamp)(requirePresent(rawBody, 'received_at'))) {
        throw new DecideValidationError('INVALID_FIELD', 'received_at must be a valid YYYY-MM-DDTHH:MM:SS+06:00 timestamp');
    }
    switch (type) {
        case 'SESSION_START':
            validateSessionConfig(requirePresent(rawBody, 'config'));
            break;
        case 'SESSION_END':
            break;
        case 'RULES_UPDATE':
            validateRulesetObject(requirePresent(rawBody, 'rules'));
            break;
        case 'ANALYST_VERDICT': {
            if (!isPositiveInt(requirePresent(rawBody, 'ref_seq'))) {
                throw new DecideValidationError('INVALID_FIELD', 'ref_seq must be a positive integer');
            }
            const verdict = requirePresent(rawBody, 'verdict');
            if (typeof verdict !== 'string' || !VALID_VERDICTS.has(verdict)) {
                throw new DecideValidationError('INVALID_FIELD', 'verdict must be FRAUD or LEGIT');
            }
            break;
        }
        case 'BENEFICIARY_ADD':
            validateCustomerBlock(requirePresent(rawBody, 'customer'));
            validateBeneficiaryBlock(requirePresent(rawBody, 'beneficiary'));
            break;
        case 'BILL_PAY':
            validateCustomerBlock(requirePresent(rawBody, 'customer'));
            if (!isNonEmptyString(requirePresent(rawBody, 'account_id'))) {
                throw new DecideValidationError('INVALID_FIELD', 'account_id must be a non-empty string');
            }
            if (!isPositiveInt(requirePresent(rawBody, 'amount'))) {
                throw new DecideValidationError('INVALID_FIELD', 'amount must be a positive integer');
            }
            if (!isNonEmptyString(requirePresent(rawBody, 'biller_category'))) {
                throw new DecideValidationError('INVALID_FIELD', 'biller_category must be a non-empty string');
            }
            break;
        case 'CARD_TXN': {
            validateCustomerBlock(requirePresent(rawBody, 'customer'));
            if (!isNonEmptyString(requirePresent(rawBody, 'account_id'))) {
                throw new DecideValidationError('INVALID_FIELD', 'account_id must be a non-empty string');
            }
            if (!isPositiveInt(requirePresent(rawBody, 'amount'))) {
                throw new DecideValidationError('INVALID_FIELD', 'amount must be a positive integer');
            }
            if (!isNonEmptyString(requirePresent(rawBody, 'card_id'))) {
                throw new DecideValidationError('INVALID_FIELD', 'card_id must be a non-empty string');
            }
            validateMerchantBlock(requirePresent(rawBody, 'merchant'));
            const entryMode = requirePresent(rawBody, 'entry_mode');
            if (typeof entryMode !== 'string' || !VALID_ENTRY_MODES.has(entryMode)) {
                throw new DecideValidationError('INVALID_FIELD', 'entry_mode must be ONLINE or POS');
            }
            break;
        }
        case 'DEVICE_CHANGE':
            validateCustomerBlock(requirePresent(rawBody, 'customer'));
            if (!isNonEmptyString(requirePresent(rawBody, 'old_device_id'))) {
                throw new DecideValidationError('INVALID_FIELD', 'old_device_id must be a non-empty string');
            }
            if (!isNonEmptyString(requirePresent(rawBody, 'new_device_id'))) {
                throw new DecideValidationError('INVALID_FIELD', 'new_device_id must be a non-empty string');
            }
            break;
        case 'LOGIN':
            validateCustomerBlock(requirePresent(rawBody, 'customer'));
            if (!isNonEmptyString(requirePresent(rawBody, 'device_id'))) {
                throw new DecideValidationError('INVALID_FIELD', 'device_id must be a non-empty string');
            }
            if (!isNonEmptyString(requirePresent(rawBody, 'geo'))) {
                throw new DecideValidationError('INVALID_FIELD', 'geo must be a non-empty string');
            }
            if (typeof requirePresent(rawBody, 'success') !== 'boolean') {
                throw new DecideValidationError('INVALID_FIELD', 'success must be a boolean');
            }
            break;
        case 'MFS_CASHOUT':
            validateCustomerBlock(requirePresent(rawBody, 'customer'));
            if (!isNonEmptyString(requirePresent(rawBody, 'account_id'))) {
                throw new DecideValidationError('INVALID_FIELD', 'account_id must be a non-empty string');
            }
            if (!isPositiveInt(requirePresent(rawBody, 'amount'))) {
                throw new DecideValidationError('INVALID_FIELD', 'amount must be a positive integer');
            }
            if (!isNonEmptyString(requirePresent(rawBody, 'agent_id'))) {
                throw new DecideValidationError('INVALID_FIELD', 'agent_id must be a non-empty string');
            }
            if (!isNonEmptyString(requirePresent(rawBody, 'geo'))) {
                throw new DecideValidationError('INVALID_FIELD', 'geo must be a non-empty string');
            }
            validateOptionalMemo(rawBody);
            break;
        case 'PASSWORD_RESET':
            validateCustomerBlock(requirePresent(rawBody, 'customer'));
            if (!isNonEmptyString(requirePresent(rawBody, 'device_id'))) {
                throw new DecideValidationError('INVALID_FIELD', 'device_id must be a non-empty string');
            }
            if (!isNonEmptyString(requirePresent(rawBody, 'method'))) {
                throw new DecideValidationError('INVALID_FIELD', 'method must be a non-empty string');
            }
            break;
        case 'REMITTANCE_IN':
            validateCustomerBlock(requirePresent(rawBody, 'customer'));
            if (!isNonEmptyString(requirePresent(rawBody, 'account_id'))) {
                throw new DecideValidationError('INVALID_FIELD', 'account_id must be a non-empty string');
            }
            if (!isPositiveInt(requirePresent(rawBody, 'amount'))) {
                throw new DecideValidationError('INVALID_FIELD', 'amount must be a positive integer');
            }
            if (!isNonEmptyString(requirePresent(rawBody, 'source_country'))) {
                throw new DecideValidationError('INVALID_FIELD', 'source_country must be a non-empty string');
            }
            break;
        case 'SALARY_CREDIT':
            validateCustomerBlock(requirePresent(rawBody, 'customer'));
            if (!isNonEmptyString(requirePresent(rawBody, 'account_id'))) {
                throw new DecideValidationError('INVALID_FIELD', 'account_id must be a non-empty string');
            }
            if (!isPositiveInt(requirePresent(rawBody, 'amount'))) {
                throw new DecideValidationError('INVALID_FIELD', 'amount must be a positive integer');
            }
            if (!isNonEmptyString(requirePresent(rawBody, 'source'))) {
                throw new DecideValidationError('INVALID_FIELD', 'source must be a non-empty string');
            }
            break;
        case 'SIM_SWAP':
            validateCustomerBlock(requirePresent(rawBody, 'customer'));
            break;
        case 'TRANSFER': {
            validateCustomerBlock(requirePresent(rawBody, 'customer'));
            if (!isNonEmptyString(requirePresent(rawBody, 'account_id'))) {
                throw new DecideValidationError('INVALID_FIELD', 'account_id must be a non-empty string');
            }
            if (!isPositiveInt(requirePresent(rawBody, 'amount'))) {
                throw new DecideValidationError('INVALID_FIELD', 'amount must be a positive integer');
            }
            const rail = requirePresent(rawBody, 'rail');
            if (typeof rail !== 'string' || !VALID_RAILS.has(rail)) {
                throw new DecideValidationError('INVALID_FIELD', 'rail must be NPSB, BEFTN, RTGS, or INTERNAL');
            }
            if (!isNonEmptyString(requirePresent(rawBody, 'device_id'))) {
                throw new DecideValidationError('INVALID_FIELD', 'device_id must be a non-empty string');
            }
            if (!isNonEmptyString(requirePresent(rawBody, 'geo'))) {
                throw new DecideValidationError('INVALID_FIELD', 'geo must be a non-empty string');
            }
            validateCounterpartyBlock(requirePresent(rawBody, 'counterparty'));
            validateOptionalMemo(rawBody);
            break;
        }
        default:
            throw new DecideValidationError('UNKNOWN_TYPE', `Unknown event type: ${type}`);
    }
    return rawBody;
}
async function validateSessionAndAccounts(tx, event) {
    const eventType = String(event.type ?? '');
    if (eventType === 'SESSION_START') {
        return;
    }
    const sessionId = String(event.session_id ?? '');
    const session = await tx.session.findUnique({
        where: { sessionId },
        select: { sessionId: true },
    });
    if (!session) {
        throw new DecideValidationError('UNKNOWN_SESSION', `Unknown session_id: ${sessionId}`);
    }
    const accounts = await tx.account.findMany({
        where: { sessionId },
        select: { accountId: true },
    });
    const sessionAccountSet = new Set(accounts.map((a) => a.accountId));
    if (typeof event.account_id === 'string' && event.account_id.length > 0) {
        if (!sessionAccountSet.has(event.account_id)) {
            throw new DecideValidationError('UNKNOWN_ACCOUNT', `Account ${event.account_id} does not belong to session ${sessionId}`);
        }
    }
    if (eventType === 'TRANSFER' && event.rail === 'INTERNAL') {
        const cp = isPlainObject(event.counterparty) ? event.counterparty : null;
        const cpAccountId = cp && typeof cp.account_id === 'string' ? cp.account_id : null;
        if (!cpAccountId || !sessionAccountSet.has(cpAccountId)) {
            throw new DecideValidationError('UNKNOWN_ACCOUNT', `INTERNAL transfer counterparty account ${String(cpAccountId)} not found in session ${sessionId}`);
        }
    }
}
