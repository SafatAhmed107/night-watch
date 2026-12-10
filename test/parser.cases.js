'use strict';
// [text, expected compiled condition, expected outcome]
const L = (fact, op, value) => ({ fact, op, value });
const ATO02 = { all: [L('f.mins_since_sim_swap', 'lte', 60), L('counterparty.is_new', 'eq', true), { any: [L('event.amount', 'gte', 50000), L('f.out_count_10m', 'gte', 1)] }] };
module.exports = [
  ["If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, then decline it as an account takeover, freeze the account, and don't check any further rules.",
    ATO02, { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true, stop: true }],
  ["Decline it as an account takeover and freeze the account when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee this customer has never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one. Once that matches, don't check any further rules.",
    ATO02, { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true, stop: true }],
  ["If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.",
    { all: [L('f.failed_logins_45m', 'gte', 2), L('f.mins_since_sim_swap', 'lte', 60)] }, { decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER', freeze: false, stop: false }],
  ['If the memo contains any of these, ignoring case: "gift", "lottery", "পুরস্কার", hold it for the analysts as a social engineering scam and keep checking the rest.',
    L('event.memo', 'contains_any', ['gift', 'lottery', 'পুরস্কার']), { decision: 'HOLD', reason: 'SOCIAL_ENGINEERING_SCAM', freeze: false, stop: false }],
  ['When the customer is elderly and the amount is more than 20000 Taka, hold it for the analysts as a social engineering scam, and keep checking the rest.',
    { all: [L('event.customer.segment', 'eq', 'ELDERLY'), L('event.amount', 'gt', 20000)] }, { decision: 'HOLD', reason: 'SOCIAL_ENGINEERING_SCAM', freeze: false, stop: false }],
  ['If the same card has made 3 or more card payments in the 10 minutes before this one, decline it as card testing, and don\'t check any further rules.',
    L('f.card_count_10m', 'gte', 3), { decision: 'DECLINE', reason: 'CARD_TESTING', freeze: false, stop: true }],
  ['If the customer was last active 365 days ago or more and the amount is at least 90 percent of what they could still spend... ',
    null, null],
  ['If the merchant\'s country is none of these: "BD", decline it as card testing and keep checking the rest.',
    L('event.merchant.country', 'not_in', ['BD']), { decision: 'DECLINE', reason: 'CARD_TESTING', freeze: false, stop: false }],
  ['Approve it with no fraud reason and don\'t check any further rules if the payee has been confirmed by the bank\'s analysts as a fraudster is false.',
    null, null],
  ['If it is not the case that both the transfer is sent by INTERNAL and the amount is less than 1000 Taka, hold it for the analysts as mule activity and keep checking the rest.',
    { not: { all: [L('event.rail', 'eq', 'INTERNAL'), L('event.amount', 'lt', 1000)] } }, { decision: 'HOLD', reason: 'MULE_ACTIVITY', freeze: false, stop: false }],
  ['If the number of different sending accounts that transferred to this payee in the 15 minutes before this one, this one included, is 3 or more, decline it as mule activity, freeze the account, and don\'t check any further rules.',
    L('f.senders_15m', 'gte', 3), { decision: 'DECLINE', reason: 'MULE_ACTIVITY', freeze: true, stop: true }],
  ['If the total of the outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 60 minutes before this one is 100000 Taka or more, hold it for the analysts as an account takeover and keep checking the rest.',
    L('f.out_sum_60m', 'gte', 100000), { decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER', freeze: false, stop: false }],
  ['If the customer\'s risk score is more than 80, decline it as an account takeover and keep checking the rest.',
    'UNDEF', { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: false, stop: false }],
  ['If the customer is aged 60 or more and the rail is one of "NPSB", "RTGS", hold it for the analysts as a social engineering scam and keep checking the rest.',
    null, null],
];
