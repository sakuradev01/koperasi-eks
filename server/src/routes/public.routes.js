import express from "express";
const router = express.Router();
import { Member } from "../models/member.model.js";
import { User } from "../models/user.model.js";
import { Product } from "../models/product.model.js";
import { Savings } from "../models/savings.model.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import multer from "multer";
import path from "path";
import { ensureUploadsSubdirs, saveBase64ImageToFile } from "../utils/uploadsDir.js";
import {
  getDonationOverview,
  createDonation,
  createCheckoutIntent,
} from "../controllers/public/donation.controller.js";
import {
  getPublicInvoiceByNumber,
  getPublicMemberInvoicesByUuid,
} from "../controllers/admin/invoice.controller.js";
import {
  getEffectiveRegistrationStatus,
  isStudentRegistration,
  summarizeRegistrationDocuments,
  validateRegistrationPayload,
} from "../utils/memberRegistration.js";
import { calculateSavingsSchedule, PAID_SAVINGS_STATUSES } from "../services/savingsSchedule.service.js";
import {
  getEffectiveMembershipStatus,
  getMembershipStatusMessage,
} from "../utils/membershipStatus.js";
import { getPublicActiveRipl } from "../controllers/member/ripl.controller.js";
import { getMemberRiplState, hashRiplContent } from "../services/ripl.service.js";
import { RiplMaster } from "../models/riplMaster.model.js";
import { MemberRiplAcceptance } from "../models/memberRiplAcceptance.model.js";

const { donasi: donasiDir } = ensureUploadsSubdirs();

const donationStorage = multer.diskStorage({
  destination: function destination(req, file, cb) {
    cb(null, donasiDir + path.sep);
  },
  filename: function filename(req, file, cb) {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    cb(null, "donasi-" + uniqueSuffix + "-" + file.originalname);
  },
});

const donationUpload = multer({
  storage: donationStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
});

router.get("/ripl/active", getPublicActiveRipl);
router.get("/invoices/:invoiceNumber", getPublicInvoiceByNumber);
router.get("/member-invoices/:uuid", getPublicMemberInvoicesByUuid);

const isBlankAddress = (value) => !String(value || "").trim();

const getPublicAddressState = (member) => ({
  completeAddress: member.completeAddress || "",
  addressUpdateStatus: member.addressUpdateStatus || "none",
  addressUpdateRequestedAt: member.addressUpdateRequestedAt || null,
  addressUpdateVerifiedAt: member.addressUpdateVerifiedAt || null,
  requiresAddressCompletion:
    member.isVerified &&
    (isBlankAddress(member.completeAddress) ||
      (member.addressUpdateStatus || "none") === "pending"),
});

const registrationPayloadFields = [
  "uuid",
  "name",
  "gender",
  "email",
  "phone",
  "birthPlace",
  "birthDate",
  "nik",
  "completeAddress",
  "accountNumber",
  "bankName",
  "accountHolderName",
  "productId",
  "signatureImage",
  "ktpImage",
  "selfieImage",
  "livenessLeftImage",
  "livenessRightImage",
  "faceMatchScore",
  "riplText",
  "riplVersion",
  "riplAgreedAt",
];

const pickRegistrationPayload = (body = {}) =>
  Object.fromEntries(registrationPayloadFields.map((field) => [field, body[field]]));

const hasCompleteIdentityDocuments = (payload) => {
  const summary = summarizeRegistrationDocuments(payload);
  return summary.ktp && summary.selfie && summary.livenessLeft && summary.livenessRight;
};

const registrationValidationError = (validation) => ({
  success: false,
  code: "REGISTRATION_DOCS_REQUIRED",
  fields: validation.errors,
  message: "Lengkapi seluruh data, rekening, tanda tangan, dan dokumen KTP/selfie/liveness sebelum mengirim pendaftaran.",
});

const registrationDocumentFileNames = {
  ktpImage: "ktp",
  selfieImage: "selfie",
  livenessLeftImage: "liveness-left",
  livenessRightImage: "liveness-right",
  signatureImage: "signature",
};

/**
 * Keep original evidence bytes intact, but store them on disk instead of in a
 * MongoDB document. A phone can produce several megabytes per photo; storing
 * all five data URLs in one document can exceed MongoDB's 16 MB document limit.
 */
const persistRegistrationDocuments = (payload, uuid) => {
  const persisted = { ...payload };
  for (const [field, suffix] of Object.entries(registrationDocumentFileNames)) {
    const original = String(payload[field] || "").trim();
    const stored = saveBase64ImageToFile(payload[field], "members", `${uuid}-${suffix}`);
    if (/^data:/i.test(original) && /^data:/i.test(String(stored || "").trim())) {
      const error = new Error(`Dokumen ${field} gagal disimpan tanpa mengubah file asli.`);
      error.code = "REGISTRATION_DOCUMENT_STORAGE_FAILED";
      throw error;
    }
    persisted[field] = stored;
  }
  return persisted;
};

// Public API untuk integrasi eksternal (tanpa auth)
// GET /api/public/savings - Ambil semua data savings dengan detail lengkap
const getPublicSavings = asyncHandler(async (req, res) => {
  try {
    const savings = await Savings.find({ status: "Approved" })
      .populate({
        path: "memberId",
        select: "uuid name gender phone city",
        populate: {
          path: "user",
          select: "username"
        }
      })
      .populate({
        path: "productId",
        select: "title depositAmount returnProfit termDuration description"
      })
      .sort({ createdAt: -1 });

    // Format data untuk konsumsi eksternal
    const formattedSavings = savings.map(saving => ({
      id: saving._id,
      uuid: saving.uuid,
      member: {
        uuid: saving.memberId?.uuid,
        name: saving.memberId?.name,
        gender: saving.memberId?.gender,
        phone: saving.memberId?.phone,
        city: saving.memberId?.city,
        username: saving.memberId?.user?.username
      },
      product: {
        title: saving.productId?.title,
        depositAmount: saving.productId?.depositAmount,
        returnProfit: saving.productId?.returnProfit,
        termDuration: saving.productId?.termDuration,
        description: saving.productId?.description
      },
      amount: saving.amount,
      installmentPeriod: saving.installmentPeriod,
      savingsDate: saving.savingsDate,
      type: saving.type,
      status: saving.status,
      description: saving.description,
      createdAt: saving.createdAt,
      updatedAt: saving.updatedAt
    }));

    res.status(200).json({
      success: true,
      message: "Data savings berhasil diambil",
      data: formattedSavings,
      total: formattedSavings.length
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Gagal mengambil data savings",
      error: error.message
    });
  }
});

// GET /api/public/members - Ambil semua data anggota
const getPublicMembers = asyncHandler(async (req, res) => {
  try {
    const members = await Member.find()
      .populate("user", "username")
      .populate("product", "title depositAmount returnProfit termDuration")
      .sort({ createdAt: -1 });

    // Calculate total savings for each member
    const membersWithSavings = await Promise.all(
      members.map(async (member) => {
        const approvedSavings = await Savings.find({
          memberId: member._id,
          type: "Setoran",
          status: "Approved",
        });

        const totalSavings = approvedSavings.reduce(
          (sum, saving) => sum + saving.amount,
          0
        );

        return {
          id: member._id,
          uuid: member.uuid,
          name: member.name,
          gender: member.gender,
          phone: member.phone,
          city: member.city,
          completeAddress: member.completeAddress,
          username: member.user?.username,
          product: member.product ? {
            title: member.product.title,
            depositAmount: member.product.depositAmount,
            returnProfit: member.product.returnProfit,
            termDuration: member.product.termDuration
          } : null,
          totalSavings: totalSavings,
          createdAt: member.createdAt,
          updatedAt: member.updatedAt
        };
      })
    );

    res.status(200).json({
      success: true,
      message: "Data anggota berhasil diambil",
      data: membersWithSavings,
      total: membersWithSavings.length
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Gagal mengambil data anggota",
      error: error.message
    });
  }
});

// GET /api/public/products - Ambil semua data produk
const getPublicProducts = asyncHandler(async (req, res) => {
  try {
    const products = await Product.find({ isActive: true })
      .sort({ createdAt: -1 });

    const formattedProducts = products.map(product => ({
      id: product._id,
      title: product.title,
      depositAmount: product.depositAmount,
      returnProfit: product.returnProfit,
      termDuration: product.termDuration,
      description: product.description,
      isActive: product.isActive,
      createdAt: product.createdAt,
      updatedAt: product.updatedAt
    }));

    res.status(200).json({
      success: true,
      message: "Data produk berhasil diambil",
      data: formattedProducts,
      total: formattedProducts.length
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Gagal mengambil data produk",
      error: error.message
    });
  }
});

// GET /api/public/summary - Ambil ringkasan data
const getPublicSummary = asyncHandler(async (req, res) => {
  try {
    const totalMembers = await Member.countDocuments();
    const totalProducts = await Product.countDocuments({ isActive: true });
    
    const approvedSavings = await Savings.find({
      type: "Setoran",
      status: "Approved"
    });
    
    const approvedWithdrawals = await Savings.find({
      type: "Penarikan", 
      status: "Approved"
    });

    const totalSavings = approvedSavings.reduce((sum, s) => sum + s.amount, 0);
    const totalWithdrawals = approvedWithdrawals.reduce((sum, s) => sum + s.amount, 0);
    const balance = totalSavings - totalWithdrawals;

    res.status(200).json({
      success: true,
      message: "Ringkasan data berhasil diambil",
      data: {
        totalMembers,
        totalProducts,
        totalSavings,
        totalWithdrawals,
        balance,
        totalTransactions: approvedSavings.length + approvedWithdrawals.length
      }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Gagal mengambil ringkasan data",
      error: error.message
    });
  }
});

// GET /api/public/member/:uuid - Ambil data member berdasarkan UUID dengan detail lengkap
const getMemberByUuid = asyncHandler(async (req, res) => {
  try {
    const { uuid } = req.params;
    
    // Cari member berdasarkan UUID
    const member = await Member.findOne({ uuid })
      .populate("user", "username")
      .populate("product", "title depositAmount returnProfit termDuration description");
    
    if (!member) {
      return res.status(404).json({
        success: false,
        message: "Member dengan UUID tersebut tidak ditemukan"
      });
    }

    // Ambil semua savings untuk member ini
    const savings = await Savings.find({ 
      memberId: member._id,
      status: "Approved" 
    })
    .populate("productId", "title depositAmount returnProfit termDuration")
    .sort({ createdAt: -1 });

    // Hitung total setoran dan penarikan
    const totalSetoran = savings
      .filter(s => s.type === "Setoran")
      .reduce((sum, s) => sum + s.amount, 0);
    
    const totalPenarikan = savings
      .filter(s => s.type === "Penarikan")
      .reduce((sum, s) => sum + s.amount, 0);

    const saldo = totalSetoran - totalPenarikan;

    // Format response
    const response = {
      member: {
        uuid: member.uuid,
        name: member.name,
        gender: member.gender,
        phone: member.phone,
        city: member.city,
        completeAddress: member.completeAddress,
        username: member.user?.username
      },
      product: member.product ? {
        title: member.product.title,
        depositAmount: member.product.depositAmount,
        returnProfit: member.product.returnProfit,
        termDuration: member.product.termDuration,
        description: member.product.description
      } : null,
      savings: {
        totalSetoran: totalSetoran,
        totalPenarikan: totalPenarikan,
        saldo: saldo,
        totalTransaksi: savings.length,
        riwayat: savings.map(s => ({
          uuid: s.uuid,
          amount: s.amount,
          installmentPeriod: s.installmentPeriod,
          savingsDate: s.savingsDate,
          type: s.type,
          status: s.status,
          description: s.description,
          product: s.productId ? {
            title: s.productId.title,
            depositAmount: s.productId.depositAmount,
            returnProfit: s.productId.returnProfit,
            termDuration: s.productId.termDuration
          } : null,
          createdAt: s.createdAt
        }))
      }
    };

    res.status(200).json({
      success: true,
      message: "Data member berhasil diambil",
      data: response
    });

  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Gagal mengambil data member",
      error: error.message
    });
  }
});

// GET /api/public/student-dashboard/:uuid - Student Dashboard Savings by UUID (Public)
const getStudentDashboardSavings = asyncHandler(async (req, res) => {
  try {
    const { uuid } = req.params;

    if (!uuid) {
      return res.status(400).json({
        success: false,
        message: "Member UUID wajib diisi"
      });
    }

    // Find member by UUID
    const member = await Member.findOne({ uuid })
      .populate('productId')
      .populate('currentUpgradeId');
    
    if (!member) {
      return res.status(404).json({
        success: false,
        message: "Kamu belum menjadi bagian dari anggota koperasi"
      });
    }

    const riplState = await getMemberRiplState(member.uuid, member);
    if (riplState.reacceptanceRequired) {
      return res.status(409).json({
        success: false,
        code: "RIPL_REACCEPTANCE_REQUIRED",
        requiredVersion: riplState.requiredVersionKey,
        message: "Setujui RIPL terbaru terlebih dahulu untuk melanjutkan akses tabungan.",
      });
    }

    if (getEffectiveMembershipStatus(member) !== "active") {
      return res.status(200).json([]);
    }

    if (!member.productId) {
      return res.status(404).json({
        success: false,
        message: "Member belum memiliki produk simpanan yang dipilih"
      });
    }


    // Get product details (tenor/term duration)
    const product = member.productId;

    // Use the same Approved + Partial + carry-credit calculation as the
    // authenticated student path. This endpoint is legacy, but old clients
    // still call it, so it must not return a different schedule.
    const depositHistory = await Savings.find({ 
      memberId: member._id,
      type: "Setoran",
      status: { $in: PAID_SAVINGS_STATUSES }
    }).select('installmentPeriod amount proofFile status productId');

    const schedule = calculateSavingsSchedule({
      termDuration: product.termDuration,
      baseDeposit: product.depositAmount,
      upgrade: member.currentUpgradeId,
      savings: depositHistory,
    });

    // Map deposit history by installment period
    const realizationAmountMap = {};
    const realizationProofFileMap = {};
    
    depositHistory.forEach(deposit => {
      realizationAmountMap[deposit.installmentPeriod] =
        (realizationAmountMap[deposit.installmentPeriod] || 0) + deposit.amount;
      if (deposit.proofFile) {
        realizationProofFileMap[deposit.installmentPeriod] = deposit.proofFile;
      }
    });

    // Generate projection data for all periods
    const delivered = [];
    const startDate = member.savingsStartDate
      ? new Date(member.savingsStartDate)
      : new Date(member.createdAt);
    
    for (let i = 1; i <= product.termDuration; i++) {
      const period = schedule.periods[i - 1];
      // Period 1 follows savingsStartDate; do not shift the schedule by the
      // current date on every request.
      const projectionDate = new Date(startDate.getFullYear(), startDate.getMonth() + i - 1, 1);
      const dateProjection = projectionDate.toLocaleDateString('en-US', { 
        month: 'long', 
        year: 'numeric' 
      });

      delivered.push({
        installment_period: i,
        projection: String(period?.effectiveTarget ?? product.depositAmount),
        dateProjection: dateProjection,
        realization: realizationAmountMap[i] ? realizationAmountMap[i].toString() : 0,
        payment_proof: realizationProofFileMap[i] || 0,
        remaining: period?.remaining ?? 0,
        creditApplied: period?.creditApplied ?? 0,
        isFullyPaid: Boolean(period?.isFullyPaid),
        displayStatus: period?.status || "Belum Bayar",
      });
    }

    res.status(200).json(delivered);

  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Gagal mengambil data dashboard student",
      error: error.message
    });
  }
});

// POST /api/public/register-koperasi - Student dashboard registration
const registerKoperasi = asyncHandler(async (req, res) => {
  try {
    const payload = pickRegistrationPayload(req.body);
    const activeRipl = await RiplMaster.findOne({ status: "active" }).lean();
    if (!activeRipl) {
      return res.status(503).json({ success: false, code: "RIPL_NOT_CONFIGURED", message: "Pendaftaran belum dapat diproses karena RIPL aktif belum dikonfigurasi." });
    }
    if (payload.riplVersion !== activeRipl.versionKey || hashRiplContent(payload.riplText) !== activeRipl.contentHash) {
      return res.status(409).json({ success: false, code: "RIPL_VERSION_MISMATCH", message: "RIPL terbaru berubah. Muat ulang formulir, baca versi aktif, lalu setujui kembali." });
    }
    const {
      uuid,
      name,
      gender,
      email,
      phone,
      birthPlace,
      birthDate,
      nik,
      completeAddress,
      accountNumber,
      bankName,
      accountHolderName,
      productId,
      faceMatchScore,
    } = payload;

    const validation = validateRegistrationPayload(payload);
    if (!validation.valid) {
      return res.status(422).json(registrationValidationError(validation));
    }

    // Check if UUID already registered
    const existingMember = await Member.findOne({ uuid });
    if (existingMember) {
      return res.status(400).json({
        success: false,
        message: "UUID sudah terdaftar sebagai anggota koperasi",
        isAlreadyRegistered: true,
        isVerified: existingMember.isVerified,
      });
    }

    // Validate productId if provided
    if (productId) {
      const product = await Product.findById(productId);
      if (!product || !product.isActive) {
        return res.status(400).json({
          success: false,
          message: "Produk simpanan tidak valid atau tidak aktif",
        });
      }
    }

    const persistedDocuments = persistRegistrationDocuments(payload, uuid);

    // Generate UUID for user account
    const generateUserUUID = () => {
      const timestamp = Date.now().toString();
      const random = Math.random().toString(36).substring(2, 8);
      return `USER_${timestamp}_${random}`;
    };

    // Generate username based on name
    const generateUsername = (name) => {
      const cleanName = name.toLowerCase().replace(/\s+/g, "");
      const timestamp = Date.now().toString().slice(-6);
      return `${cleanName}_${timestamp}`;
    };

    // Create user account
    const username = generateUsername(name);
    const user = new User({
      username,
      password: "member123",
      name,
      role: "staff",
      uuid: generateUserUUID(),
    });
    await user.save();

    // Create member with isVerified: false
    const member = new Member({
      uuid,
      name,
      gender,
      email: email || "",
      phone: phone || "",
      birthPlace: birthPlace || "",
      birthDate: birthDate ? new Date(birthDate) : null,
      nik: nik || "",
      completeAddress: completeAddress || "",
      accountNumber: accountNumber || "",
      bankName: bankName || "",
      accountHolderName: accountHolderName || "",
      signatureImage: persistedDocuments.signatureImage || "",
      ktpImage: persistedDocuments.ktpImage || "",
      selfieImage: persistedDocuments.selfieImage || "",
      livenessLeftImage: persistedDocuments.livenessLeftImage || "",
      livenessRightImage: persistedDocuments.livenessRightImage || "",
      faceMatchScore: faceMatchScore || null,
      riplText: activeRipl.content,
      riplVersion: activeRipl.versionKey,
      riplAgreedAt: new Date(),
      productId: productId || null,
      user: user._id,
      isVerified: false,
      registrationStatus: "pending",
      membershipStatus: "draft",
      registrationAttempt: 1,
      registrationSource: "student_dashboard",
      // New registrations with full face docs skip legacy identity gate after admin verifies membership
      identityVerifyStatus: hasCompleteIdentityDocuments(payload)
        ? "approved"
        : "none",
      identityVerifyVerifiedAt: hasCompleteIdentityDocuments(payload) ? new Date() : null,
    });
    await member.save();

    await MemberRiplAcceptance.create({
      memberUuid: member.uuid,
      memberId: member._id,
      versionKey: activeRipl.versionKey,
      versionLabel: activeRipl.displayLabel,
      title: activeRipl.title,
      acceptedText: activeRipl.content,
      contentHash: activeRipl.contentHash,
      signatureImage: persistedDocuments.signatureImage || "",
      source: "registration",
      acceptedAt: member.riplAgreedAt,
    });

    res.status(201).json({
      success: true,
      message: "Pendaftaran berhasil! Menunggu verifikasi admin.",
      data: {
        uuid: member.uuid,
        name: member.name,
        isVerified: member.isVerified,
        registrationStatus: member.registrationStatus,
        membershipStatus: member.membershipStatus,
        ...getPublicAddressState(member),
      },
    });
  } catch (error) {
    console.error("Register koperasi error:", error);
    if (error.code === "REGISTRATION_DOCUMENT_STORAGE_FAILED") {
      return res.status(507).json({
        success: false,
        code: error.code,
        message: "Bukti pendaftaran belum dapat disimpan. Coba lagi beberapa saat kemudian.",
      });
    }
    res.status(500).json({
      success: false,
      message: "Gagal mendaftar koperasi",
      error: error.message,
    });
  }
});

// PUT /api/public/register-koperasi/:uuid - resubmit a rejected registration
const resubmitKoperasi = asyncHandler(async (req, res) => {
  try {
    const { uuid } = req.params;
    const payload = { ...pickRegistrationPayload(req.body), uuid };
    const member = await Member.findOne({ uuid });

    if (!member) {
      return res.status(404).json({ success: false, message: "Member tidak ditemukan" });
    }
    if (!isStudentRegistration(member)) {
      return res.status(400).json({
        success: false,
        code: "REGISTRATION_SOURCE_UNSUPPORTED",
        message: "Hanya pendaftaran dari Student Dashboard yang dapat dikirim ulang.",
      });
    }
    if (getEffectiveRegistrationStatus(member) !== "rejected") {
      return res.status(409).json({
        success: false,
        code: "REGISTRATION_NOT_REJECTED",
        message: "Pengajuan hanya dapat dikirim ulang setelah ditolak admin.",
      });
    }

    const validation = validateRegistrationPayload(payload);
    if (!validation.valid) {
      return res.status(422).json(registrationValidationError(validation));
    }

    const product = await Product.findById(payload.productId);
    if (!product || !product.isActive) {
      return res.status(400).json({
        success: false,
        message: "Produk simpanan tidak valid atau tidak aktif",
      });
    }

    const persistedDocuments = persistRegistrationDocuments(payload, uuid);

    Object.assign(member, {
      name: payload.name,
      gender: String(payload.gender).toUpperCase(),
      email: payload.email || "",
      phone: payload.phone || "",
      birthPlace: payload.birthPlace || "",
      birthDate: payload.birthDate ? new Date(payload.birthDate) : null,
      nik: payload.nik,
      completeAddress: payload.completeAddress || "",
      accountNumber: payload.accountNumber,
      bankName: payload.bankName,
      accountHolderName: payload.accountHolderName,
      productId: payload.productId,
      signatureImage: persistedDocuments.signatureImage,
      ktpImage: persistedDocuments.ktpImage,
      selfieImage: persistedDocuments.selfieImage,
      livenessLeftImage: persistedDocuments.livenessLeftImage,
      livenessRightImage: persistedDocuments.livenessRightImage,
      faceMatchScore: payload.faceMatchScore || null,
      riplText: payload.riplText,
      riplVersion: payload.riplVersion,
      riplAgreedAt: new Date(payload.riplAgreedAt),
      registrationStatus: "pending",
      membershipStatus: "draft",
      registrationAttempt: Math.max(1, Number(member.registrationAttempt) || 1) + 1,
      registrationRejectionReason: null,
      registrationRejectedAt: null,
      registrationRejectedBy: null,
      isVerified: false,
      identityVerifyStatus: hasCompleteIdentityDocuments(payload) ? "approved" : "none",
      identityVerifyVerifiedAt: hasCompleteIdentityDocuments(payload) ? new Date() : null,
      identityVerifyRejectionReason: null,
    });
    await member.save();

    return res.status(200).json({
      success: true,
      message: "Pendaftaran berhasil dikirim ulang dan menunggu verifikasi admin.",
      data: {
        uuid: member.uuid,
        name: member.name,
        isVerified: member.isVerified,
        registrationStatus: "pending",
        membershipStatus: "draft",
        registrationAttempt: member.registrationAttempt,
        ...getPublicAddressState(member),
      },
    });
  } catch (error) {
    console.error("Resubmit koperasi error:", error);
    if (error.code === "REGISTRATION_DOCUMENT_STORAGE_FAILED") {
      return res.status(507).json({
        success: false,
        code: error.code,
        message: "Bukti pendaftaran belum dapat disimpan. Coba lagi beberapa saat kemudian.",
      });
    }
    res.status(500).json({
      success: false,
      message: "Gagal mengirim ulang pendaftaran koperasi",
      error: error.message,
    });
  }
});

// GET /api/public/check-member/:uuid - Check member registration & verification status
const checkMemberStatus = asyncHandler(async (req, res) => {
  try {
    const { uuid } = req.params;

    if (!uuid) {
      return res.status(400).json({
        success: false,
        message: "UUID wajib diisi",
      });
    }

    const member = await Member.findOne({ uuid })
      .populate("productId", "title depositAmount termDuration");

    if (!member) {
      return res.status(200).json({
        success: true,
        status: "not_registered",
        message: "Belum terdaftar sebagai anggota koperasi",
      });
    }

    const registrationStatus = getEffectiveRegistrationStatus(member);

    if (registrationStatus === "rejected") {
      return res.status(200).json({
        success: true,
        status: "rejected",
        message: "Pendaftaran ditolak admin. Perbaiki data lalu kirim ulang.",
        data: {
          uuid: member.uuid,
          name: member.name,
          registeredAt: member.createdAt,
          registrationStatus,
          membershipStatus: getEffectiveMembershipStatus(member),
          registrationAttempt: member.registrationAttempt || 1,
          registrationRejectionReason: member.registrationRejectionReason || "",
          registrationRejectedAt: member.registrationRejectedAt || null,
          ...getPublicAddressState(member),
          product: member.productId ? {
            title: member.productId.title,
            depositAmount: member.productId.depositAmount,
          } : null,
        },
      });
    }

    if (registrationStatus === "pending") {
      return res.status(200).json({
        success: true,
        status: "pending_verification",
        message: "Pendaftaran sedang menunggu verifikasi admin",
        data: {
          uuid: member.uuid,
          name: member.name,
          registeredAt: member.createdAt,
          registrationStatus,
          membershipStatus: getEffectiveMembershipStatus(member),
          registrationAttempt: member.registrationAttempt || 1,
          ...getPublicAddressState(member),
          product: member.productId ? {
            title: member.productId.title,
            depositAmount: member.productId.depositAmount,
          } : null,
        },
      });
    }

    const membershipStatus = getEffectiveMembershipStatus(member);
    if (membershipStatus !== "active") {
      return res.status(200).json({
        success: true,
        status: membershipStatus === "draft" ? "membership_draft" : "membership_inactive",
        message: getMembershipStatusMessage(membershipStatus),
        data: {
          uuid: member.uuid,
          name: member.name,
          registeredAt: member.createdAt,
          registrationStatus,
          membershipStatus,
          riplState: await getMemberRiplState(member.uuid, member),
          product: member.productId ? {
            title: member.productId.title,
            depositAmount: member.productId.depositAmount,
          } : null,
        },
      });
    }

    return res.status(200).json({
      success: true,
      status: "verified",
      message: "Anggota koperasi terverifikasi",
      data: {
        uuid: member.uuid,
        name: member.name,
        isVerified: member.isVerified,
        registrationStatus,
        membershipStatus,
        riplState: await getMemberRiplState(member.uuid, member),
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Gagal memeriksa status member",
      error: error.message,
    });
  }
});

// Routes
router.get("/savings", getPublicSavings);
router.get("/members", getPublicMembers);
router.get("/products", getPublicProducts);
router.get("/summary", getPublicSummary);
router.get("/member/:uuid", getMemberByUuid);
router.get("/student-dashboard/:uuid", getStudentDashboardSavings);
router.post("/register-koperasi", registerKoperasi);
router.put("/register-koperasi/:uuid", resubmitKoperasi);
router.get("/check-member/:uuid", checkMemberStatus);
router.get("/donations/overview/:studentUuid", getDonationOverview);
router.post("/donations", donationUpload.single("proofFile"), createDonation);
router.post("/donations/checkout-intents", createCheckoutIntent);

// One-time migration route (accessible via browser)
// Usage: GET /api/public/migrate-members?key=samit-migrate-2026
router.get("/migrate-members", asyncHandler(async (req, res) => {
  const { key } = req.query;
  if (key !== "samit-migrate-2026") {
    return res.status(403).json({ success: false, message: "Invalid key" });
  }

  const result = await Member.updateMany(
    { isVerified: { $exists: false } },
    { $set: { isVerified: true, registrationSource: "admin" } }
  );

  const result2 = await Member.updateMany(
    { isVerified: false, registrationSource: { $exists: false } },
    { $set: { isVerified: true, registrationSource: "admin" } }
  );

  res.status(200).json({
    success: true,
    message: `Migration selesai. ${result.modifiedCount + result2.modifiedCount} member diperbarui.`,
    batch1: result.modifiedCount,
    batch2: result2.modifiedCount,
  });
}));

export default router;
