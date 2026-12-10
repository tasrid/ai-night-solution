export type RuleDecision = 'APPROVE' | 'HOLD' | 'DECLINE';

export type FraudReasonCode =
  | 'ACCOUNT_TAKEOVER'
  | 'MULE_ACTIVITY'
  | 'SOCIAL_ENGINEERING_SCAM'
  | 'CARD_TESTING'
  | 'DORMANT_REACTIVATION'
  | 'NONE';

export type SystemReasonCode =
  | 'ACCOUNT_FROZEN'
  | 'INSUFFICIENT_FUNDS'
  | 'HOLD_CAPACITY_EXCEEDED';

export type AnyReasonCode = FraudReasonCode | SystemReasonCode;

export type ComparisonOperator =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'in'
  | 'not_in'
  | 'contains_any'
  | 'is_missing';

export type PrimitiveRuleValue = string | number | boolean | null;

export type LeafCondition = {
  fact: string;
  op: ComparisonOperator;
  value?: PrimitiveRuleValue | PrimitiveRuleValue[];
};

export type RuleCondition =
  | LeafCondition
  | { all: RuleCondition[] }
  | { any: RuleCondition[] }
  | { not: RuleCondition };

export interface RawRuleInput {
  id: string;
  priority: number;
  enabled: boolean;
  text: string;
}

export interface RawRulesetInput {
  version: string;
  default: {
    decision: RuleDecision;
    reason: FraudReasonCode;
  };
  rules: RawRuleInput[];
}

export interface CompiledRule {
  id: string;
  priority: number;
  enabled: boolean;
  when: RuleCondition;
  then: {
    decision: RuleDecision;
    reason: FraudReasonCode;
    freeze: boolean;
  };
  stop: boolean;
}

export interface CompiledRuleset {
  version: string;
  default: {
    decision: RuleDecision;
    reason: FraudReasonCode;
  };
  rules: CompiledRule[];
  referencedFacts: string[];
}

export const OFFICIAL_EVENT_TYPES = [
  'LOGIN',
  'DEVICE_CHANGE',
  'SIM_SWAP',
  'PASSWORD_RESET',
  'BENEFICIARY_ADD',
  'TRANSFER',
  'MFS_CASHOUT',
  'CARD_TXN',
  'BILL_PAY',
  'SALARY_CREDIT',
  'REMITTANCE_IN',
  'ANALYST_VERDICT',
  'SESSION_START',
  'SESSION_END',
  'RULES_UPDATE',
] as const;

export const OFFICIAL_BUILTIN_FACTS = [
  'account.balance',
  'txn.hour',
  'txn.geo_is_home',
  'txn.amount_pct_of_monthly_avg',
  'counterparty.is_new',
  'counterparty.first_seen_days',
  'counterparty.confirmed_fraud',
  'counterparty.mins_since_beneficiary_add',
] as const;

export const OFFICIAL_FEATURE_KEYWORDS = [
  'f.agents_90m',
  'f.bills_20m',
  'f.card_30m',
  'f.card_cnt_5m',
  'f.card_count_10m',
  'f.card_max_120m',
  'f.card_max_30m',
  'f.card_txn_15m',
  'f.cash_count_60m',
  'f.cash_max_45m',
  'f.cashouts_10m',
  'f.cp_senders_30m',
  'f.cust_amt_60m',
  'f.dev_big_60m',
  'f.dev_fail_30m',
  'f.dev_people_60m',
  'f.devices_60m',
  'f.failed_25m',
  'f.failed_logins_20m',
  'f.failed_logins_30m',
  'f.failed_logins_45m',
  'f.failed_logins_60m',
  'f.last_memo',
  'f.last_out_memo',
  'f.last_reset_method',
  'f.mins_since_device_change',
  'f.mins_since_fail',
  'f.mins_since_login',
  'f.mins_since_out',
  'f.mins_since_reset',
  'f.mins_since_sim_swap',
  'f.new_device',
  'f.out_cnt_60m',
  'f.out_count_10m',
  'f.out_count_15m',
  'f.out_count_20m',
  'f.out_count_25m',
  'f.out_count_30m',
  'f.out_new_sum_90m',
  'f.out_sum_30m_inc',
  'f.out_sum_15m',
  'f.out_sum_30m',
  'f.out_sum_60m',
  'f.out_sum_90m',
  'f.payers_60m',
  'f.senders_15m',
  'f.senders_to_cp_60m',
  'f.small_card_10m',
  'f.tr_max_60m',
] as const;

export const OFFICIAL_EVENT_FIELD_KEYWORDS = [
  'event.type',
  'event.amount',
  'event.account_id',
  'event.customer.id',
  'event.customer.segment',
  'event.customer.age_band',
  'event.customer.account_age_days',
  'event.customer.last_active_days',
  'event.customer.avg_monthly_out',
  'event.customer.home_geo',
  'event.geo',
  'event.device_id',
  'event.rail',
  'event.memo',
  'event.counterparty.account_id',
  'event.counterparty.bank',
  'event.counterparty.name',
  'event.counterparty.first_seen',
  'event.agent_id',
  'event.card_id',
  'event.merchant.id',
  'event.merchant.category',
  'event.merchant.country',
  'event.entry_mode',
  'event.biller_category',
  'event.source',
  'event.source_country',
  'event.success',
  'event.old_device_id',
  'event.new_device_id',
  'event.method',
  'event.beneficiary.account_id',
  'event.beneficiary.bank',
  'event.beneficiary.name',
  'event.ref_seq',
  'event.verdict',
] as const;

export const ALL_DEFINED_KEYWORDS = new Set<string>([
  ...OFFICIAL_BUILTIN_FACTS,
  ...OFFICIAL_FEATURE_KEYWORDS,
  ...OFFICIAL_EVENT_FIELD_KEYWORDS,
]);

export const FRAUD_REASON_CODES = new Set<FraudReasonCode>([
  'ACCOUNT_TAKEOVER',
  'MULE_ACTIVITY',
  'SOCIAL_ENGINEERING_SCAM',
  'CARD_TESTING',
  'DORMANT_REACTIVATION',
  'NONE',
]);

export const RULE_DECISIONS = new Set<RuleDecision>(['APPROVE', 'HOLD', 'DECLINE']);