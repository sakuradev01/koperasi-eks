import express from "express";
import {
  getProfitLoss,
  filterProfitLoss,
  exportProfitLossCsv,
  getBalanceSheet,
  filterBalanceSheet,
  exportBalanceSheetCsv,
  getCashFlow,
  filterCashFlow,
  exportCashFlowCsv,
  checkBalanceSheetSplits,
  getAccountTransactionsReport,
  filterAccountTransactionsReport,
  exportAccountTransactionsCsv,
  getAgedReceivables,
} from "../controllers/admin/reports.controller.js";
import {
  getInvoiceProjectionReport,
} from "../controllers/admin/invoiceProjectionReport.controller.js";
import {
  getSavingsWithdrawalMonthlyReport,
} from "../controllers/admin/savingsWithdrawalReport.controller.js";
import { requireFeaturePermission } from "../middlewares/permission.middleware.js";

const router = express.Router();

// Profit & Loss
router.get("/profit-loss", getProfitLoss);
router.post("/profit-loss/filter", filterProfitLoss);
router.get("/profit-loss/export-csv", exportProfitLossCsv);

// Balance Sheet
router.get("/balance-sheet", getBalanceSheet);
router.post("/balance-sheet/filter", filterBalanceSheet);
router.get("/balance-sheet/export-csv", exportBalanceSheetCsv);
router.get("/balance-sheet/check-splits", checkBalanceSheetSplits);

// Cash Flow
router.get("/cash-flow", getCashFlow);
router.post("/cash-flow/filter", filterCashFlow);
router.get("/cash-flow/export-csv", exportCashFlowCsv);

// Account Transactions
router.get("/account-transactions", getAccountTransactionsReport);
router.post("/account-transactions/filter", filterAccountTransactionsReport);
router.get("/account-transactions/export-csv", exportAccountTransactionsCsv);

// Aged Receivables
router.get("/aged-receivables", getAgedReceivables);

// Monthly savings withdrawal pattern
router.get(
  "/savings-withdrawals",
  requireFeaturePermission("reports", "view"),
  getSavingsWithdrawalMonthlyReport,
);

// Invoice payment projections
router.get(
  "/invoice-projections",
  requireFeaturePermission("reports", "view"),
  getInvoiceProjectionReport,
);

export default router;
