import express from "express";
import fs from "fs";
import { 
  loginMember, 
  getCurrentMember, 
  logoutMember,
  updateMemberAddress,
  updateMemberIdentity,
} from "../controllers/member/auth.controller.js";
import { 
  getMemberSavings, 
  createMemberSavingHandler,
  getMemberSavingById,
  getMemberSavingsSummary 
} from "../controllers/member/savings.controller.js";
import {
  createMongooseMemberSavingsSubmission,
} from "../modules/savings/infrastructure/mongooseMemberSavingsSubmission.js";
import { verifyMemberToken } from "../middlewares/memberAuth.middleware.js";
import { acceptMemberRiplController } from "../controllers/member/ripl.controller.js";
import { requireCurrentRiplAcceptance } from "../services/ripl.service.js";
import {
  getMemberSavingsWithdrawalState,
  submitMemberSavingsWithdrawal,
  streamMemberSavingsWithdrawalProof,
} from "../controllers/member/savingsWithdrawal.controller.js";
import { getAuthenticatedMemberInvoices } from "../controllers/admin/invoice.controller.js";
import multer from "multer";
import loanRoutes from "./member/loan.routes.js";
import danaDaruratRoutes from "./member/danaDarurat.routes.js";

const router = express.Router();
const createMemberSaving = createMemberSavingHandler(
  createMongooseMemberSavingsSubmission(),
);

import path from "path";
import { ensureUploadsSubdirs } from "../utils/uploadsDir.js";

// Ensure upload directory exists
const { simpanan: simpananDir } = ensureUploadsSubdirs();

// Configure multer for file uploads (same as admin savings)
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, simpananDir + path.sep);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    // Format: bukti-{timestamp}-{random}-{originalname}
    cb(
      null,
      "bukti-" +
        uniqueSuffix +
        "-" +
        file.originalname
    );
  },
});

// File filter - Accept images, PDF, and Word documents
const fileFilter = (req, file, cb) => {
  const allowedTypes = /jpeg|jpg|png|gif|pdf|doc|docx/;
  const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
  const allowedMimes = [
    'image/jpeg', 'image/jpg', 'image/png', 'image/gif',
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ];
  const mimetype = allowedMimes.includes(file.mimetype);

  if (extname || mimetype) {
    return cb(null, true);
  }
  cb(new Error("Only images (JPG, PNG, GIF), PDF, and Word documents are allowed"));
};

const upload = multer({ 
  storage: storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB limit
  fileFilter: fileFilter
});

// Authentication routes
router.post("/auth/login", loginMember);
router.post("/auth/logout", verifyMemberToken, logoutMember);
router.get("/auth/me", verifyMemberToken, getCurrentMember);
router.patch("/profile/address", verifyMemberToken, updateMemberAddress);
router.patch("/profile/identity", verifyMemberToken, updateMemberIdentity);
router.get("/invoices", verifyMemberToken, getAuthenticatedMemberInvoices);
router.post("/ripl-acceptance", verifyMemberToken, acceptMemberRiplController);
// Savings routes
router.get("/savings", verifyMemberToken, requireCurrentRiplAcceptance, getMemberSavings);
router.post("/savings", verifyMemberToken, requireCurrentRiplAcceptance, upload.single("proofFile"), createMemberSaving);
router.get("/savings/summary", verifyMemberToken, requireCurrentRiplAcceptance, getMemberSavingsSummary);
router.get("/savings/:id", verifyMemberToken, requireCurrentRiplAcceptance, getMemberSavingById);
router.get("/savings-withdrawals/current", verifyMemberToken, requireCurrentRiplAcceptance, getMemberSavingsWithdrawalState);
router.post("/savings-withdrawals", verifyMemberToken, requireCurrentRiplAcceptance, submitMemberSavingsWithdrawal);
router.get("/savings-withdrawals/:id/proofs/:proofId", verifyMemberToken, requireCurrentRiplAcceptance, streamMemberSavingsWithdrawalProof);

// Loan routes
router.use("/loans", loanRoutes);
router.use("/dana-darurat", danaDaruratRoutes);

export default router;
