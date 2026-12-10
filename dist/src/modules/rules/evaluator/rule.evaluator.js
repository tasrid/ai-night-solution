"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ruleEvaluator = exports.RuleEvaluator = void 0;
exports.evaluateCondition = evaluateCondition;
const types_1 = require("../types");
function isStrictNumber(val) {
    if (typeof val === 'number') {
        return Number.isFinite(val);
    }
    if (typeof val === 'bigint') {
        return true;
    }
    return false;
}
function compareNumeric(a, b) {
    if (typeof a === 'bigint' || typeof b === 'bigint') {
        const aBig = typeof a === 'bigint' ? a : BigInt(Math.trunc(a));
        const bBig = typeof b === 'bigint' ? b : BigInt(Math.trunc(b));
        if (aBig < bBig)
            return -1;
        if (aBig > bBig)
            return 1;
        return 0;
    }
    if (a < b)
        return -1;
    if (a > b)
        return 1;
    return 0;
}
function strictEqualsSameType(factVal, targetVal) {
    if (factVal === null || targetVal === null) {
        return false;
    }
    if (typeof factVal === 'boolean' || typeof targetVal === 'boolean') {
        return typeof factVal === 'boolean' && typeof targetVal === 'boolean' && factVal === targetVal;
    }
    if (isStrictNumber(factVal) || typeof targetVal === 'number') {
        if (!isStrictNumber(factVal) || typeof targetVal !== 'number' || !Number.isFinite(targetVal)) {
            return false;
        }
        return compareNumeric(factVal, targetVal) === 0;
    }
    if (typeof factVal === 'string' && typeof targetVal === 'string') {
        return factVal === targetVal;
    }
    return false;
}
function evaluateLeaf(leaf, facts) {
    if (!types_1.ALL_DEFINED_KEYWORDS.has(leaf.fact)) {
        return leaf.op === 'is_missing';
    }
    const factVal = facts[leaf.fact] ?? null;
    if (leaf.op === 'is_missing') {
        return factVal === null || factVal === undefined;
    }
    if (factVal === null || factVal === undefined) {
        return false;
    }
    switch (leaf.op) {
        case 'eq': {
            if (leaf.value === undefined ||
                Array.isArray(leaf.value)) {
                return false;
            }
            return strictEqualsSameType(factVal, leaf.value);
        }
        case 'neq': {
            if (leaf.value === undefined ||
                Array.isArray(leaf.value)) {
                return false;
            }
            if (typeof factVal === 'boolean' && typeof leaf.value === 'boolean') {
                return factVal !== leaf.value;
            }
            if (isStrictNumber(factVal) && typeof leaf.value === 'number' && Number.isFinite(leaf.value)) {
                return compareNumeric(factVal, leaf.value) !== 0;
            }
            if (typeof factVal === 'string' && typeof leaf.value === 'string') {
                return factVal !== leaf.value;
            }
            // Type mismatch between fact and value -> false per spec
            return false;
        }
        case 'gt':
        case 'gte':
        case 'lt':
        case 'lte': {
            if (!isStrictNumber(factVal) || typeof leaf.value !== 'number' || !Number.isFinite(leaf.value)) {
                return false;
            }
            const cmp = compareNumeric(factVal, leaf.value);
            if (leaf.op === 'gt')
                return cmp > 0;
            if (leaf.op === 'gte')
                return cmp >= 0;
            if (leaf.op === 'lt')
                return cmp < 0;
            return cmp <= 0;
        }
        case 'in': {
            if (!Array.isArray(leaf.value) || leaf.value.length === 0) {
                return false;
            }
            return leaf.value.some((el) => strictEqualsSameType(factVal, el));
        }
        case 'not_in': {
            if (!Array.isArray(leaf.value)) {
                return false;
            }
            if (leaf.value.length === 0) {
                return true;
            }
            // If any element matches with same type, not_in is false
            const anyMatch = leaf.value.some((el) => strictEqualsSameType(factVal, el));
            return !anyMatch;
        }
        case 'contains_any': {
            if (typeof factVal !== 'string' || !Array.isArray(leaf.value) || leaf.value.length === 0) {
                return false;
            }
            const normalizedFact = factVal.normalize('NFC').toLowerCase();
            for (const el of leaf.value) {
                if (typeof el !== 'string') {
                    continue;
                }
                const normalizedNeedle = el.normalize('NFC').toLowerCase();
                if (normalizedFact.includes(normalizedNeedle)) {
                    return true;
                }
            }
            return false;
        }
        default:
            return false;
    }
}
function evaluateCondition(cond, facts) {
    if ('all' in cond) {
        for (const child of cond.all) {
            if (!evaluateCondition(child, facts)) {
                return false;
            }
        }
        return true;
    }
    if ('any' in cond) {
        for (const child of cond.any) {
            if (evaluateCondition(child, facts)) {
                return true;
            }
        }
        return false;
    }
    if ('not' in cond) {
        return !evaluateCondition(cond.not, facts);
    }
    return evaluateLeaf(cond, facts);
}
class RuleEvaluator {
    evaluate(ruleset, facts) {
        const matchedRules = [];
        const matchedRuleObjects = [];
        const orderedRules = [...ruleset.rules].sort((a, b) => {
            if (a.priority !== b.priority) {
                return a.priority - b.priority;
            }
            if (a.id < b.id)
                return -1;
            if (a.id > b.id)
                return 1;
            return 0;
        });
        for (const rule of orderedRules) {
            if (!rule.enabled) {
                continue;
            }
            const hit = evaluateCondition(rule.when, facts);
            if (hit) {
                matchedRules.push(rule.id);
                matchedRuleObjects.push(rule);
                if (rule.stop) {
                    break;
                }
            }
        }
        // Filter facts strictly to keywords defined in the table and referenced by enabled rules
        const filteredFacts = {};
        for (const factKey of ruleset.referencedFacts) {
            if (types_1.ALL_DEFINED_KEYWORDS.has(factKey)) {
                filteredFacts[factKey] = facts[factKey] ?? null;
            }
        }
        if (matchedRuleObjects.length === 0) {
            const defDecision = ruleset.default.decision;
            const defReason = ruleset.default.reason;
            const factSummary = Object.entries(filteredFacts)
                .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
                .join(', ');
            const explanation = factSummary
                ? `${defDecision} by default (${defReason}); facts: ${factSummary}.`
                : `${defDecision} by default (${defReason}).`;
            return {
                decision: defDecision,
                reasonCodes: [defReason],
                matchedRules: [],
                freeze: false,
                facts: filteredFacts,
                explanation,
            };
        }
        // First matched rule determines primary decision (and last/first reason ordering)
        const primaryRule = matchedRuleObjects[0];
        const decision = primaryRule.then.decision;
        const reasons = [];
        for (const r of matchedRuleObjects) {
            if (!reasons.includes(r.then.reason)) {
                reasons.push(r.then.reason);
            }
        }
        const freeze = decision === 'DECLINE' &&
            matchedRuleObjects.some((r) => r.then.decision === 'DECLINE' && r.then.freeze);
        const factSummary = Object.entries(filteredFacts)
            .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
            .join(', ');
        const primaryReason = reasons[0] ?? 'NONE';
        const explanation = factSummary
            ? `${decision} by ${matchedRules.join(', ')} (${primaryReason}); facts: ${factSummary}.`
            : `${decision} by ${matchedRules.join(', ')} (${primaryReason}).`;
        return {
            decision,
            reasonCodes: reasons.length > 0 ? reasons : ['NONE'],
            matchedRules,
            freeze,
            facts: filteredFacts,
            explanation,
        };
    }
}
exports.RuleEvaluator = RuleEvaluator;
exports.ruleEvaluator = new RuleEvaluator();
