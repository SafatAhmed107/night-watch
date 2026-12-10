'use strict';
// The keyword table (Rule Language §2). Single source of truth for the compiler, the
// evaluator and the `facts` echo.

const EVENT_FIELDS = [
  'event.type', 'event.amount', 'event.account_id', 'event.customer.id', 'event.customer.segment',
  'event.customer.age_band', 'event.customer.account_age_days', 'event.customer.last_active_days',
  'event.customer.avg_monthly_out', 'event.customer.home_geo', 'event.geo', 'event.device_id',
  'event.rail', 'event.memo', 'event.counterparty.account_id', 'event.counterparty.bank',
  'event.counterparty.name', 'event.counterparty.first_seen', 'event.agent_id', 'event.card_id',
  'event.merchant.id', 'event.merchant.category', 'event.merchant.country', 'event.entry_mode',
  'event.biller_category', 'event.source', 'event.source_country', 'event.success',
  'event.old_device_id', 'event.new_device_id', 'event.method', 'event.beneficiary.account_id',
  'event.beneficiary.bank', 'event.beneficiary.name', 'event.ref_seq', 'event.verdict',
];

const BUILTINS = [
  'account.balance', 'txn.hour', 'txn.geo_is_home', 'txn.amount_pct_of_monthly_avg',
  'counterparty.is_new', 'counterparty.first_seen_days', 'counterparty.confirmed_fraud',
  'counterparty.mins_since_beneficiary_add',
];

const OUT = ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'];

// Feature definitions.
//  types: event types that count;  key: account|customer|card|device|payee
//  window: minutes or null;  agg: count|sum|max|distinct|last|since
//  field: for distinct/last/sum/max;  filter: extra predicate on past event
//  inc: current event also counts if it qualifies;  empty: value when nothing counts (0 or null)
const FEATURES = {
  'f.agents_90m': { types: ['MFS_CASHOUT'], key: 'account', window: 90, agg: 'distinct', field: 'agent_id', inc: true, empty: 0 },
  'f.bills_20m': { types: ['BILL_PAY'], key: 'account', window: 20, agg: 'count', empty: 0 },
  'f.card_30m': { types: ['CARD_TXN'], key: 'card', window: 30, agg: 'count', empty: 0 },
  'f.card_cnt_5m': { types: ['CARD_TXN'], key: 'card', window: 5, agg: 'count', empty: 0 },
  'f.card_count_10m': { types: ['CARD_TXN'], key: 'card', window: 10, agg: 'count', empty: 0 },
  'f.card_max_120m': { types: ['CARD_TXN'], key: 'card', window: 120, agg: 'max', field: 'amount', inc: true, empty: null },
  'f.card_max_30m': { types: ['CARD_TXN'], key: 'card', window: 30, agg: 'max', field: 'amount', empty: null },
  'f.card_txn_15m': { types: ['CARD_TXN'], key: 'card', window: 15, agg: 'count', empty: 0 },
  'f.cash_count_60m': { types: ['MFS_CASHOUT'], key: 'customer', window: 60, agg: 'count', empty: 0 },
  'f.cash_max_45m': { types: ['MFS_CASHOUT'], key: 'account', window: 45, agg: 'max', field: 'amount', empty: null },
  'f.cashouts_10m': { types: ['MFS_CASHOUT'], key: 'account', window: 10, agg: 'count', empty: 0 },
  'f.cp_senders_30m': { types: ['TRANSFER'], key: 'payee', window: 30, agg: 'distinct', field: 'account_id', inc: true, empty: 0 },
  'f.cust_amt_60m': { types: ['TRANSFER', 'LOGIN'], key: 'customer', window: 60, agg: 'sum', field: 'amount', empty: 0 },
  'f.dev_big_60m': { types: ['TRANSFER', 'MFS_CASHOUT'], key: 'device', window: 60, agg: 'count', filter: (e) => typeof e.amount === 'number' && e.amount >= 10000, empty: 0 },
  'f.dev_fail_30m': { types: ['LOGIN'], key: 'device', window: 30, agg: 'count', filter: (e) => e.success === false, empty: 0 },
  'f.dev_people_60m': { types: ['LOGIN', 'TRANSFER'], key: 'device', window: 60, agg: 'distinct', field: 'customer.id', empty: 0 },
  'f.devices_60m': { types: ['LOGIN'], key: 'customer', window: 60, agg: 'distinct', field: 'device_id', empty: 0 },
  'f.failed_25m': { types: ['LOGIN'], key: 'customer', window: 25, agg: 'count', filter: (e) => e.success === false, empty: 0 },
  'f.last_memo': { types: ['TRANSFER'], key: 'account', window: null, agg: 'last', field: 'memo', empty: null },
  'f.last_out_memo': { types: ['TRANSFER', 'MFS_CASHOUT'], key: 'account', window: null, agg: 'last', field: 'memo', empty: null },
  'f.last_reset_method': { types: ['PASSWORD_RESET'], key: 'customer', window: null, agg: 'last', field: 'method', empty: null },
  'f.mins_since_device_change': { types: ['DEVICE_CHANGE'], key: 'customer', window: null, agg: 'since', empty: null },
  'f.mins_since_fail': { types: ['LOGIN'], key: 'customer', window: null, agg: 'since', filter: (e) => e.success === false, empty: null },
  'f.mins_since_login': { types: ['LOGIN'], key: 'customer', window: null, agg: 'since', filter: (e) => e.success === true, empty: null },
  'f.mins_since_out': { types: OUT, key: 'account', window: null, agg: 'since', empty: null },
  'f.mins_since_reset': { types: ['PASSWORD_RESET'], key: 'customer', window: null, agg: 'since', empty: null },
  'f.mins_since_sim_swap': { types: ['SIM_SWAP'], key: 'customer', window: null, agg: 'since', empty: null },
  'f.new_device': { types: ['DEVICE_CHANGE'], key: 'customer', window: null, agg: 'last', field: 'new_device_id', empty: null },
  'f.out_cnt_60m': { types: OUT, key: 'account', window: 60, agg: 'count', empty: 0 },
  'f.out_new_sum_90m': { types: ['TRANSFER'], key: 'account', window: 90, agg: 'sum', field: 'amount', filter: (e) => !e.counterparty || e.counterparty.first_seen === null || e.counterparty.first_seen === undefined, empty: 0 },
  'f.out_sum_30m_inc': { types: OUT, key: 'account', window: 30, agg: 'sum', field: 'amount', inc: true, empty: 0 },
  'f.payers_60m': { types: ['TRANSFER'], key: 'payee', window: 60, agg: 'distinct', field: 'account_id', empty: 0 },
  'f.senders_15m': { types: ['TRANSFER'], key: 'payee', window: 15, agg: 'distinct', field: 'account_id', inc: true, empty: 0 },
  'f.senders_to_cp_60m': { types: ['TRANSFER'], key: 'payee', window: 60, agg: 'distinct', field: 'account_id', inc: true, empty: 0 },
  'f.small_card_10m': { types: ['CARD_TXN'], key: 'card', window: 10, agg: 'count', filter: (e) => typeof e.amount === 'number' && e.amount <= 100, empty: 0 },
  'f.tr_max_60m': { types: ['TRANSFER'], key: 'account', window: 60, agg: 'max', field: 'amount', empty: null },
};
for (const n of [20, 30, 45, 60]) {
  FEATURES[`f.failed_logins_${n}m`] = { types: ['LOGIN'], key: 'customer', window: n, agg: 'count', filter: (e) => e.success === false, empty: 0 };
}
for (const n of [10, 15, 20, 25, 30]) {
  FEATURES[`f.out_count_${n}m`] = { types: OUT, key: 'account', window: n, agg: 'count', empty: 0 };
}
for (const n of [15, 30, 60, 90]) {
  FEATURES[`f.out_sum_${n}m`] = { types: OUT, key: 'account', window: n, agg: 'sum', field: 'amount', empty: 0 };
}

const ALL_KEYWORDS = new Set([...EVENT_FIELDS, ...BUILTINS, ...Object.keys(FEATURES)]);

module.exports = { EVENT_FIELDS, BUILTINS, FEATURES, ALL_KEYWORDS };
