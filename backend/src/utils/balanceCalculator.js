'use strict';

/**
 * computeGroupBalances(expenses, settlements)
 *
 * Computes net balance for every person involved in the group's expenses/settlements.
 * A positive balance means the person is owed money.
 * A negative balance means the person owes money.
 *
 * @param {object[]} expenses    - rows from `expenses` JOIN `expense_splits`
 *   Each row: { expenseId, paidById, amount_inr, splits: [{ userId, amount_owed }] }
 * @param {object[]} settlements - rows from `settlements`
 *   Each row: { paidById, paidToId, amount_inr }
 *
 * @returns {object} {
 *   netBalances: { [userId]: number },   -- positive = owed to this person
 *   settleUp:    [{ from, to, amount }]  -- minimum transactions to zero balances
 * }
 */
function computeGroupBalances(expenses, settlements) {
  const net = {}; // userId → net INR balance

  function credit(userId, amount) {
    net[userId] = (net[userId] || 0) + amount;
  }
  function debit(userId, amount) {
    net[userId] = (net[userId] || 0) - amount;
  }

  // Expenses: payer is credited the full amount; each participant is debited their share
  for (const exp of expenses) {
    credit(exp.paidById, exp.amountInr);
    for (const split of exp.splits) {
      debit(split.userId, split.amountOwed);
    }
  }

  // Settlements: sender debits (they reduce what they're owed or increase what they owe)
  //              receiver credits
  for (const s of settlements) {
    debit(s.paidById, s.amountInr);
    credit(s.paidToId, s.amountInr);
  }

  // Round to 2 d.p. to eliminate floating-point noise
  for (const uid of Object.keys(net)) {
    net[uid] = Math.round(net[uid] * 100) / 100;
  }

  return {
    netBalances: net,
    settleUp:    minimiseTransactions(net),
  };
}

/**
 * Greedy settle-up: minimise number of transactions.
 * Returns array of { fromUserId, toUserId, amount } transfers.
 */
function minimiseTransactions(netBalances) {
  // Separate into creditors (positive) and debtors (negative)
  const creditors = Object.entries(netBalances)
    .filter(([, v]) => v > 0.009)
    .map(([id, v]) => ({ id: parseInt(id, 10), amount: v }))
    .sort((a, b) => b.amount - a.amount);

  const debtors = Object.entries(netBalances)
    .filter(([, v]) => v < -0.009)
    .map(([id, v]) => ({ id: parseInt(id, 10), amount: -v }))
    .sort((a, b) => b.amount - a.amount);

  const transactions = [];

  let ci = 0, di = 0;
  while (ci < creditors.length && di < debtors.length) {
    const c = creditors[ci];
    const d = debtors[di];
    const transfer = Math.min(c.amount, d.amount);
    const rounded  = Math.round(transfer * 100) / 100;

    if (rounded > 0) {
      transactions.push({ fromUserId: d.id, toUserId: c.id, amount: rounded });
    }

    c.amount = Math.round((c.amount - transfer) * 100) / 100;
    d.amount = Math.round((d.amount - transfer) * 100) / 100;

    if (c.amount < 0.01) ci++;
    if (d.amount < 0.01) di++;
  }

  return transactions;
}

module.exports = { computeGroupBalances, minimiseTransactions };
