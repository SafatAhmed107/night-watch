'use strict';
// Rule wordings in the desk's style (Rule Language §1.7) with their exact translations.
// Used for the offline parser test and for checking the live LLM translator.
const L = (fact, op, value) => ({ fact, op, value });
const all = (...c) => ({ all: c });
const any = (...c) => ({ any: c });
const not = (c) => ({ not: c });
const OUT4 = 'outgoing payments (transfers, MFS cash-outs, card payments or bill payments)';

module.exports = [
  // ---- event fields
  ['If the amount is more than 75000 Taka, hold it for the analysts as an account takeover and keep checking the rest.', L('event.amount', 'gt', 75000)],
  ['Decline it as mule activity and don\'t check any further rules when the amount is less than 500 Taka.', L('event.amount', 'lt', 500)],
  ['If the transfer is sent by RTGS, hold it for the analysts with no fraud reason, and keep checking the rest.', L('event.rail', 'eq', 'RTGS')],
  ['If the rail is one of these: "NPSB", "BEFTN", decline it as mule activity and keep checking the rest.', L('event.rail', 'in', ['NPSB', 'BEFTN'])],
  ['If the customer\'s segment is something other than "STUDENT", approve it with no fraud reason and keep checking the rest.', L('event.customer.segment', 'neq', 'STUDENT')],
  ['If the customer is a student and the amount is at least 20000 Taka, hold it for the analysts as a social engineering scam, and keep checking the rest.', all(L('event.customer.segment', 'eq', 'STUDENT'), L('event.amount', 'gte', 20000))],
  ['If the customer is aged 18 to 25, hold it for the analysts as mule activity and keep checking the rest.', L('event.customer.age_band', 'eq', '18-25')],
  ['If the customer\'s account was opened 30 days ago or less, decline it as mule activity and keep checking the rest.', L('event.customer.account_age_days', 'lte', 30)],
  ['If the customer was last active 180 days ago or more, hold it for the analysts as a dormant reactivation and keep checking the rest.', L('event.customer.last_active_days', 'gte', 180)],
  ['If the memo is missing or null, approve it with no fraud reason and keep checking the rest.', L('event.memo', 'is_missing', null)],
  ['If the memo contains any of these, ignoring case: "invest", "bonus", "double", hold it for the analysts as a social engineering scam and keep checking the rest.', L('event.memo', 'contains_any', ['invest', 'bonus', 'double'])],
  ['If the merchant\'s category is one of these: "GAMING", "CRYPTO", decline it as card testing and keep checking the rest.', L('event.merchant.category', 'in', ['GAMING', 'CRYPTO'])],
  ['If the merchant\'s country is not equal to "BD" and the card was used online, hold it for the analysts as card testing and keep checking the rest.', all(L('event.merchant.country', 'neq', 'BD'), L('event.entry_mode', 'eq', 'ONLINE'))],
  ['If the geo is "Dhaka", hold it for the analysts with no fraud reason and keep checking the rest.', L('event.geo', 'eq', 'Dhaka')],
  ['If the payee\'s bank is "Eastern Bank", decline it as mule activity and keep checking the rest.', L('event.counterparty.bank', 'eq', 'Eastern Bank')],
  ['If the agent is one of these: "AG-7", "AG-9", decline it as mule activity and keep checking the rest.', L('event.agent_id', 'in', ['AG-7', 'AG-9'])],
  ['If the biller category is "GAS", approve it with no fraud reason and keep checking the rest.', L('event.biller_category', 'eq', 'GAS')],
  ['If the customer\'s average monthly outgoing amount is 0, hold it for the analysts as a dormant reactivation and keep checking the rest.', L('event.customer.avg_monthly_out', 'eq', 0)],
  ['If the amount equals the string "7000", decline it as card testing and keep checking the rest.', L('event.amount', 'eq', '7000')],
  // ---- built-ins
  ['If the amount is 300 percent or more of the customer\'s average monthly outgoing amount, hold it for the analysts as an account takeover and keep checking the rest.', L('txn.amount_pct_of_monthly_avg', 'gte', 300)],
  ['If what the customer could still spend from the account just before this event is less than 1000 Taka, decline it as mule activity and keep checking the rest.', L('account.balance', 'lt', 1000)],
  ['If the hour on a clock in Dhaka is 2 or less, hold it for the analysts as an account takeover and keep checking the rest.', L('txn.hour', 'lte', 2)],
  ['If the event was made somewhere other than the customer\'s home, hold it for the analysts as an account takeover and keep checking the rest.', L('txn.geo_is_home', 'eq', false)],
  ['If whether the geo is exactly the customer\'s home geo equals false, hold it for the analysts as an account takeover and keep checking the rest.', L('txn.geo_is_home', 'eq', false)],
  ['If it\'s a transfer to a payee this customer has never paid before, hold it for the analysts as a social engineering scam and keep checking the rest.', L('counterparty.is_new', 'eq', true)],
  ['If whether the payee is new equals the number 1, decline it as mule activity and keep checking the rest.', L('counterparty.is_new', 'eq', 1)],
  ['If the customer first paid this payee 7 days ago or less, hold it for the analysts as a social engineering scam and keep checking the rest.', L('counterparty.first_seen_days', 'lte', 7)],
  ['If the payee has been confirmed by the bank\'s analysts as a fraudster, decline it as mule activity, freeze the account, and don\'t check any further rules.', L('counterparty.confirmed_fraud', 'eq', true)],
  ['If the customer added this payee as a beneficiary 30 minutes ago or less, hold it for the analysts as an account takeover and keep checking the rest.', L('counterparty.mins_since_beneficiary_add', 'lte', 30)],
  // ---- features
  [`If the account has sent 3 or more ${OUT4} in the 15 minutes before this one, hold it for the analysts as an account takeover and keep checking the rest.`, L('f.out_count_15m', 'gte', 3)],
  [`If the number of ${OUT4} from the same account in the 60 minutes before this one is 5 or more, decline it as mule activity and keep checking the rest.`, L('f.out_cnt_60m', 'gte', 5)],
  [`If the total amount of ${OUT4} from the same account in the 90 minutes before this one is more than 200000 Taka, hold it for the analysts as an account takeover and keep checking the rest.`, L('f.out_sum_90m', 'gt', 200000)],
  [`If the total amount of ${OUT4} from the same account in the 30 minutes before this one, this one included, is at least 100000 Taka, decline it as an account takeover and keep checking the rest.`, L('f.out_sum_30m_inc', 'gte', 100000)],
  [`If the account's last outgoing payment (a transfer, MFS cash-out, card payment or bill payment) was 2 minutes ago or less, hold it for the analysts as mule activity and keep checking the rest.`, L('f.mins_since_out', 'lte', 2)],
  ['If the customer has failed to log in 3 or more times in the 20 minutes before this event, decline it as an account takeover and keep checking the rest.', L('f.failed_logins_20m', 'gte', 3)],
  ['If the customer has failed to log in 2 or more times in the 25 minutes before this event, hold it for the analysts as an account takeover and keep checking the rest.', L('f.failed_25m', 'gte', 2)],
  ['If the customer\'s last failed login was 10 minutes ago or less, hold it for the analysts as an account takeover and keep checking the rest.', L('f.mins_since_fail', 'lte', 10)],
  ['If the customer\'s last successful login was 5 minutes ago or less, approve it with no fraud reason and keep checking the rest.', L('f.mins_since_login', 'lte', 5)],
  ['If the same device has had 2 or more failed logins in the 30 minutes before this event, hold it for the analysts as an account takeover and keep checking the rest.', L('f.dev_fail_30m', 'gte', 2)],
  ['If the customer logged in from 3 or more different devices in the 60 minutes before this event, hold it for the analysts as an account takeover and keep checking the rest.', L('f.devices_60m', 'gte', 3)],
  ['If 2 or more different customers used the same device for logins or transfers in the 60 minutes before this event, decline it as mule activity and keep checking the rest.', L('f.dev_people_60m', 'gte', 2)],
  ['If the customer\'s latest device change was 30 minutes ago or less, hold it for the analysts as an account takeover and keep checking the rest.', L('f.mins_since_device_change', 'lte', 30)],
  ['If the customer\'s latest password reset was 60 minutes ago or less, hold it for the analysts as an account takeover and keep checking the rest.', L('f.mins_since_reset', 'lte', 60)],
  ['If the method of the customer\'s latest password reset is "CALL_CENTER", hold it for the analysts as an account takeover and keep checking the rest.', L('f.last_reset_method', 'eq', 'CALL_CENTER')],
  ['If the same card has made 5 or more card payments in the 5 minutes before this one, decline it as card testing and keep checking the rest.', L('f.card_cnt_5m', 'gte', 5)],
  ['If the same card has made 4 or more card payments in the 15 minutes before this one, decline it as card testing and keep checking the rest.', L('f.card_txn_15m', 'gte', 4)],
  ['If the same card has made 6 or more card payments in the 30 minutes before this one, decline it as card testing and keep checking the rest.', L('f.card_30m', 'gte', 6)],
  ['If the same card made 3 or more card payments of 100 Taka or less in the 10 minutes before this one, decline it as card testing, freeze the account, and don\'t check any further rules.', L('f.small_card_10m', 'gte', 3)],
  ['If the largest card payment on the same card in the 30 minutes before this one is 100 or less and the amount is more than 5000 Taka, decline it as card testing and keep checking the rest.', all(L('f.card_max_30m', 'lte', 100), L('event.amount', 'gt', 5000))],
  ['If the account made 2 or more MFS cash-outs in the 10 minutes before this one, hold it for the analysts as mule activity and keep checking the rest.', L('f.cashouts_10m', 'gte', 2)],
  ['If the customer made 3 or more MFS cash-outs in the 60 minutes before this one, decline it as mule activity and keep checking the rest.', L('f.cash_count_60m', 'gte', 3)],
  ['If 3 or more different agents paid MFS cash-outs from the same account in the 90 minutes before this one, this one included, decline it as mule activity and keep checking the rest.', L('f.agents_90m', 'gte', 3)],
  ['If the account made 4 or more bill payments in the 20 minutes before this one, hold it for the analysts as an account takeover and keep checking the rest.', L('f.bills_20m', 'gte', 4)],
  ['If 3 or more different accounts sent transfers to the same payee in the 30 minutes before this one, this one included, decline it as mule activity and keep checking the rest.', L('f.cp_senders_30m', 'gte', 3)],
  ['If 4 or more different accounts sent transfers to the same payee in the 60 minutes before this one, not counting this one, decline it as mule activity and keep checking the rest.', L('f.payers_60m', 'gte', 4)],
  ['If the largest transfer from the same account in the 60 minutes before this one is less than 1000 Taka and the amount is 50000 Taka or more, hold it for the analysts as an account takeover and keep checking the rest.', all(L('f.tr_max_60m', 'lt', 1000), L('event.amount', 'gte', 50000))],
  ['If the memo of the account\'s latest earlier transfer contains any of these, ignoring case: "urgent", hold it for the analysts as a social engineering scam and keep checking the rest.', L('f.last_memo', 'contains_any', ['urgent'])],
  // ---- grouping
  ['If either the amount is more than 100000 Taka or the customer is elderly, hold it for the analysts as a social engineering scam, and keep checking the rest.', any(L('event.amount', 'gt', 100000), L('event.customer.segment', 'eq', 'ELDERLY'))],
  ['If it is not the case that the merchant\'s country is "BD", hold it for the analysts as card testing and keep checking the rest.', not(L('event.merchant.country', 'eq', 'BD'))],
  ['If any one of these is true: the amount is 90000 Taka or more, the rail is "RTGS", or the customer\'s segment is "ELDERLY", hold it for the analysts with no fraud reason and keep checking the rest.', any(L('event.amount', 'gte', 90000), L('event.rail', 'eq', 'RTGS'), L('event.customer.segment', 'eq', 'ELDERLY'))],
  ['If the rail is one of an empty list of values, which is never true, decline it as mule activity and keep checking the rest.', L('event.rail', 'in', [])],
  ['If the customer\'s risk score is more than 70, decline it as an account takeover and keep checking the rest.', 'UNDEF'],
  ['If the customer has failed to log in 2 or more times in the 50 minutes before this event, hold it for the analysts as an account takeover and keep checking the rest.', 'UNDEF'],
];

// ---- second batch: different sentence shapes (written after the parser, to measure generalisation)
{
  const L = (fact, op, value) => ({ fact, op, value });
  const all = (...c) => ({ all: c });
  const any = (...c) => ({ any: c });
  const not = (c) => ({ not: c });
  module.exports.push(
    ['Hold it for the analysts as an account takeover when the customer\'s SIM was swapped 30 minutes ago or less. Keep checking the rest.', L('f.mins_since_sim_swap', 'lte', 30)],
    ['Decline it as card testing. This applies when the same card has made at least 4 card payments in the 10 minutes before this one. Don\'t check any further rules.', L('f.card_count_10m', 'gte', 4)],
    ['When both the customer is elderly and it\'s a transfer to a payee they have never paid before, hold it for the analysts as a social engineering scam, and keep checking the rest.', all(L('event.customer.segment', 'eq', 'ELDERLY'), L('counterparty.is_new', 'eq', true))],
    ['If it is not the case that either the rail is "INTERNAL" or the amount is no more than 1000 Taka, hold it for the analysts as mule activity and keep checking the rest.', not(any(L('event.rail', 'eq', 'INTERNAL'), L('event.amount', 'lte', 1000)))],
    ['Approve it with no fraud reason and don\'t check any further rules if all of these are true: the customer\'s segment is "SALARIED", the amount is less than 10000 Taka, and the payee\'s bank is "Byte City Bank".', all(L('event.customer.segment', 'eq', 'SALARIED'), L('event.amount', 'lt', 10000), L('event.counterparty.bank', 'eq', 'Byte City Bank'))],
    ['If the customer\'s age band is none of these: "18-25", "26-35", hold it for the analysts with no fraud reason and keep checking the rest.', L('event.customer.age_band', 'not_in', ['18-25', '26-35'])],
    ['If the entry mode is "POS", approve it with no fraud reason and keep checking the rest.', L('event.entry_mode', 'eq', 'POS')],
    ['If the customer\'s home geo is "Sylhet" and the geo is "Dhaka", hold it for the analysts as an account takeover and keep checking the rest.', all(L('event.customer.home_geo', 'eq', 'Sylhet'), L('event.geo', 'eq', 'Dhaka'))],
    ['If the account has made fewer than 1 outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 25 minutes before this one and the amount is at least 40000 Taka, hold it for the analysts as a dormant reactivation and keep checking the rest.', all(L('f.out_count_25m', 'lt', 1), L('event.amount', 'gte', 40000))],
    ['If the customer has failed to log in at least 1 time in the 60 minutes before this event and their latest successful login was 3 minutes ago or less, decline it as an account takeover, freeze the account, and don\'t check any further rules.', all(L('f.failed_logins_60m', 'gte', 1), L('f.mins_since_login', 'lte', 3))],
    ['If the total of transfers or logins by the same customer in the 60 minutes before this one is 150000 Taka or more, hold it for the analysts as mule activity and keep checking the rest.', L('f.cust_amt_60m', 'gte', 150000)],
    ['If the same device made 2 or more transfers or MFS cash-outs of at least 10000 Taka in the 60 minutes before this one, hold it for the analysts as mule activity and keep checking the rest.', L('f.dev_big_60m', 'gte', 2)],
    ['If the total of transfers from the same account to payees it had never paid before in the 90 minutes before this one is more than 60000 Taka, hold it for the analysts as an account takeover and keep checking the rest.', L('f.out_new_sum_90m', 'gt', 60000)],
    ['If the largest MFS cash-out from the same account in the 45 minutes before this one is at least 20000 Taka, decline it as mule activity and keep checking the rest.', L('f.cash_max_45m', 'gte', 20000)],
    ['If the largest card payment on the same card in the 120 minutes before this one, this one included, is more than 50000 Taka, hold it for the analysts as card testing and keep checking the rest.', L('f.card_max_120m', 'gt', 50000)],
    ['If 5 or more different accounts sent transfers to the same payee in the 15 minutes before this one, this one included, decline it as mule activity, freeze the account, and don\'t check any further rules.', L('f.senders_15m', 'gte', 5)],
    ['If 3 or more different accounts sent transfers to the same payee in the 60 minutes before this one, this one included, decline it as mule activity and keep checking the rest.', L('f.senders_to_cp_60m', 'gte', 3)],
    ['If the memo of the account\'s latest earlier transfer or MFS cash-out is missing or null, approve it with no fraud reason and keep checking the rest.', L('f.last_out_memo', 'is_missing', null)],
    ['If the new device from the customer\'s latest device change is "D-999", decline it as an account takeover and keep checking the rest.', L('f.new_device', 'eq', 'D-999')],
    ['If all of an empty list of conditions are met, which is always true, approve it with no fraud reason and keep checking the rest.', { all: [] }],
    ['If the amount is -5 or more, approve it with no fraud reason and keep checking the rest.', L('event.amount', 'gte', -5)],
    ['If the memo contains any of these, ignoring case: "টাকা দ্বিগুণ", "Lottery Win", hold it for the analysts as a social engineering scam and keep checking the rest.', L('event.memo', 'contains_any', ['টাকা দ্বিগুণ', 'Lottery Win'])],
  );
}
