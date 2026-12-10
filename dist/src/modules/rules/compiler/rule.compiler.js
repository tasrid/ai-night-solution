"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ruleCompiler = exports.RuleCompiler = exports.RuleCompilationError = void 0;
const openai_1 = __importDefault(require("openai"));
const zod_1 = require("zod");
const env_1 = require("../../../config/env");
const logger_1 = require("../../../utils/logger");
const types_1 = require("../types");
class RuleCompilationError extends Error {
    code = 'COMPILATION_FAILED';
    constructor(message) {
        super(message);
        this.name = 'RuleCompilationError';
    }
}
exports.RuleCompilationError = RuleCompilationError;
const primitiveSchema = zod_1.z.union([
    zod_1.z.string(),
    zod_1.z.number(),
    zod_1.z.boolean(),
    zod_1.z.null(),
]);
const leafConditionSchema = zod_1.z.object({
    fact: zod_1.z.string().min(1),
    op: zod_1.z.enum([
        'eq',
        'neq',
        'gt',
        'gte',
        'lt',
        'lte',
        'in',
        'not_in',
        'contains_any',
        'is_missing',
    ]),
    value: zod_1.z.union([primitiveSchema, zod_1.z.array(primitiveSchema)]).optional(),
});
const conditionSchema = zod_1.z.lazy(() => zod_1.z.union([
    leafConditionSchema,
    zod_1.z.object({ all: zod_1.z.array(conditionSchema) }),
    zod_1.z.object({ any: zod_1.z.array(conditionSchema) }),
    zod_1.z.object({ not: conditionSchema }),
]));
const compiledRuleSchema = zod_1.z.object({
    id: zod_1.z.string().min(1),
    when: conditionSchema,
    then: zod_1.z.object({
        decision: zod_1.z.enum(['APPROVE', 'HOLD', 'DECLINE']),
        reason: zod_1.z.enum([
            'ACCOUNT_TAKEOVER',
            'MULE_ACTIVITY',
            'SOCIAL_ENGINEERING_SCAM',
            'CARD_TESTING',
            'DORMANT_REACTIVATION',
            'NONE',
        ]),
        freeze: zod_1.z.boolean().default(false),
    }),
    stop: zod_1.z.boolean(),
});
const llmCompiledResponseSchema = zod_1.z.object({
    rules: zod_1.z.array(compiledRuleSchema),
});
function validateConditionDepthAndSchema(cond, depth = 1) {
    if (depth > 5) {
        throw new RuleCompilationError(`Condition nesting exceeds maximum depth of 5`);
    }
    if ('all' in cond) {
        for (const child of cond.all) {
            validateConditionDepthAndSchema(child, depth + 1);
        }
        return;
    }
    if ('any' in cond) {
        for (const child of cond.any) {
            validateConditionDepthAndSchema(child, depth + 1);
        }
        return;
    }
    if ('not' in cond) {
        validateConditionDepthAndSchema(cond.not, depth + 1);
        return;
    }
    // Leaf condition
    if (cond.op === 'in' || cond.op === 'not_in' || cond.op === 'contains_any') {
        if (!Array.isArray(cond.value)) {
            throw new RuleCompilationError(`Operator ${cond.op} requires an array value`);
        }
    }
}
function collectFactsFromCondition(cond, out) {
    if ('all' in cond) {
        for (const c of cond.all)
            collectFactsFromCondition(c, out);
        return;
    }
    if ('any' in cond) {
        for (const c of cond.any)
            collectFactsFromCondition(c, out);
        return;
    }
    if ('not' in cond) {
        collectFactsFromCondition(cond.not, out);
        return;
    }
    out.add(cond.fact);
}
function parseOutcomeAndStopFromText(text) {
    const normalized = text.toLowerCase();
    let decision = null;
    if (/\bdecline\s+it\b|\bdecline\b/.test(normalized)) {
        decision = 'DECLINE';
    }
    else if (/\bhold\s+it\b|\bhold\b/.test(normalized)) {
        decision = 'HOLD';
    }
    else if (/\bapprove\s+it\b|\bapprove\b/.test(normalized)) {
        decision = 'APPROVE';
    }
    if (!decision) {
        throw new RuleCompilationError(`Could not determine decision from rule text: ${text}`);
    }
    let reason = null;
    if (/as\s+(an\s+)?account\s+takeover\b|\baccount\s+takeover\b/.test(normalized)) {
        reason = 'ACCOUNT_TAKEOVER';
    }
    else if (/as\s+mule\s+activity\b|\bmule\s+activity\b/.test(normalized)) {
        reason = 'MULE_ACTIVITY';
    }
    else if (/as\s+(a\s+)?social\s+engineering\s+scam\b|\bsocial\s+engineering\s+scam\b/.test(normalized)) {
        reason = 'SOCIAL_ENGINEERING_SCAM';
    }
    else if (/as\s+card\s+testing\b|\bcard\s+testing\b/.test(normalized)) {
        reason = 'CARD_TESTING';
    }
    else if (/as\s+(a\s+)?dormant\s+reactivation\b|\bdormant\s+reactivation\b/.test(normalized)) {
        reason = 'DORMANT_REACTIVATION';
    }
    else if (/with\s+no\s+fraud\s+reason\b|\bno\s+fraud\s+reason\b/.test(normalized)) {
        reason = 'NONE';
    }
    if (!reason) {
        throw new RuleCompilationError(`Could not determine reason code from rule text: ${text}`);
    }
    const freeze = decision === 'DECLINE' && /\bfreeze\s+the\s+account\b/.test(normalized);
    let stop = null;
    if (/don't\s+check\s+any\s+further\s+rules|do\s+not\s+check\s+any\s+further\s+rules/.test(normalized)) {
        stop = true;
    }
    else if (/keep\s+checking\s+the\s+rest/.test(normalized)) {
        stop = false;
    }
    if (stop === null) {
        throw new RuleCompilationError(`Could not determine stop flag from rule text: ${text}`);
    }
    return { decision, reason, freeze, stop };
}
function parseBoundaryAndNumber(text, keywordPattern) {
    const gteMatch = new RegExp(`${keywordPattern.source}[^\\d-]{0,40}?(-?\\d+)\\s*(?:taka|minutes)?\\s*(?:or\\s+more|at\\s+least)`, 'i').exec(text);
    if (gteMatch) {
        return { op: 'gte', value: Number(gteMatch[1]) };
    }
    const lteMatch = new RegExp(`${keywordPattern.source}[^\\d-]{0,40}?(-?\\d+)\\s*(?:taka|minutes)?\\s*(?:or\\s+less|no\\s+more\\s+than)`, 'i').exec(text);
    if (lteMatch) {
        return { op: 'lte', value: Number(lteMatch[1]) };
    }
    const gtMatch = new RegExp(`${keywordPattern.source}[^\\d-]{0,40}?more\\s+than\\s+(-?\\d+)`, 'i').exec(text);
    if (gtMatch) {
        return { op: 'gt', value: Number(gtMatch[1]) };
    }
    const ltMatch = new RegExp(`${keywordPattern.source}[^\\d-]{0,40}?less\\s+than\\s+(-?\\d+)`, 'i').exec(text);
    if (ltMatch) {
        return { op: 'lt', value: Number(ltMatch[1]) };
    }
    return null;
}
function compileSingleRuleFallback(rawRule) {
    if (typeof rawRule.text !== 'string' || rawRule.text.trim().length === 0) {
        throw new RuleCompilationError(`Empty rule text for rule ${rawRule.id}`);
    }
    const outcome = parseOutcomeAndStopFromText(rawRule.text);
    const text = rawRule.text;
    const lower = text.toLowerCase();
    // Extract recognizable condition clauses deterministically
    const conditions = [];
    // SIM swap minutes since
    const simSwapCond = parseBoundaryAndNumber(text, /(?:sim\s+was\s+swapped|latest\s+sim\s+swap)/);
    if (simSwapCond) {
        conditions.push({
            fact: 'f.mins_since_sim_swap',
            op: simSwapCond.op,
            value: simSwapCond.value,
        });
    }
    // Failed logins in N minutes (20, 30, 45, 60) or failed_25m
    const failedLoginWindowMatch = /failed\s+(?:to\s+log\s+in|logins?)[^.\n]{0,80}?(\d+)\s+minutes?\s+before/i.exec(text);
    const failedCountMatch = /(?:failed\s+(?:to\s+log\s+in|logins?)[^.\n]{0,50}?(\d+)\s+(?:or\s+more|at\s+least)|(\d+)\s+or\s+more\s+times[^.\n]{0,40}?fail)/i.exec(text);
    if (failedLoginWindowMatch && failedCountMatch) {
        const win = Number(failedLoginWindowMatch[1]);
        const cnt = Number(failedCountMatch[1] ?? failedCountMatch[2]);
        const factName = win === 25 && types_1.OFFICIAL_FEATURE_KEYWORDS.includes('f.failed_25m')
            ? 'f.failed_25m'
            : `f.failed_logins_${win}m`;
        if (types_1.ALL_DEFINED_KEYWORDS.has(factName)) {
            conditions.push({
                fact: factName,
                op: 'gte',
                value: cnt,
            });
        }
    }
    // Transfer to new payee (counterparty.is_new)
    if (/\btransfer\b/i.test(text) &&
        /(?:payee\s+(?:they\s+have\s+never\s+paid|this\s+customer\s+has\s+never\s+paid)|new\s+payee|first_seen\s+is\s+null)/i.test(text)) {
        conditions.push({
            fact: 'event.type',
            op: 'eq',
            value: 'TRANSFER',
        });
        conditions.push({
            fact: 'counterparty.is_new',
            op: 'eq',
            value: true,
        });
    }
    // Amount threshold + outgoing payments in N minutes (e.g., R-ATO-02 pattern)
    const amountCond = parseBoundaryAndNumber(text, /(?:the\s+amount|amount)/);
    const outCountMatch = /(?:outgoing\s+payments?|made\s+at\s+least\s+(\d+)\s+outgoing|sent\s+(\d+)\s+or\s+more\s+outgoing)[^.\n]{0,120}?(\d+)\s+minutes?\s+before/i.exec(text);
    if (amountCond && outCountMatch) {
        const rawCount = Number(outCountMatch[1] ?? outCountMatch[2] ?? 1);
        const outWin = Number(outCountMatch[3]);
        const outFact = `f.out_count_${outWin}m`;
        const orBranches = [
            { fact: 'event.amount', op: amountCond.op, value: amountCond.value },
        ];
        if (types_1.ALL_DEFINED_KEYWORDS.has(outFact)) {
            orBranches.push({ fact: outFact, op: 'gte', value: rawCount });
        }
        conditions.push({ any: orBranches });
    }
    else if (amountCond) {
        conditions.push({
            fact: 'event.amount',
            op: amountCond.op,
            value: amountCond.value,
        });
    }
    if (conditions.length === 0) {
        // Reject uncompilable / ambiguous custom text rather than silently guessing wrong
        if (/uncompilable|invalid_rule_syntax|cannot_compile/i.test(lower)) {
            throw new RuleCompilationError(`Rule text cannot be compiled: ${rawRule.text}`);
        }
        throw new RuleCompilationError(`Deterministic fallback could not map rule text without LLM: ${rawRule.text}`);
    }
    const when = conditions.length === 1 ? conditions[0] : { all: conditions };
    return {
        id: rawRule.id,
        priority: rawRule.priority,
        enabled: rawRule.enabled,
        when,
        then: outcome,
        stop: outcome.stop,
    };
}
async function compileWithOpenAi(rawRuleset) {
    const env = (0, env_1.getEnv)();
    if (!env.OPENAI_API_KEY) {
        throw new RuleCompilationError('OPENAI_API_KEY not configured');
    }
    const client = new openai_1.default({
        apiKey: env.OPENAI_API_KEY,
        timeout: env.RULE_COMPILER_TIMEOUT_MS,
    });
    const allowedKeywordsList = Array.from(types_1.ALL_DEFINED_KEYWORDS).join(', ');
    const systemPrompt = [
        'You are a strict compiler for the Night Watch banking rule language.',
        'Convert each rule in the ruleset into a compiled rule with: id, when, then: {decision, reason, freeze}, stop.',
        'Allowed condition forms: {"fact": string, "op": "eq"|"neq"|"gt"|"gte"|"lt"|"lte"|"in"|"not_in"|"contains_any"|"is_missing", "value"?: ...}, {"all": [...]}, {"any": [...]}, {"not": ...}. Max nesting depth is 5.',
        'Allowed decisions: "APPROVE", "HOLD", "DECLINE".',
        'Allowed reasons: "ACCOUNT_TAKEOVER", "MULE_ACTIVITY", "SOCIAL_ENGINEERING_SCAM", "CARD_TESTING", "DORMANT_REACTIVATION", "NONE".',
        `Allowed fact/feature keywords: ${allowedKeywordsList}. If a rule mentions a fact or feature not in the allowed list, still emit its exact keyword string in "fact" (it evaluates to missing at runtime).`,
        'If the rule text is gibberish, contradictory, or cannot be compiled into a valid rule, respond with {"error": "COMPILATION_FAILED"}.',
        'Return strictly valid JSON only.',
    ].join('\n');
    const completion = await client.chat.completions.create({
        model: env.OPENAI_RULE_COMPILER_MODEL,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: JSON.stringify(rawRuleset) },
        ],
    });
    const content = completion.choices[0]?.message?.content;
    if (!content) {
        throw new RuleCompilationError('Empty response from rule compiler model');
    }
    let parsedJson;
    try {
        parsedJson = JSON.parse(content);
    }
    catch {
        throw new RuleCompilationError('Model output was not valid JSON');
    }
    if (parsedJson &&
        typeof parsedJson === 'object' &&
        'error' in parsedJson &&
        parsedJson.error === 'COMPILATION_FAILED') {
        throw new RuleCompilationError('Model reported COMPILATION_FAILED');
    }
    const validated = llmCompiledResponseSchema.safeParse(parsedJson);
    if (!validated.success) {
        throw new RuleCompilationError('Compiled ruleset failed schema validation');
    }
    const rawById = new Map();
    for (const r of rawRuleset.rules) {
        rawById.set(r.id, r);
    }
    const compiled = [];
    for (const item of validated.data.rules) {
        const raw = rawById.get(item.id);
        if (!raw) {
            throw new RuleCompilationError(`Compiled rule id ${item.id} not found in input ruleset`);
        }
        validateConditionDepthAndSchema(item.when, 1);
        compiled.push({
            id: item.id,
            priority: raw.priority,
            enabled: raw.enabled,
            when: item.when,
            then: {
                decision: item.then.decision,
                reason: item.then.reason,
                freeze: item.then.decision === 'DECLINE' ? item.then.freeze : false,
            },
            stop: item.stop,
        });
    }
    return compiled;
}
class RuleCompiler {
    async compileRuleset(rawRuleset) {
        if (!rawRuleset || typeof rawRuleset !== 'object' || Array.isArray(rawRuleset)) {
            throw new RuleCompilationError('Ruleset must be an object');
        }
        const rs = rawRuleset;
        if (typeof rs.version !== 'string' || !rs.default || !Array.isArray(rs.rules)) {
            throw new RuleCompilationError('Invalid ruleset structure');
        }
        if (!types_1.RULE_DECISIONS.has(rs.default.decision) || !types_1.FRAUD_REASON_CODES.has(rs.default.reason)) {
            throw new RuleCompilationError('Invalid default decision or reason in ruleset');
        }
        let compiledRules;
        const env = (0, env_1.getEnv)();
        if (env.OPENAI_API_KEY) {
            try {
                compiledRules = await compileWithOpenAi(rs);
            }
            catch (err) {
                logger_1.logger.warn('LLM rule compiler failed or unavailable; trying deterministic fallback', {
                    version: rs.version,
                    reason: err instanceof Error ? err.message : String(err),
                });
                compiledRules = rs.rules.map((r) => compileSingleRuleFallback(r));
            }
        }
        else {
            compiledRules = rs.rules.map((r) => compileSingleRuleFallback(r));
        }
        // Sort by priority ascending, then id ascending by Unicode code point
        const sortedRules = [...compiledRules].sort((a, b) => {
            if (a.priority !== b.priority) {
                return a.priority - b.priority;
            }
            if (a.id < b.id)
                return -1;
            if (a.id > b.id)
                return 1;
            return 0;
        });
        const factSet = new Set();
        for (const rule of sortedRules) {
            if (!rule.enabled) {
                continue;
            }
            validateConditionDepthAndSchema(rule.when, 1);
            collectFactsFromCondition(rule.when, factSet);
        }
        return {
            version: rs.version,
            default: {
                decision: rs.default.decision,
                reason: rs.default.reason,
            },
            rules: sortedRules,
            referencedFacts: Array.from(factSet),
        };
    }
}
exports.RuleCompiler = RuleCompiler;
exports.ruleCompiler = new RuleCompiler();
