const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const ObjectId = mongoose.Types.ObjectId;
const Account = require('../../models/retailer/Account');
const Transaction = require('../../models/retailer/Transaction');
const FiscalYear = require('../../models/FiscalYear');
const Company = require('../../models/Company');
const NepaliDate = require('nepali-date');
const { ensureCompanySelected, ensureAuthenticated, isLoggedIn } = require('../../middleware/auth');
const ensureFiscalYear = require('../../middleware/checkActiveFiscalYear');
const { ensureTradeType } = require('../../middleware/tradeType');
const checkFiscalYearDateRange = require('../../middleware/checkFiscalYearDateRange');
const CompanyGroup = require('../../models/retailer/CompanyGroup');
const SalesBill = require('../../models/retailer/SalesBill');
const SalesReturn = require('../../models/retailer/SalesReturn');
const Payment = require('../../models/retailer/Payment');
const Receipt = require('../../models/retailer/Receipt');
const CreditNote = require('../../models/retailer/CreditNote');

// Ageing Receivables/Payables Report
router.get('/ageing-report/all-accounts', isLoggedIn, async (req, res) => {
    try {
        const companyId = req.session.currentCompany;
        const company = await Company.findById(companyId).select('renewalDate fiscalYear dateFormat').populate('fiscalYear');
        const currentCompany = await Company.findById(companyId);
        const today = new Date();
        const nepaliDate = new NepaliDate(today);
        const companyDateFormat = currentCompany ? currentCompany.dateFormat : 'english';

        // Get Sundry Debtors and Creditors groups
        const [debtorGroup, creditorGroup] = await Promise.all([
            CompanyGroup.findOne({ name: 'Sundry Debtors', company: companyId }),
            CompanyGroup.findOne({ name: 'Sundry Creditors', company: companyId })
        ]);

        if (!debtorGroup || !creditorGroup) {
            return res.status(400).json({ error: 'Required account groups not found.' });
        }

        // Fetch current fiscal year
        let currentFiscalYear = req.session.currentFiscalYear?.id
            ? await FiscalYear.findById(req.session.currentFiscalYear.id)
            : company.fiscalYear;

        if (!currentFiscalYear) {
            return res.status(400).json({ error: 'No fiscal year found in session or company.' });
        }

        // Get the company's initial fiscal year (oldest fiscal year)
        const initialFiscalYear = await FiscalYear.findOne({ company: companyId })
            .sort({ startDate: 1 })
            .limit(1);

        if (!initialFiscalYear) {
            return res.status(400).json({ error: 'No initial fiscal year found for company.' });
        }

        // Get all debtor and creditor accounts with opening balances populated
        const [debtorAccounts, creditorAccounts] = await Promise.all([
            Account.find({
                company: companyId,
                companyGroups: debtorGroup._id
            }).populate('openingBalanceByFiscalYear.fiscalYear'),
            Account.find({
                company: companyId,
                companyGroups: creditorGroup._id
            }).populate('openingBalanceByFiscalYear.fiscalYear')
        ]);

        const allAccounts = [...debtorAccounts, ...creditorAccounts];
        const accountIds = allAccounts.map(a => a._id);

        // Query ALL relevant transactions (without fiscal year filter) and exclude duplicates
        const allTransactions = await Transaction.aggregate([
            {
                $match: {
                    company: new mongoose.Types.ObjectId(companyId),
                    account: { $in: accountIds.map(id => new mongoose.Types.ObjectId(id)) },
                    isActive: true,
                    $or: [
                        { billId: { $exists: true }, paymentMode: { $ne: 'cash' } },
                        { purchaseBillId: { $exists: true }, paymentMode: { $ne: 'cash' } },
                        { purchaseReturnBillId: { $exists: true }, paymentMode: { $ne: 'cash' } },
                        { salesReturnBillId: { $exists: true }, paymentMode: { $ne: 'cash' } },
                        { paymentAccountId: { $exists: true } },
                        { receiptAccountId: { $exists: true } },
                        { journalBillId: { $exists: true } },
                        { debitNoteId: { $exists: true } },
                        { creditNoteId: { $exists: true } },
                    ],
                }
            },
            {
                $group: {
                    _id: {
                        account: "$account",
                        billId: "$billId",
                        purchaseBillId: "$purchaseBillId",
                        purchaseReturnBillId: "$purchaseReturnBillId",
                        salesReturnBillId: "$salesReturnBillId",
                        paymentAccountId: "$paymentAccountId",
                        receiptAccountId: "$receiptAccountId",
                        journalBillId: "$journalBillId",
                        debitNoteId: "$debitNoteId",
                        creditNoteId: "$creditNoteId",
                        date: "$date",
                        debit: "$debit",
                        credit: "$credit"
                    },
                    doc: { $first: "$$ROOT" }
                }
            },
            {
                $replaceRoot: { newRoot: "$doc" }
            },
            {
                $sort: { date: 1 }
            }
        ]);

        // Populate the necessary references
        await Transaction.populate(allTransactions, [
            { path: 'billId', select: 'billNumber date' },
            { path: 'purchaseBillId', select: 'billNumber date' },
            { path: 'purchaseReturnBillId', select: 'billNumber date' },
            { path: 'salesReturnBillId', select: 'billNumber date' },
            { path: 'paymentAccountId', select: 'paymentNumber date' },
            { path: 'receiptAccountId', select: 'receiptNumber date' },
            { path: 'journalBillId', select: 'voucherNumber date' },
            { path: 'debitNoteId', select: 'noteNumber date' },
            { path: 'creditNoteId', select: 'noteNumber date' },
            { path: 'fiscalYear', select: 'name startDate endDate' }
        ]);

        // Process ageing
        const report = [];
        const receivableTotals = createBucketTemplate();
        const payableTotals = createBucketTemplate();
        const netTotals = createBucketTemplate();

        // for (const account of allAccounts) {
        //     // Calculate opening balance from account's openingBalanceByFiscalYear
        //     let openingBalance = 0;

        //     // Find the opening balance entry for the initial fiscal year
        //     const initialFyOpeningBalance = account.openingBalanceByFiscalYear.find(
        //         ob => ob.fiscalYear && ob.fiscalYear._id.toString() === initialFiscalYear._id.toString()
        //     );

        //     if (initialFyOpeningBalance) {
        //         openingBalance = initialFyOpeningBalance.type === 'Dr'
        //             ? initialFyOpeningBalance.amount
        //             : -initialFyOpeningBalance.amount;
        //     }

        //     // Get all transactions for the account
        //     const accountTransactions = allTransactions.filter(t => 
        //         t.account && t.account.toString() === account._id.toString()
        //     );

        //     // Calculate current net balance from ALL transactions (all fiscal years)
        //     const currentNetBalance = accountTransactions.reduce((sum, txn) => {
        //         return sum + (txn.debit - txn.credit);
        //     }, openingBalance);

        //     // Skip accounts with zero balance in both opening and current
        //     if (Math.abs(openingBalance) < 0.01 && Math.abs(currentNetBalance) < 0.01) continue;

        //     const isReceivable = currentNetBalance > 0;
        //     const buckets = createBucketTemplate();

        //     // Add opening balance to the 'over-120' bucket
        //     buckets['over-120'] += openingBalance;

        //     // Separate transactions into receivables and payables (from all fiscal years)
        //     const receivableItems = [];
        //     const payableItems = [];

        //     for (const txn of accountTransactions.sort((a, b) => new Date(a.date) - new Date(b.date))) {
        //         if (txn.debit > 0) {
        //             receivableItems.push({
        //                 date: txn.date,
        //                 amount: txn.debit,
        //                 originalDate: txn.date,
        //                 fiscalYear: txn.fiscalYear,
        //             });
        //         }
        //         if (txn.credit > 0) {
        //             payableItems.push({
        //                 date: txn.date,
        //                 amount: txn.credit,
        //                 originalDate: txn.date,
        //                 fiscalYear: txn.fiscalYear
        //             });
        //         }
        //     }

        //     // Process receivables (FIFO) across all fiscal years
        //     const unpaidReceivables = [...receivableItems];
        //     for (const payment of accountTransactions
        //         .filter(t => t.credit > 0)
        //         .sort((a, b) => new Date(a.date) - new Date(b.date))) {

        //         let remaining = payment.credit;
        //         while (remaining > 0 && unpaidReceivables.length > 0) {
        //             const oldest = unpaidReceivables[0];
        //             if (oldest.amount <= remaining) {
        //                 remaining -= oldest.amount;
        //                 unpaidReceivables.shift();
        //             } else {
        //                 oldest.amount -= remaining;
        //                 remaining = 0;
        //             }
        //         }
        //     }

        //     // Process payables (FIFO) across all fiscal years
        //     const unpaidPayables = [...payableItems];
        //     for (const payment of accountTransactions
        //         .filter(t => t.debit > 0)
        //         .sort((a, b) => new Date(a.date) - new Date(b.date))) {

        //         let remaining = payment.debit;
        //         while (remaining > 0 && unpaidPayables.length > 0) {
        //             const oldest = unpaidPayables[0];
        //             if (oldest.amount <= remaining) {
        //                 remaining -= oldest.amount;
        //                 unpaidPayables.shift();
        //             } else {
        //                 oldest.amount -= remaining;
        //                 remaining = 0;
        //             }
        //         }
        //     }

        //     // Calculate ageing for remaining items
        //     const calculateAgeing = (items, isReceivable) => {
        //         for (const item of items) {
        //             let ageInDays;
        //             if (companyDateFormat === 'nepali') {
        //                 try {
        //                     const transactionDate = new Date(item.date);
        //                     const currentDateObj = new Date(nepaliDate);
        //                     ageInDays = Math.floor((currentDateObj - transactionDate) / (1000 * 60 * 60 * 24));
        //                 } catch (error) {
        //                     console.error('Error calculating Nepali date difference:', error);
        //                     ageInDays = 0;
        //                 }
        //             } else {
        //                 try {
        //                     const transactionDate = new Date(item.date);
        //                     ageInDays = Math.floor((today - transactionDate) / (1000 * 60 * 60 * 24));
        //                 } catch (error) {
        //                     console.error('Error calculating English date difference:', error);
        //                     ageInDays = 0;
        //                 }
        //             }

        //             // Determine bucket
        //             let bucketKey;
        //             if (ageInDays <= 30) bucketKey = '0-30';
        //             else if (ageInDays <= 60) bucketKey = '30-60';
        //             else if (ageInDays <= 90) bucketKey = '60-90';
        //             else if (ageInDays <= 120) bucketKey = '90-120';
        //             else bucketKey = 'over-120';

        //             // Add to appropriate bucket
        //             if (isReceivable) {
        //                 buckets[bucketKey] += item.amount;
        //             } else {
        //                 buckets[bucketKey] -= item.amount; // Negative for payables
        //             }
        //         }
        //     };

        //     calculateAgeing(unpaidReceivables, true);
        //     calculateAgeing(unpaidPayables, false);

        //     // Calculate account total from buckets
        //     buckets.total = Object.values(buckets).reduce((a, b) => a + b, 0);

        //     // Add to appropriate totals
        //     if (isReceivable) {
        //         updateBucketTotals(receivableTotals, buckets);
        //     } else {
        //         // For payables, we need to store positive amounts in the totals
        //         updateBucketTotals(payableTotals, negateBuckets(buckets));
        //     }
        //     updateBucketTotals(netTotals, buckets);

        //     report.push({
        //         accountName: account.name,
        //         buckets: formatBuckets(buckets),
        //         isReceivable: isReceivable,
        //         netBalance: Math.abs(buckets.total),
        //         openingBalance: openingBalance
        //     });
        // }

        for (const account of allAccounts) {
            // Calculate opening balance from account's openingBalanceByFiscalYear
            let openingBalance = 0;

            // Find the opening balance entry for the initial fiscal year
            const initialFyOpeningBalance = account.openingBalanceByFiscalYear.find(
                ob => ob.fiscalYear && ob.fiscalYear._id.toString() === initialFiscalYear._id.toString()
            );

            if (initialFyOpeningBalance) {
                openingBalance = initialFyOpeningBalance.type === 'Dr'
                    ? initialFyOpeningBalance.amount
                    : -initialFyOpeningBalance.amount;
            }

            // Get all transactions for the account
            const accountTransactions = allTransactions.filter(t =>
                t.account && t.account.toString() === account._id.toString()
            );

            // Calculate current net balance from ALL transactions (all fiscal years)
            const currentNetBalance = accountTransactions.reduce((sum, txn) => {
                return sum + (txn.debit - txn.credit);
            }, openingBalance);

            // Skip accounts with zero balance in both opening and current
            if (Math.abs(openingBalance) < 0.01 && Math.abs(currentNetBalance) < 0.01) continue;

            const isReceivable = currentNetBalance > 0;
            const buckets = createBucketTemplate();

            // Separate transactions into receivables and payables (from all fiscal years)
            const receivableItems = [];
            const payableItems = [];

            for (const txn of accountTransactions.sort((a, b) => new Date(a.date) - new Date(b.date))) {
                if (txn.debit > 0) {
                    receivableItems.push({
                        date: txn.date,
                        amount: txn.debit,
                        originalDate: txn.date,
                        fiscalYear: txn.fiscalYear,
                    });
                }
                if (txn.credit > 0) {
                    payableItems.push({
                        date: txn.date,
                        amount: txn.credit,
                        originalDate: txn.date,
                        fiscalYear: txn.fiscalYear
                    });
                }
            }

            // Process opening balance first
            let remainingOpeningBalance = openingBalance;

            if (remainingOpeningBalance > 0) {
                // Positive opening balance (receivable)
                buckets['over-120'] += remainingOpeningBalance;
            } else if (remainingOpeningBalance < 0) {
                // Negative opening balance (payable)
                buckets['over-120'] += remainingOpeningBalance; // This will be negative
            }

            // Process payments/receipts against opening balance FIRST
            const sortedPayments = accountTransactions
                .filter(t => t.credit > 0 || t.debit > 0)
                .sort((a, b) => new Date(a.date) - new Date(b.date));

            for (const payment of sortedPayments) {
                if (remainingOpeningBalance > 0 && payment.credit > 0) {
                    // Apply payment against receivable opening balance
                    const amountToApply = Math.min(payment.credit, remainingOpeningBalance);
                    remainingOpeningBalance -= amountToApply;
                    buckets['over-120'] -= amountToApply; // Reduce the opening balance bucket

                    // Reduce the payment amount by what was applied to opening balance
                    payment.credit -= amountToApply;
                } else if (remainingOpeningBalance < 0 && payment.debit > 0) {
                    // Apply receipt against payable opening balance
                    const amountToApply = Math.min(payment.debit, Math.abs(remainingOpeningBalance));
                    remainingOpeningBalance += amountToApply;
                    buckets['over-120'] += amountToApply; // Increase (less negative) the opening balance bucket

                    // Reduce the receipt amount by what was applied to opening balance
                    payment.debit -= amountToApply;
                }
            }

            // Now process remaining transactions (after opening balance adjustments)
            const adjustedReceivableItems = [];
            const adjustedPayableItems = [];

            for (const txn of accountTransactions.sort((a, b) => new Date(a.date) - new Date(b.date))) {
                if (txn.debit > 0) {
                    adjustedReceivableItems.push({
                        date: txn.date,
                        amount: txn.debit,
                        originalDate: txn.date,
                        fiscalYear: txn.fiscalYear,
                    });
                }
                if (txn.credit > 0) {
                    adjustedPayableItems.push({
                        date: txn.date,
                        amount: txn.credit,
                        originalDate: txn.date,
                        fiscalYear: txn.fiscalYear
                    });
                }
            }

            // Process receivables (FIFO) with remaining transactions
            const unpaidReceivables = [...adjustedReceivableItems];
            for (const payment of adjustedPayableItems
                .sort((a, b) => new Date(a.date) - new Date(b.date))) {

                let remaining = payment.amount;
                while (remaining > 0 && unpaidReceivables.length > 0) {
                    const oldest = unpaidReceivables[0];
                    if (oldest.amount <= remaining) {
                        remaining -= oldest.amount;
                        unpaidReceivables.shift();
                    } else {
                        oldest.amount -= remaining;
                        remaining = 0;
                    }
                }
            }

            // Process payables (FIFO) with remaining transactions
            const unpaidPayables = [...adjustedPayableItems];
            for (const receipt of adjustedReceivableItems
                .sort((a, b) => new Date(a.date) - new Date(b.date))) {

                let remaining = receipt.amount;
                while (remaining > 0 && unpaidPayables.length > 0) {
                    const oldest = unpaidPayables[0];
                    if (oldest.amount <= remaining) {
                        remaining -= oldest.amount;
                        unpaidPayables.shift();
                    } else {
                        oldest.amount -= remaining;
                        remaining = 0;
                    }
                }
            }

            // Calculate ageing for remaining items
            const calculateAgeing = (items, isReceivable) => {
                for (const item of items) {
                    let ageInDays;
                    if (companyDateFormat === 'nepali') {
                        try {
                            const transactionDate = new Date(item.date);
                            const currentDateObj = new Date(nepaliDate);
                            ageInDays = Math.floor((currentDateObj - transactionDate) / (1000 * 60 * 60 * 24));
                        } catch (error) {
                            console.error('Error calculating Nepali date difference:', error);
                            ageInDays = 0;
                        }
                    } else {
                        try {
                            const transactionDate = new Date(item.date);
                            ageInDays = Math.floor((today - transactionDate) / (1000 * 60 * 60 * 24));
                        } catch (error) {
                            console.error('Error calculating English date difference:', error);
                            ageInDays = 0;
                        }
                    }

                    // Determine bucket
                    let bucketKey;
                    if (ageInDays <= 30) bucketKey = '0-30';
                    else if (ageInDays <= 60) bucketKey = '30-60';
                    else if (ageInDays <= 90) bucketKey = '60-90';
                    else if (ageInDays <= 120) bucketKey = '90-120';
                    else bucketKey = 'over-120';

                    // Add to appropriate bucket
                    if (isReceivable) {
                        buckets[bucketKey] += item.amount;
                    } else {
                        buckets[bucketKey] -= item.amount; // Negative for payables
                    }
                }
            };

            calculateAgeing(unpaidReceivables, true);
            calculateAgeing(unpaidPayables, false);

            // Calculate account total from buckets
            buckets.total = Object.values(buckets).reduce((a, b) => a + b, 0);

            // Add to appropriate totals
            if (isReceivable) {
                updateBucketTotals(receivableTotals, buckets);
            } else {
                // For payables, we need to store positive amounts in the totals
                updateBucketTotals(payableTotals, negateBuckets(buckets));
            }
            updateBucketTotals(netTotals, buckets);

            report.push({
                accountName: account.name,
                buckets: formatBuckets(buckets),
                isReceivable: isReceivable,
                netBalance: Math.abs(buckets.total),
                openingBalance: openingBalance,
                remainingOpeningBalance: remainingOpeningBalance // For debugging
            });
        }

        // Return JSON response for React
        res.json({
            success: true,
            data: {
                report,
                receivableTotals,
                payableTotals,
                netTotals,
                company: {
                    _id: company._id,
                    renewalDate: company.renewalDate,
                    fiscalYear: company.fiscalYear,
                    dateFormat: company.dateFormat
                },
                currentCompany: currentCompany,
                companyDateFormat: companyDateFormat,
                currentFiscalYear: currentFiscalYear,
                initialFiscalYear: initialFiscalYear,
                currentCompanyName: req.session.currentCompanyName
            }
        });

    } catch (err) {
        console.error(err);
        res.status(500).json({
            success: false,
            error: 'Server Error',
            message: err.message
        });
    }
});

// Helper functions
function createBucketTemplate() {
    return { '0-30': 0, '30-60': 0, '60-90': 0, '90-120': 0, 'over-120': 0, total: 0 };
}

function formatBuckets(buckets) {
    return Object.fromEntries(
        Object.entries(buckets).map(([key, val]) => [key, val])
    );
}

function updateBucketTotals(totals, buckets) {
    for (const key in buckets) {
        if (key !== 'total') totals[key] += buckets[key];
    }
    totals.total += buckets.total;
}

function negateBuckets(buckets) {
    const negated = {};
    for (const key in buckets) {
        negated[key] = -buckets[key];
    }
    return negated;
}

module.exports = router;