import express from "express";
import fs from "fs";
import { 
  loginUser, 
  registerUser, 
  getCurrentUser, 
  logoutUser 
} from "../controllers/admin/auth.controller.js";
import { getDashboardStats } from "../controllers/admin/dashboard.controller.js";
import { 
  getAllProducts, 
  getProductById, 
  createProduct, 
  updateProduct, 
  deleteProduct, 
  toggleProductStatus 
} from "../controllers/admin/product.controller.js";
import { 
  getAllMembers, 
  getMemberByUuid, 
  createMember, 
  updateMember, 
  deleteMember,
  markAsCompleted,
  unmarkAsCompleted,
  verifyMember,
  unverifyMember,
  approveMemberAddress,
  rejectMemberAddress,
  approveMemberIdentity,
  rejectMemberIdentity,
  rejectMemberRegistration,
  getRegistrationRejectionHistory,
  getMemberRegistrationRejectionHistory,
  getPendingCount,
  exportMembersExcel,
  migrateExistingMembers
} from "../controllers/admin/member.controller.js";
import { 
  getAllSavings, 
  getSavingsById, 
  createSavingsHandler,
  updateSavingsHandler,
  deleteSavingsHandler,
  getLastInstallmentPeriod 
} from "../controllers/admin/savings.controller.js";
import {
  createMongooseAdminSavingsCreator,
} from "../modules/savings/infrastructure/mongooseAdminSavingsCreator.js";
import {
  createMongooseAdminSavingsDeletion,
} from "../modules/savings/infrastructure/mongooseAdminSavingsDeletion.js";
import {
  createMongooseAdminSavingsUpdate,
} from "../modules/savings/infrastructure/mongooseAdminSavingsUpdate.js";
import { 
  createSavingsApprovalHandlers,
  getSavingsPeriodSummary 
} from "../controllers/admin/savingsApproval.controller.js";
import {
  createMongooseSavingsReviewWorkflow,
} from "../modules/savings/infrastructure/mongooseSavingsReviewWorkflow.js";
import {
  getDonationOverview,
  getDonationCampaigns,
  createDonationCampaign,
  updateDonationCampaign,
  activateDonationCampaign,
  deleteDonationCampaign,
  getDonations,
  approveDonation,
  rejectDonation,
  deleteDonation,
} from "../controllers/admin/donation.controller.js";
// Danger Zone is intentionally disabled; keep this import commented for possible future use.
// import { clearAllData } from "../controllers/admin/system.controller.js";
import { verifyToken, requireAdmin } from "../middlewares/auth.middleware.js";
import { requireFeaturePermission } from "../middlewares/permission.middleware.js";
import {
  getSavingsWithdrawalSettings,
  updateSavingsWithdrawalSettings,
  listSavingsWithdrawals,
  getSavingsWithdrawalDetail,
  setSavingsWithdrawalBankFee,
  recordLegacySavingsWithdrawal,
} from "../controllers/admin/savingsWithdrawal.controller.js";
import multer from "multer";
import productUpgradeRoutes from "./admin/productUpgrade.routes.js";
import loanRoutes from "./loan.routes.js";
import loanPaymentRoutes from "./loanPayment.routes.js";
import loanProductRoutes from "./loanProduct.routes.js";
import operatorRoutes from "./operator.routes.js";
import danaDaruratRoutes from "./danaDarurat.routes.js";
import coaRoutes from "./coa.routes.js";
import transactionRoutes from "./transaction.routes.js";
import journalEntryRoutes from "./journalEntry.routes.js";
import reconciliationRoutes from "./reconciliation.routes.js";
import salesTaxRoutes from "./salesTax.routes.js";
import reportsRoutes from "./reports.routes.js";
import expenseRoutes from "./expense.routes.js";
import financeExportRoutes from "./financeExport.routes.js";
import invoiceRoutes from "./invoice.routes.js";
import invoiceProductRoutes from "./invoiceProduct.routes.js";
import tosRoutes from "./tos.routes.js";
import riplMasterRoutes from "./riplMaster.routes.js";
import {
  getAccountsByType,
  getAccountDetail,
  createAccount,
  updateAccount,
  deleteAccount,
  getSubmenusLegacy,
} from "../controllers/admin/coa.controller.js";

import path from "path";
import { ensureUploadsSubdirs, getUploadsDir } from "../utils/uploadsDir.js";

// Ensure upload directory exists
const { simpanan: simpananDir } = ensureUploadsSubdirs();

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, simpananDir + path.sep);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, 'bukti-' + uniqueSuffix + '-' + file.originalname);
  }
});

const upload = multer({ storage: storage });

const { expensePaymentProofs: withdrawalProofDir } = ensureUploadsSubdirs();
const withdrawalProofUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, withdrawalProofDir),
    filename: (_req, file, cb) => cb(null, `WD_${Date.now()}_${Math.random().toString(36).slice(2, 9)}${path.extname(file.originalname || "")}`),
  }),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
    cb(allowed.includes(file.mimetype) ? null : new Error("Bukti harus berupa JPG, PNG, WEBP, atau PDF."), allowed.includes(file.mimetype));
  },
});

const router = express.Router();
router.use("/", riplMasterRoutes);
const createSavings = createSavingsHandler(createMongooseAdminSavingsCreator());
const updateSavings = updateSavingsHandler(createMongooseAdminSavingsUpdate());
const deleteSavings = deleteSavingsHandler(createMongooseAdminSavingsDeletion());
const {
  approveSavings,
  rejectSavings,
  markAsPartial,
} = createSavingsApprovalHandlers(createMongooseSavingsReviewWorkflow());

// Authentication routes
router.post("/auth/login", loginUser);
router.post("/auth/register", registerUser);
router.post("/auth/logout", verifyToken, logoutUser);
router.get("/auth/me", verifyToken, getCurrentUser);

// Dashboard routes
router.get("/dashboard", verifyToken, getDashboardStats);

// Product management routes
router.get("/products", verifyToken, getAllProducts);
router.get("/products/:id", verifyToken, getProductById);
router.post("/products", verifyToken, createProduct);
router.put("/products/:id", verifyToken, updateProduct);
router.delete("/products/:id", verifyToken, deleteProduct);
router.patch("/products/:id/toggle-status", verifyToken, toggleProductStatus);
// Member management routes
router.get("/members/export", verifyToken, exportMembersExcel);
router.get("/member-registration-rejections", verifyToken, getRegistrationRejectionHistory);
router.get("/members", verifyToken, getAllMembers);
router.get("/members/pending-count", verifyToken, getPendingCount);
router.post("/members/migrate-verified", verifyToken, migrateExistingMembers);
router.get("/members/:uuid", verifyToken, getMemberByUuid);
router.post("/members", verifyToken, createMember);
router.put("/members/:uuid", verifyToken, updateMember);
router.delete("/members/:uuid", verifyToken, deleteMember);
router.patch("/members/:uuid/complete", verifyToken, markAsCompleted);
router.patch("/members/:uuid/uncomplete", verifyToken, unmarkAsCompleted);
router.patch("/members/:uuid/verify", verifyToken, verifyMember);
router.patch("/members/:uuid/unverify", verifyToken, unverifyMember);
router.patch("/members/:uuid/reject", verifyToken, rejectMemberRegistration);
router.get("/members/:uuid/registration-rejections", verifyToken, getMemberRegistrationRejectionHistory);
router.patch("/members/:uuid/address/approve", verifyToken, approveMemberAddress);
router.patch("/members/:uuid/address/reject", verifyToken, rejectMemberAddress);
router.patch("/members/:uuid/identity/approve", verifyToken, approveMemberIdentity);
router.patch("/members/:uuid/identity/reject", verifyToken, rejectMemberIdentity);

// Savings management routes
router.get(
  "/savings",
  verifyToken,
  requireFeaturePermission("simpanan", "view"),
  getAllSavings,
);
router.get(
  "/savings/:id",
  verifyToken,
  requireFeaturePermission("simpanan", "view"),
  getSavingsById,
);
router.post(
  "/savings",
  verifyToken,
  requireFeaturePermission("simpanan", "create"),
  upload.single("proofFile"),
  createSavings,
);
router.put(
  "/savings/:id",
  verifyToken,
  requireFeaturePermission("simpanan", "edit"),
  upload.single("proofFile"),
  updateSavings,
);
router.delete(
  "/savings/:id",
  verifyToken,
  requireFeaturePermission("simpanan", "delete"),
  deleteSavings,
);
router.get(
  "/savings/check-period/:memberId/:productId",
  verifyToken,
  requireFeaturePermission("simpanan", "view"),
  getLastInstallmentPeriod,
);

// Savings approval/rejection routes
router.patch(
  "/savings/:id/approve",
  verifyToken,
  requireFeaturePermission("simpanan", "edit", { allowSavingsCoaOnly: false }),
  approveSavings,
);
router.patch(
  "/savings/:id/reject",
  verifyToken,
  requireFeaturePermission("simpanan", "edit", { allowSavingsCoaOnly: false }),
  rejectSavings,
);
router.patch(
  "/savings/:id/partial",
  verifyToken,
  requireFeaturePermission("simpanan", "edit", { allowSavingsCoaOnly: false }),
  markAsPartial,
);
router.get(
  "/savings/period-summary/:memberId/:productId/:installmentPeriod",
  verifyToken,
  requireFeaturePermission("simpanan", "view"),
  getSavingsPeriodSummary,
);

// Savings closure/withdrawal requests.
router.get("/savings-withdrawals/settings", verifyToken, requireAdmin, getSavingsWithdrawalSettings);
router.put("/savings-withdrawals/settings", verifyToken, requireAdmin, updateSavingsWithdrawalSettings);
router.post(
  "/savings-withdrawals/legacy/:uuid",
  verifyToken,
  requireFeaturePermission("simpanan", "edit", { allowSavingsCoaOnly: false }),
  withdrawalProofUpload.single("proofFile"),
  recordLegacySavingsWithdrawal,
);
router.get(
  "/savings-withdrawals",
  verifyToken,
  requireFeaturePermission("simpanan", "view", { allowSavingsCoaOnly: false }),
  listSavingsWithdrawals,
);
router.get(
  "/savings-withdrawals/:id",
  verifyToken,
  requireFeaturePermission("simpanan", "view", { allowSavingsCoaOnly: false }),
  getSavingsWithdrawalDetail,
);
router.patch(
  "/savings-withdrawals/:id/bank-fee",
  verifyToken,
  requireFeaturePermission("expenses", "edit"),
  setSavingsWithdrawalBankFee,
);

// Donation routes
router.get("/donations/overview", verifyToken, getDonationOverview);
router.get("/donations", verifyToken, getDonations);
router.patch("/donations/:id/approve", verifyToken, approveDonation);
router.patch("/donations/:id/reject", verifyToken, rejectDonation);
router.delete("/donations/:id", verifyToken, deleteDonation);
router.get("/donation-campaigns", verifyToken, getDonationCampaigns);
router.post("/donation-campaigns", verifyToken, createDonationCampaign);
router.put("/donation-campaigns/:id", verifyToken, updateDonationCampaign);
router.patch("/donation-campaigns/:id/activate", verifyToken, activateDonationCampaign);
router.delete("/donation-campaigns/:id", verifyToken, deleteDonationCampaign);

// Product upgrade routes
router.use("/product-upgrade", productUpgradeRoutes);

// Loan routes
router.use("/loans", loanRoutes);
router.use("/loan-payments", loanPaymentRoutes);
router.use("/loan-products", loanProductRoutes);
router.use("/dana-darurat", danaDaruratRoutes);

// Operator management routes (admin only)
router.use("/operators", verifyToken, requireAdmin, operatorRoutes);


// Accounting routes
router.use("/coa", verifyToken, coaRoutes);
router.use("/transactions", verifyToken, transactionRoutes);
router.use("/journal-entries", verifyToken, journalEntryRoutes);
router.use("/reconciliation", verifyToken, reconciliationRoutes);
router.use("/sales-tax", verifyToken, salesTaxRoutes);
router.use("/reports", verifyToken, reportsRoutes);
router.use("/expenses", verifyToken, expenseRoutes);
router.use("/finance/export", verifyToken, financeExportRoutes);
router.use("/invoice-products", verifyToken, invoiceProductRoutes);
router.use("/invoices", verifyToken, invoiceRoutes);
router.use("/tos", verifyToken, tosRoutes);

// Legacy compatibility routes (samitbank-style path naming)
router.get("/chart-of-accounts", verifyToken, getAccountsByType);
router.get("/chart-of-accounts/create", verifyToken, getAccountsByType);
router.post("/chart-of-accounts/create", verifyToken, createAccount);
router.get("/chart-of-accounts/edit/:id", verifyToken, getAccountDetail);
router.post("/chart-of-accounts/edit/:id", verifyToken, updateAccount);
router.get("/chart-of-accounts/delete/:id", verifyToken, deleteAccount);
router.post("/chart-of-accounts/delete/:id", verifyToken, deleteAccount);
router.post("/chart-of-accounts/getSubmenus", verifyToken, getSubmenusLegacy);
router.get("/chart-of-accounts/:type", verifyToken, getAccountsByType);

// System routes (danger zone)
// Disabled: the bulk-delete endpoint must not be registered or callable.
// router.post("/system/clear-all", verifyToken, requireAdmin, clearAllData);

export default router;
