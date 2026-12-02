import { Member } from "../../models/member.model.js";
import { User } from "../../models/user.model.js";
import { Savings } from "../../models/savings.model.js";
import { Loan } from "../../models/loan.model.js";
import { LoanPayment } from "../../models/loanPayment.model.js";
import { ProductUpgrade } from "../../models/productUpgrade.model.js";
import { MemberRegistrationRejection } from "../../models/memberRegistrationRejection.model.js";
import { Invoice } from "../../models/invoice.model.js";
import { SavingsWithdrawal } from "../../models/savingsWithdrawal.model.js";
import mongoose from "mongoose";
import fs from "fs/promises";
import { resolveUploadedFilePath } from "../../utils/uploadsDir.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import {
  getEffectiveRegistrationStatus,
  isStudentRegistration,
  summarizeRegistrationDocuments,
  validateRegistrationPayload,
} from "../../utils/memberRegistration.js";
import {
  getEffectiveMembershipStatus,
  getMembershipClassification,
  normalizeMembershipClassification,
  normalizeMembershipStatus,
} from "../../utils/membershipStatus.js";
import {
  buildInvoiceStatusCountsByMember,
  formatInvoiceStatusCounts,
  matchesInvoiceStatusFilter,
} from "../../utils/invoiceStatus.js";
import { getMemberRiplState, getMemberRiplSummaryMap } from "../../services/ripl.service.js";

const getInvoiceStatusCounts = async (memberIds) => {
  if (!memberIds.length) return new Map();

  const invoices = await Invoice.find({ memberId: { $in: memberIds } })
    .select("memberId status dueDate total totalPaid")
    .lean();
  return buildInvoiceStatusCountsByMember(invoices);
};

const normalizeQueryValues = (value) => [
  ...new Set(
    (Array.isArray(value) ? value : [value])
      .flatMap((item) => String(item ?? "").split(","))
      .map((item) => item.trim())
      .filter((item) => item && item.toLowerCase() !== "all"),
  ),
];

const appendFilterClause = (filter, clause) => {
  if (Object.keys(filter).length === 0) {
    Object.assign(filter, clause);
    return;
  }

  const previousFilter = { ...filter };
  Object.keys(filter).forEach((key) => delete filter[key]);
  filter.$and = [
    ...(Array.isArray(previousFilter.$and) ? previousFilter.$and : [previousFilter]),
    clause,
  ];
};

const addVerificationStatusFilter = (filter, requestedStatuses) => {
  const clausesByStatus = {
    verified: { isVerified: true },
    unverified: {
      $or: [
        { registrationStatus: "pending" },
        { registrationStatus: { $exists: false }, isVerified: false },
      ],
    },
    rejected: { registrationStatus: "rejected" },
    "address-pending": { addressUpdateStatus: "pending" },
    "identity-pending": { identityVerifyStatus: "pending" },
  };
  const clauses = normalizeQueryValues(requestedStatuses)
    .map((status) => clausesByStatus[status])
    .filter(Boolean);

  if (clauses.length === 1) appendFilterClause(filter, clauses[0]);
  else if (clauses.length > 1) appendFilterClause(filter, { $or: clauses });
};

const addCompletionStatusFilter = (filter, requestedStatuses) => {
  const statuses = normalizeQueryValues(requestedStatuses)
    .filter((status) => ["completed", "not_completed"].includes(status));
  if (statuses.length === 1) {
    appendFilterClause(filter, { isCompleted: statuses[0] === "completed" });
  }
};

const addProductFilter = (filter, requestedProductIds) => {
  const productIds = normalizeQueryValues(requestedProductIds);
  if (productIds.length === 1) filter.productId = productIds[0];
  else if (productIds.length > 1) filter.productId = { $in: productIds };
};

const addMembershipStatusFilter = (filter, requestedStatus) => {
  const membershipClauses = normalizeQueryValues(requestedStatus)
    .map(normalizeMembershipClassification)
    .filter(Boolean)
    .map((status) => (status === "legacy"
      ? {
        $or: [
          { membershipStatus: { $exists: false } },
          { membershipStatus: null },
          { membershipStatus: "" },
        ],
      }
      : { membershipStatus: status }));

  if (membershipClauses.length === 1) appendFilterClause(filter, membershipClauses[0]);
  else if (membershipClauses.length > 1) appendFilterClause(filter, { $or: membershipClauses });
};

// Get all members — optimized: exclude heavy base64 images from list, single aggregate for savings
const getAllMembers = asyncHandler(async (req, res) => {
  // Filter by verification status
  const {
    verified,
    registrationStatus,
    addressUpdateStatus,
    identityVerifyStatus,
    isCompleted,
    completionStatus,
    productId,
    membershipStatus,
    invoiceStatus,
    verificationStatus,
    withdrawalStatus,
  } = req.query;
  let filter = {};
  if (verificationStatus !== undefined) {
    addVerificationStatusFilter(filter, verificationStatus);
  } else {
    if (verified === "true") filter.isVerified = true;
    else if (verified === "false") filter.isVerified = false;
    if (registrationStatus === "pending") {
      appendFilterClause(filter, {
        $or: [
          { registrationStatus: "pending" },
          { registrationStatus: { $exists: false }, isVerified: false },
        ],
      });
    } else if (["approved", "rejected"].includes(registrationStatus)) {
      filter.registrationStatus = registrationStatus;
    }
  }
  if (addressUpdateStatus) filter.addressUpdateStatus = addressUpdateStatus;
  if (identityVerifyStatus) filter.identityVerifyStatus = identityVerifyStatus;
  if (completionStatus !== undefined) addCompletionStatusFilter(filter, completionStatus);
  else if (isCompleted === "true") filter.isCompleted = true;
  else if (isCompleted === "false") filter.isCompleted = false;
  addProductFilter(filter, productId);
  addMembershipStatusFilter(filter, membershipStatus);

  const members = await Member.find(filter)
    .select("-ktpImage -selfieImage -livenessLeftImage -livenessRightImage -signatureImage -riplText")
    .populate("user", "username email isActive")
    .populate("product", "title depositAmount termDuration returnProfit description")
    .populate({
      path: "currentUpgradeId",
      populate: [
        { path: "oldProductId", select: "title depositAmount" },
        { path: "newProductId", select: "title depositAmount" },
      ],
    })
    .sort({ createdAt: -1 })
    .lean();

  const riplFacts = members.length
    ? await Member.find({ _id: { $in: members.map((member) => member._id) } }).select("uuid riplText riplVersion").lean()
    : [];
  const riplStateByUuid = await getMemberRiplSummaryMap(riplFacts);

  const invoiceStatusCountsByMember = await getInvoiceStatusCounts(members.map((member) => member._id));
  let filteredMembers = members.filter((member) => matchesInvoiceStatusFilter(
    invoiceStatusCountsByMember.get(String(member._id)) || {},
    invoiceStatus,
  ));

  const withdrawals = await SavingsWithdrawal.aggregate([
    { $match: { memberId: { $in: members.map((member) => member._id) } } },
    { $sort: { createdAt: -1, _id: -1 } },
    { $group: { _id: "$memberId", request: { $first: "$$ROOT" } } },
    { $replaceRoot: { newRoot: "$request" } },
    { $project: { memberId: 1, _id: 1, requestNumber: 1, status: 1, grossAmount: 1, netAmount: 1, createdAt: 1 } },
  ]);
  const withdrawalByMember = new Map(withdrawals.map((request) => [String(request.memberId), request]));
  const requestedWithdrawalStatuses = normalizeQueryValues(withdrawalStatus);
  if (requestedWithdrawalStatuses.length) {
    filteredMembers = filteredMembers.filter((member) => {
      const status = withdrawalByMember.get(String(member._id))?.status || "none";
      return requestedWithdrawalStatuses.includes(status);
    });
  }

  // Batched savings total — single aggregate, no N+1
  const memberIds = filteredMembers.map((m) => m._id);
  const savingsAgg = memberIds.length
    ? await Savings.aggregate([
        { $match: { memberId: { $in: memberIds }, type: "Setoran", status: "Approved" } },
        { $group: { _id: "$memberId", total: { $sum: "$amount" } } },
      ])
    : [];
  const savingsMap = new Map(savingsAgg.map((s) => [String(s._id), s.total]));

  const membersWithSavings = filteredMembers.map((m) => ({
    ...m,
    registrationStatus: getEffectiveRegistrationStatus(m),
    membershipStatus: getEffectiveMembershipStatus(m),
    membershipStatusRaw: normalizeMembershipStatus(m.membershipStatus) || null,
    membershipStatusClassification: getMembershipClassification(m),
    invoiceStatusCounts: invoiceStatusCountsByMember.get(String(m._id)) || {},
    totalSavings: savingsMap.get(String(m._id)) || 0,
    savingsWithdrawal: withdrawalByMember.get(String(m._id)) || null,
    savingsWithdrawalStatus: withdrawalByMember.get(String(m._id))?.status || "none",
    riplState: riplStateByUuid.get(m.uuid) || { status: "not_configured", reacceptanceRequired: false },
  }));

  res.status(200).json({
    success: true,
    data: membersWithSavings,
  });
});

// Get member by UUID
const getMemberByUuid = asyncHandler(async (req, res) => {
  const { uuid } = req.params;

  const member = await Member.findOne({ uuid })
    .populate("user", "username email isActive")
    .populate("product", "title depositAmount termDuration returnProfit description")
    .populate({
      path: "currentUpgradeId",
      populate: [
        { path: "oldProductId", select: "title depositAmount" },
        { path: "newProductId", select: "title depositAmount" }
      ]
    });

  if (!member) {
    return res.status(404).json({
      success: false,
      message: "Member tidak ditemukan",
    });
  }

  // Add upgrade info if member has upgraded
  const memberData = member.toObject();
  memberData.membershipStatus = getEffectiveMembershipStatus(member);
  memberData.membershipStatusRaw = normalizeMembershipStatus(member.membershipStatus) || null;
  memberData.membershipStatusClassification = getMembershipClassification(member);
  memberData.riplState = await getMemberRiplState(member.uuid, memberData);
  if (member.hasUpgraded && member.currentUpgradeId) {
    memberData.upgradeInfo = member.currentUpgradeId;
  }

  res.status(200).json({
    success: true,
    data: memberData,
  });
});

// Create new member
const createMember = asyncHandler(async (req, res) => {
  const {
    uuid,
    name,
    gender,
    phone,
    city,
    completeAddress,
    accountNumber,
    productId,
    savingsStartDate, // Tanggal mulai tabungan (opsional)
    email,
    birthPlace,
    birthDate,
    nik,
    bankName,
    accountHolderName,
    signatureImage,
    ktpImage,
    selfieImage,
    livenessLeftImage,
    livenessRightImage,
    faceMatchScore,
    membershipStatus,
  } = req.body;

  // Validate required fields
  if (!name || !gender) {
    return res.status(400).json({
      success: false,
      message: "Nama dan jenis kelamin harus diisi",
    });
  }

  if (membershipStatus !== undefined && membershipStatus !== "" && !normalizeMembershipStatus(membershipStatus)) {
    return res.status(400).json({ success: false, message: "Status keanggotaan tidak valid" });
  }

  // Check if UUID already exists if provided
  if (uuid) {
    const existingMember = await Member.findOne({ uuid });
    if (existingMember) {
      return res.status(400).json({
        success: false,
        message: "UUID sudah digunakan",
      });
    }
  }

  // Generate UUID for user
  const generateUserUUID = () => {
    const timestamp = Date.now().toString();
    const random = Math.random().toString(36).substring(2, 8);
    return `USER_${timestamp}_${random}`;
  };

  // Generate username based on name
  const generateUsername = (name) => {
    const cleanName = name.toLowerCase().replace(/\s+/g, '');
    const timestamp = Date.now().toString().slice(-6);
    return `${cleanName}_${timestamp}`;
  };

  // Create user account for the member
  const username = generateUsername(name);
  const user = new User({
    username,
    password: "member123", // Default password for all members
    name,
    role: "staff",
    uuid: generateUserUUID(),
  });

  await user.save();

  // Use provided UUID or generate new one
  const memberUUID =
    uuid ||
    (() => {
      const timestamp = Date.now().toString();
      const random = Math.random().toString(36).substring(2, 8);
      return `MEMBER_${timestamp}_${random}`;
    })();

  // Create member — admin-created members are auto-verified
  // Keep image fields as sent (base64/URL/path) — same as before; list endpoint excludes them
  const member = new Member({
    name,
    gender,
    phone,
    city,
    completeAddress,
    accountNumber: accountNumber || "",
    user: user._id,
    uuid: memberUUID,
    productId: productId || null,
    savingsStartDate: savingsStartDate ? new Date(savingsStartDate) : null,
    email: email || "",
    birthPlace: birthPlace || "",
    birthDate: birthDate ? new Date(birthDate) : null,
    nik: nik || "",
    bankName: bankName || "",
    accountHolderName: accountHolderName || "",
    signatureImage: signatureImage || "",
    ktpImage: ktpImage || "",
    selfieImage: selfieImage || "",
    livenessLeftImage: livenessLeftImage || "",
    livenessRightImage: livenessRightImage || "",
    faceMatchScore: faceMatchScore ?? null,
    riplText: "",
    riplVersion: "",
    riplAgreedAt: null,
    isVerified: true,
    registrationStatus: "approved",
    registrationSource: "admin",
    membershipStatus: normalizeMembershipStatus(membershipStatus) || "active",
  });

  await member.save();

  // Populate user data
  const populatedMember = await Member.findById(member._id)
    .populate("user", "username email isActive")
    .populate("product", "title depositAmount termDuration returnProfit description");

  res.status(201).json({
    success: true,
    data: populatedMember,
    message: "Member berhasil dibuat",
  });
});

// Update member
const updateMember = asyncHandler(async (req, res) => {
  const { uuid } = req.params;
  const {
    uuid: newUuid,
    name,
    gender,
    phone,
    city,
    completeAddress,
    accountNumber,
    productId,
    savingsStartDate, // Tanggal mulai tabungan (opsional)
    email,
    birthPlace,
    birthDate,
    nik,
    bankName,
    accountHolderName,
    signatureImage,
    ktpImage,
    selfieImage,
    livenessLeftImage,
    livenessRightImage,
    faceMatchScore,
    membershipStatus,
  } = req.body;

  const member = await Member.findOne({ uuid });

  if (!member) {
    return res.status(404).json({
      success: false,
      message: "Member tidak ditemukan",
    });
  }

  if (membershipStatus !== undefined && membershipStatus !== "" && !normalizeMembershipStatus(membershipStatus)) {
    return res.status(400).json({ success: false, message: "Status keanggotaan tidak valid" });
  }

  // Check if new UUID is already used by another member
  if (newUuid && newUuid !== uuid) {
    const existingMember = await Member.findOne({ uuid: newUuid });
    if (existingMember) {
      return res.status(400).json({
        success: false,
        message: "UUID sudah digunakan oleh member lain",
      });
    }
  }

  // Update member data
  member.uuid = newUuid || member.uuid;
  member.name = name || member.name;
  member.gender = gender || member.gender;
  member.phone = phone || member.phone;
  member.city = city || member.city;
  member.completeAddress = completeAddress || member.completeAddress;
  member.accountNumber = accountNumber !== undefined ? accountNumber : member.accountNumber;
  if (productId !== undefined) {
    const nextProductId = productId || null;
    const productChanged = String(nextProductId || "") !== String(member.productId || "");
    if (productChanged) {
      const existingSavings = await Savings.exists({
        memberId: member._id,
        type: "Setoran",
      });
      if (existingSavings) {
        return res.status(409).json({
          success: false,
          code: "PRODUCT_CHANGE_REQUIRES_UPGRADE",
          message: "Anggota yang sudah memiliki pembayaran harus memakai alur upgrade produk.",
        });
      }
    }
    member.productId = nextProductId;
  }
  if (savingsStartDate !== undefined) {
    member.savingsStartDate = savingsStartDate ? new Date(savingsStartDate) : null;
  }
  if (email !== undefined) member.email = email;
  if (birthPlace !== undefined) member.birthPlace = birthPlace;
  if (birthDate !== undefined) member.birthDate = birthDate ? new Date(birthDate) : null;
  if (nik !== undefined) member.nik = nik;
  if (bankName !== undefined) member.bankName = bankName;
  if (accountHolderName !== undefined) member.accountHolderName = accountHolderName;
  if (signatureImage !== undefined) member.signatureImage = signatureImage || "";
  if (ktpImage !== undefined) member.ktpImage = ktpImage || "";
  if (selfieImage !== undefined) member.selfieImage = selfieImage || "";
  if (livenessLeftImage !== undefined) member.livenessLeftImage = livenessLeftImage || "";
  if (livenessRightImage !== undefined) member.livenessRightImage = livenessRightImage || "";
  if (faceMatchScore !== undefined) member.faceMatchScore = faceMatchScore ?? null;
  if (membershipStatus !== undefined) {
    member.membershipStatus = membershipStatus === ""
      ? undefined
      : normalizeMembershipStatus(membershipStatus);
  }

  await member.save();

  // Populate user data
  const populatedMember = await Member.findById(member._id)
    .populate("user", "username email isActive")
    .populate("product", "title depositAmount termDuration returnProfit description");

  res.status(200).json({
    success: true,
    data: populatedMember,
    message: "Member berhasil diperbarui",
  });
});

// Delete member (cascade delete related data)
const deleteMember = asyncHandler(async (req, res) => {
  const { uuid } = req.params;

  const member = await Member.findOne({ uuid });

  if (!member) {
    return res.status(404).json({
      success: false,
      message: "Member tidak ditemukan",
    });
  }

  const session = await mongoose.startSession();

  // Collect proof files to delete after DB commit
  const savingsProofFiles = [];
  const loanPaymentProofFiles = [];

  const safeUnlink = async (filePath) => {
    if (!filePath) return;
    try {
      await fs.unlink(filePath);
    } catch (err) {
      // Ignore missing files
      if (err && err.code !== "ENOENT") {
        console.warn("Failed to delete file:", filePath, err.message);
      }
    }
  };

  const collectProofFiles = async (qryOpts = {}) => {
    const savingsDocs = await Savings.find({ memberId: member._id }, "proofFile", qryOpts).lean();
    for (const s of savingsDocs) {
      if (s.proofFile) savingsProofFiles.push(s.proofFile);
    }

    const paymentDocs = await LoanPayment.find({ memberId: member._id }, "proofFile", qryOpts).lean();
    for (const p of paymentDocs) {
      if (p.proofFile) loanPaymentProofFiles.push(p.proofFile);
    }
  };

  try {
    // Prefer transaction when Mongo supports it (replica set / mongos)
    await session.withTransaction(async () => {
      await collectProofFiles({ session });

      await LoanPayment.deleteMany({ memberId: member._id }).session(session);
      await Loan.deleteMany({ memberId: member._id }).session(session);
      await Savings.deleteMany({ memberId: member._id }).session(session);
      await ProductUpgrade.deleteMany({ memberId: member._id }).session(session);

      await User.deleteOne({ _id: member.user }).session(session);
      await Member.deleteOne({ _id: member._id }).session(session);
    });
  } catch (err) {
    // Fallback: standalone MongoDB doesn't support transactions
    const msg = String(err?.message || "");
    const isTxnUnsupported = msg.includes("Transaction numbers are only allowed") || msg.includes("replica set") || msg.includes("mongos");

    if (!isTxnUnsupported) throw err;

    console.warn("Mongo transactions not supported; falling back to non-transaction delete:", msg);

    // Collect proof files first
    await collectProofFiles();

    // Best-effort deletes (order matters less without transaction)
    await LoanPayment.deleteMany({ memberId: member._id });
    await Loan.deleteMany({ memberId: member._id });
    await Savings.deleteMany({ memberId: member._id });
    await ProductUpgrade.deleteMany({ memberId: member._id });

    await User.deleteOne({ _id: member.user });
    await Member.deleteOne({ _id: member._id });
  } finally {
    session.endSession();
  }

  // Delete files outside transaction
  await Promise.all(
    savingsProofFiles.map((filename) => {
      // savings controller stores only filename
      const filePath = resolveUploadedFilePath(filename, { defaultSubdir: "simpanan" });
      return safeUnlink(filePath);
    }),
  );

  await Promise.all(
    loanPaymentProofFiles.map((proofPath) => {
      // loan payment stores a URL-like path: /uploads/pinjaman/{filename}
      const filePath = resolveUploadedFilePath(proofPath);
      return safeUnlink(filePath);
    })
  );

  res.status(200).json({
    success: true,
    message: "Member berhasil dihapus (termasuk transaksi terkait)",
  });
});

// Validate member UUID
const validateMemberUuid = asyncHandler(async (req, res) => {
  const { uuid } = req.params;

  const member = await Member.findOne({ uuid });

  if (member) {
    return res.status(200).json({
      success: true,
      isValid: true,
      message: "UUID valid",
    });
  } else {
    return res.status(404).json({
      success: false,
      isValid: false,
      message: "UUID tidak valid",
    });
  }
});

// Mark member as completed (uang sudah di-TF ke student)
const markAsCompleted = asyncHandler(async (req, res) => {
  const { uuid } = req.params;

  const member = await Member.findOne({ uuid });

  if (!member) {
    return res.status(404).json({
      success: false,
      message: "Member tidak ditemukan",
    });
  }

  if (member.isCompleted) {
    return res.status(400).json({
      success: false,
      message: "Member sudah ditandai lunas sebelumnya",
    });
  }

  member.isCompleted = true;
  member.completedAt = new Date();
  member.completedBy = req.user._id;

  await member.save();

  res.status(200).json({
    success: true,
    message: "Member berhasil ditandai sebagai LUNAS",
    data: {
      uuid: member.uuid,
      name: member.name,
      isCompleted: member.isCompleted,
      completedAt: member.completedAt,
    },
  });
});

// Unmark member as completed
const unmarkAsCompleted = asyncHandler(async (req, res) => {
  const { uuid } = req.params;

  const member = await Member.findOne({ uuid });

  if (!member) {
    return res.status(404).json({
      success: false,
      message: "Member tidak ditemukan",
    });
  }

  member.isCompleted = false;
  member.completedAt = null;
  member.completedBy = null;

  await member.save();

  res.status(200).json({
    success: true,
    message: "Status lunas member berhasil dibatalkan",
  });
});

// Verify member (admin approves registration)
const verifyMember = asyncHandler(async (req, res) => {
  const { uuid } = req.params;
  const member = await Member.findOne({ uuid });

  if (!member) {
    return res.status(404).json({ success: false, message: "Member tidak ditemukan" });
  }

  if (member.isVerified) {
    return res.status(400).json({ success: false, message: "Member sudah diverifikasi" });
  }

  const requestedMembershipStatus = req.body?.membershipStatus;
  if (
    requestedMembershipStatus !== undefined &&
    requestedMembershipStatus !== "" &&
    !normalizeMembershipStatus(requestedMembershipStatus)
  ) {
    return res.status(400).json({ success: false, message: "Status keanggotaan tidak valid" });
  }

  const registrationStatus = getEffectiveRegistrationStatus(member);
  if (registrationStatus === "rejected") {
    return res.status(409).json({
      success: false,
      code: "REGISTRATION_REJECTED",
      message: "Pengajuan ini sudah ditolak. Siswa harus mengirim ulang data terlebih dahulu.",
    });
  }

  if (isStudentRegistration(member)) {
    const validation = validateRegistrationPayload(member);
    if (!validation.valid) {
      return res.status(400).json({
        success: false,
        code: "REGISTRATION_DOCS_REQUIRED",
        fields: validation.errors,
        message: "Dokumen dan data pendaftaran belum lengkap.",
      });
    }
  }

  const actorId = req.user?.userId || req.user?._id;
  member.isVerified = true;
  member.membershipStatus =
    normalizeMembershipStatus(requestedMembershipStatus) ||
    normalizeMembershipStatus(member.membershipStatus) ||
    (isStudentRegistration(member) ? "draft" : "active");
  if (isStudentRegistration(member)) member.registrationStatus = "approved";
  member.verifiedBy = actorId;
  member.verifiedAt = new Date();
  member.registrationRejectionReason = null;
  member.registrationRejectedAt = null;
  member.registrationRejectedBy = null;
  if (member.completeAddress && member.completeAddress.trim()) {
    member.addressUpdateStatus = "approved";
    member.addressUpdateVerifiedBy = actorId;
    member.addressUpdateVerifiedAt = new Date();
  }
  await member.save();

  const populatedMember = await Member.findById(member._id)
    .populate("user", "username email isActive")
    .populate("product", "title depositAmount termDuration returnProfit description");

  res.status(200).json({
    success: true,
    data: populatedMember,
    message: "Member berhasil diverifikasi",
  });
});

// Unverify member
const unverifyMember = asyncHandler(async (req, res) => {
  const { uuid } = req.params;
  const member = await Member.findOne({ uuid });

  if (!member) {
    return res.status(404).json({ success: false, message: "Member tidak ditemukan" });
  }

  member.isVerified = false;
  member.verifiedBy = null;
  member.verifiedAt = null;
  if (isStudentRegistration(member)) member.registrationStatus = "pending";
  await member.save();

  res.status(200).json({
    success: true,
    message: "Status verifikasi member berhasil dibatalkan",
  });
});

// Approve member address update without changing main member verification.
const approveMemberAddress = asyncHandler(async (req, res) => {
  const { uuid } = req.params;
  const member = await Member.findOne({ uuid });

  if (!member) {
    return res.status(404).json({ success: false, message: "Member tidak ditemukan" });
  }

  if (!member.completeAddress || !member.completeAddress.trim()) {
    return res.status(400).json({
      success: false,
      message: "Alamat masih kosong. Lengkapi alamat sebelum verifikasi.",
    });
  }

  if ((member.addressUpdateStatus || "none") !== "pending") {
    return res.status(400).json({
      success: false,
      message: "Tidak ada perubahan alamat yang menunggu verifikasi",
    });
  }

  member.addressUpdateStatus = "approved";
  member.addressUpdateVerifiedAt = new Date();
  member.addressUpdateVerifiedBy = req.user._id;
  await member.save();

  const populatedMember = await Member.findById(member._id)
    .populate("user", "username email isActive")
    .populate("product", "title depositAmount termDuration returnProfit description");

  res.status(200).json({
    success: true,
    data: populatedMember,
    message: "Alamat member berhasil diverifikasi",
  });
});

// Reject member address update with reason.
const rejectMemberAddress = asyncHandler(async (req, res) => {
  const { uuid } = req.params;
  const { rejectionReason } = req.body;
  const member = await Member.findOne({ uuid });

  if (!member) return res.status(404).json({ success: false, message: "Member tidak ditemukan" });

  if ((member.addressUpdateStatus || "none") !== "pending") {
    return res.status(400).json({ success: false, message: "Tidak ada perubahan alamat yang menunggu verifikasi" });
  }

  if (!rejectionReason || !rejectionReason.trim()) {
    return res.status(400).json({ success: false, message: "Alasan penolakan wajib diisi" });
  }

  member.addressUpdateStatus = "rejected";
  member.addressUpdateRejectionReason = rejectionReason.trim();
  member.addressUpdateVerifiedAt = new Date();
  member.addressUpdateVerifiedBy = req.user._id;
  await member.save();

  const populatedMember = await Member.findById(member._id)
    .populate("user", "username email isActive")
    .populate("product", "title depositAmount termDuration returnProfit description");

  res.status(200).json({ success: true, data: populatedMember, message: "Perubahan alamat berhasil ditolak" });
});

const hasIdentityDocs = (member) => {
  return [
    member?.ktpImage,
    member?.selfieImage,
    member?.livenessLeftImage,
    member?.livenessRightImage,
  ].every((v) => String(v || "").trim().length > 10);
};

// Approve identity docs for legacy members (KTP/selfie/liveness)
const approveMemberIdentity = asyncHandler(async (req, res) => {
  const { uuid } = req.params;
  const member = await Member.findOne({ uuid });

  if (!member) {
    return res.status(404).json({ success: false, message: "Member tidak ditemukan" });
  }

  if ((member.identityVerifyStatus || "none") !== "pending") {
    return res.status(400).json({
      success: false,
      message: "Tidak ada verifikasi wajah yang menunggu persetujuan",
    });
  }

  if (!hasIdentityDocs(member)) {
    return res.status(400).json({
      success: false,
      message: "Dokumen KTP/selfie/liveness belum lengkap",
    });
  }

  member.identityVerifyStatus = "approved";
  member.identityVerifyVerifiedAt = new Date();
  member.identityVerifyVerifiedBy = req.user._id;
  member.identityVerifyRejectionReason = null;
  await member.save();

  const populatedMember = await Member.findById(member._id)
    .populate("user", "username email isActive")
    .populate("product", "title depositAmount termDuration returnProfit description");

  res.status(200).json({
    success: true,
    data: populatedMember,
    message: "Verifikasi wajah member berhasil disetujui",
  });
});

// Reject identity verification with reason
const rejectMemberIdentity = asyncHandler(async (req, res) => {
  const { uuid } = req.params;
  const { rejectionReason } = req.body;
  const member = await Member.findOne({ uuid });

  if (!member) {
    return res.status(404).json({ success: false, message: "Member tidak ditemukan" });
  }

  if ((member.identityVerifyStatus || "none") !== "pending") {
    return res.status(400).json({
      success: false,
      message: "Tidak ada verifikasi wajah yang menunggu persetujuan",
    });
  }

  if (!rejectionReason || !String(rejectionReason).trim()) {
    return res.status(400).json({ success: false, message: "Alasan penolakan wajib diisi" });
  }

  member.identityVerifyStatus = "rejected";
  member.identityVerifyRejectionReason = String(rejectionReason).trim();
  member.identityVerifyVerifiedAt = new Date();
  member.identityVerifyVerifiedBy = req.user._id;
  // Clear images so student must re-upload
  member.ktpImage = "";
  member.selfieImage = "";
  member.livenessLeftImage = "";
  member.livenessRightImage = "";
  await member.save();

  const populatedMember = await Member.findById(member._id)
    .populate("user", "username email isActive")
    .populate("product", "title depositAmount termDuration returnProfit description");

  res.status(200).json({
    success: true,
    data: populatedMember,
    message: "Verifikasi wajah berhasil ditolak",
  });
});

const normalizeRejectionReason = (value) => String(value || "").trim();

const getActorId = (req) => req.user?.userId || req.user?._id || null;

const getActorName = (req) =>
  String(req.user?.name || req.user?.username || "Admin").trim();

const isValidRejectionReason = (reason) => reason.length >= 5 && reason.length <= 1000;

const saveRegistrationRejection = async ({ member, reason, req }) => {
  const history = await MemberRegistrationRejection.create({
    memberId: member._id,
    memberUuid: member.uuid,
    memberName: member.name,
    reason,
    rejectedBy: getActorId(req),
    rejectedByName: getActorName(req),
    rejectedAt: new Date(),
    attempt: Math.max(1, Number(member.registrationAttempt) || 1),
    documentSummary: summarizeRegistrationDocuments(member),
  });

  try {
    member.registrationStatus = "rejected";
    member.registrationRejectionReason = reason;
    member.registrationRejectedAt = history.rejectedAt;
    member.registrationRejectedBy = getActorId(req);
    member.isVerified = false;
    await member.save();
  } catch (error) {
    await MemberRegistrationRejection.deleteOne({ _id: history._id });
    throw error;
  }

  return history;
};

// Reject a new Student Dashboard registration without deleting its audit trail.
const rejectMemberRegistration = asyncHandler(async (req, res) => {
  const { uuid } = req.params;
  const reason = normalizeRejectionReason(req.body?.rejectionReason);
  const member = await Member.findOne({ uuid });

  if (!member) {
    return res.status(404).json({ success: false, message: "Member tidak ditemukan" });
  }

  if (!isStudentRegistration(member)) {
    return res.status(400).json({
      success: false,
      code: "REGISTRATION_SOURCE_UNSUPPORTED",
      message: "Hanya pendaftaran dari Student Dashboard yang dapat ditolak melalui alur ini.",
    });
  }

  const status = getEffectiveRegistrationStatus(member);
  if (status !== "pending") {
    return res.status(409).json({
      success: false,
      code: "REGISTRATION_NOT_PENDING",
      registrationStatus: status,
      message: `Pengajuan saat ini berstatus ${status} dan tidak dapat ditolak lagi.`,
    });
  }

  if (!isValidRejectionReason(reason)) {
    return res.status(422).json({
      success: false,
      code: "REJECTION_REASON_REQUIRED",
      message: "Alasan penolakan wajib diisi (5–1000 karakter).",
    });
  }

  const history = await saveRegistrationRejection({ member, reason, req });
  return res.status(200).json({
    success: true,
    message: "Pengajuan anggota berhasil ditolak dan dicatat dalam riwayat.",
    data: {
      uuid: member.uuid,
      registrationStatus: "rejected",
      registrationRejectionReason: reason,
      registrationRejectedAt: history.rejectedAt,
      registrationAttempt: member.registrationAttempt || 1,
    },
  });
});

const parseHistoryPagination = (query = {}) => {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit, 10) || 20));
  return { page, limit, skip: (page - 1) * limit };
};

const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const historyProjection = "memberId memberUuid memberName reason rejectedBy rejectedByName rejectedAt attempt documentSummary createdAt";

const getRegistrationRejectionHistory = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parseHistoryPagination(req.query);
  const search = String(req.query.search || "").trim();
  const filter = search
    ? {
        $or: [
          { memberUuid: { $regex: escapeRegExp(search), $options: "i" } },
          { memberName: { $regex: escapeRegExp(search), $options: "i" } },
        ],
      }
    : {};
  const [rows, total] = await Promise.all([
    MemberRegistrationRejection.find(filter)
      .select(historyProjection)
      .sort({ rejectedAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    MemberRegistrationRejection.countDocuments(filter),
  ]);

  return res.status(200).json({
    success: true,
    data: rows,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  });
});

const getMemberRegistrationRejectionHistory = asyncHandler(async (req, res) => {
  const { uuid } = req.params;
  const rows = await MemberRegistrationRejection.find({ memberUuid: uuid })
    .select(historyProjection)
    .sort({ rejectedAt: -1, _id: -1 })
    .limit(100)
    .lean();

  return res.status(200).json({
    success: true,
    data: rows,
    pagination: { page: 1, limit: 100, total: rows.length, totalPages: rows.length ? 1 : 0 },
  });
});

// Get pending verification count
const getPendingCount = asyncHandler(async (req, res) => {
  const registrationPending = await Member.countDocuments({
    $or: [
      { registrationStatus: "pending" },
      { registrationStatus: { $exists: false }, isVerified: false },
    ],
  });
  const addressPending = await Member.countDocuments({ addressUpdateStatus: "pending" });
  const identityPending = await Member.countDocuments({ identityVerifyStatus: "pending" });
  res.status(200).json({
    success: true,
    data: {
      count: registrationPending + addressPending + identityPending,
      registrationPending,
      addressPending,
      identityPending,
    },
  });
});

// Export members to Excel (TSV-as-XLS, batched savings aggregation)
const exportMembersExcel = asyncHandler(async (req, res) => {
  const {
    verified,
    registrationStatus,
    addressUpdateStatus,
    identityVerifyStatus,
    isCompleted,
    completionStatus,
    productId,
    search,
    membershipStatus,
    invoiceStatus,
    verificationStatus,
    withdrawalStatus,
  } = req.query;
  let filter = {};
  if (verificationStatus !== undefined) {
    addVerificationStatusFilter(filter, verificationStatus);
  } else {
    if (verified === "true") filter.isVerified = true;
    else if (verified === "false") filter.isVerified = false;
    if (registrationStatus === "pending") {
      appendFilterClause(filter, {
        $or: [
          { registrationStatus: "pending" },
          { registrationStatus: { $exists: false }, isVerified: false },
        ],
      });
    } else if (["approved", "rejected"].includes(registrationStatus)) {
      filter.registrationStatus = registrationStatus;
    }
  }
  if (addressUpdateStatus) filter.addressUpdateStatus = addressUpdateStatus;
  if (identityVerifyStatus) filter.identityVerifyStatus = identityVerifyStatus;
  if (completionStatus !== undefined) addCompletionStatusFilter(filter, completionStatus);
  else if (isCompleted === "true") filter.isCompleted = true;
  else if (isCompleted === "false") filter.isCompleted = false;
  addProductFilter(filter, productId);
  if (search) {
    const searchFilter = {
      $or: [
        { name: { $regex: search, $options: "i" } },
        { uuid: { $regex: search, $options: "i" } },
        { phone: { $regex: search, $options: "i" } },
        { nik: { $regex: search, $options: "i" } },
      ],
    };
    appendFilterClause(filter, searchFilter);
  }
  addMembershipStatusFilter(filter, membershipStatus);

  const members = await Member.find(filter)
    .select("-ktpImage -selfieImage -livenessLeftImage -livenessRightImage -signatureImage -riplText")
    .populate("user", "username email")
    .populate("product", "title depositAmount")
    .populate({
      path: "currentUpgradeId",
      populate: [{ path: "newProductId", select: "title" }],
    })
    .sort({ createdAt: -1 })
    .lean();

  const invoiceStatusCountsByMember = await getInvoiceStatusCounts(members.map((member) => member._id));
  let exportMembers = members.filter((member) => matchesInvoiceStatusFilter(
    invoiceStatusCountsByMember.get(String(member._id)) || {},
    invoiceStatus,
  ));
  const latestWithdrawals = members.length
    ? await SavingsWithdrawal.aggregate([
        { $match: { memberId: { $in: members.map((member) => member._id) } } },
        { $sort: { createdAt: -1, _id: -1 } },
        { $group: { _id: "$memberId", status: { $first: "$status" } } },
      ])
    : [];
  const withdrawalStatusByMember = new Map(latestWithdrawals.map((item) => [String(item._id), item.status]));
  const requestedWithdrawalStatuses = normalizeQueryValues(withdrawalStatus);
  if (requestedWithdrawalStatuses.length) {
    exportMembers = exportMembers.filter((member) => requestedWithdrawalStatuses.includes(
      withdrawalStatusByMember.get(String(member._id)) || "none",
    ));
  }
  const memberIds = exportMembers.map((m) => m._id);
  const savingsAgg = memberIds.length
    ? await Savings.aggregate([
        {
          $match: {
            memberId: { $in: memberIds },
            type: "Setoran",
            status: "Approved",
          },
        },
        { $group: { _id: "$memberId", total: { $sum: "$amount" } } },
      ])
    : [];
  const savingsMap = new Map(savingsAgg.map((s) => [String(s._id), s.total]));

  const esc = (v) => String(v ?? "").replace(/[\t\n\r]+/g, " ").trim();
  const fmt = (d) => {
    if (!d) return "";
    try {
      return new Date(d).toLocaleString("id-ID", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return String(d);
    }
  };
  const fmtDateOnly = (d) => {
    if (!d) return "";
    try {
      return new Date(d).toLocaleDateString("id-ID");
    } catch {
      return String(d);
    }
  };

  const headers = [
    "No",
    "UUID",
    "Nama Lengkap",
    "Gender",
    "Phone",
    "Email",
    "Tempat Lahir",
    "Tanggal Lahir",
    "NIK",
    "Kota",
    "Alamat Lengkap",
    "No Rekening",
    "Nama Bank",
    "Atas Nama",
    "Username",
    "Sumber Registrasi",
    "Produk",
    "Upgrade Produk",
    "Total Tabungan (IDR)",
    "Status Verifikasi",
    "Status Keanggotaan",
    "Status Alamat",
    "Alasan Tolak Alamat",
    "Status Tabungan",
    "Status Invoice",
    "Status Penutupan Tabungan",
    "Tanggal Daftar",
    "Mulai Tabungan",
    "Tanggal Verifikasi",
    "Tanggal Lunas",
    "Tgl Update Alamat Diminta",
    "Tgl Update Alamat Verifikasi",
  ];

  const rows = exportMembers.map((m, idx) => {
    const total = savingsMap.get(String(m._id)) || 0;
    const invoiceStatusText = formatInvoiceStatusCounts(
      invoiceStatusCountsByMember.get(String(m._id)) || {},
    );
    return [
      idx + 1,
      m.uuid,
      m.name,
      m.gender,
      m.phone,
      m.email,
      m.birthPlace,
      fmtDateOnly(m.birthDate),
      m.nik,
      m.city,
      m.completeAddress,
      m.accountNumber,
      m.bankName,
      m.accountHolderName,
      m.user?.username || "",
      m.registrationSource,
      m.product?.title || "",
      m.currentUpgradeId?.newProductId?.title || (m.hasUpgraded ? "Ya" : ""),
      total,
      m.isVerified ? "Terverifikasi" : "Belum",
      getMembershipClassification(m),
      m.addressUpdateStatus,
      m.addressUpdateRejectionReason || "",
      m.isCompleted ? "Lunas" : "Belum Lunas",
      invoiceStatusText,
      withdrawalStatusByMember.get(String(m._id)) || "Belum Ada Pengajuan",
      fmt(m.createdAt),
      fmt(m.savingsStartDate),
      fmt(m.verifiedAt),
      fmt(m.completedAt),
      fmt(m.addressUpdateRequestedAt),
      fmt(m.addressUpdateVerifiedAt),
    ]
      .map(esc)
      .join("\t");
  });

  const tsv = "\uFEFF" + [headers.map(esc).join("\t"), ...rows].join("\n");
  const dateStr = new Date().toISOString().slice(0, 10);
  const filename = `anggota_export_${dateStr}.xls`;

  res.setHeader("Content-Type", "application/vnd.ms-excel; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename=\"${filename}\"`);
  return res.status(200).send(tsv);
});

// Migration: set all existing members as verified
const migrateExistingMembers = asyncHandler(async (req, res) => {
  const result = await Member.updateMany(
    { isVerified: { $exists: false } },
    {
      $set: {
        isVerified: true,
        registrationSource: "admin",
      },
    }
  );

  // Also set any members that have isVerified = false but were created before this feature
  const result2 = await Member.updateMany(
    {
      isVerified: false,
      registrationSource: { $exists: false },
    },
    {
      $set: {
        isVerified: true,
        registrationSource: "admin",
      },
    }
  );

  res.status(200).json({
    success: true,
    message: `Migration selesai. ${result.modifiedCount + result2.modifiedCount} member diperbarui.`,
    data: {
      batch1: result.modifiedCount,
      batch2: result2.modifiedCount,
    },
  });
});

export {
  getAllMembers,
  getMemberByUuid,
  createMember,
  updateMember,
  deleteMember,
  validateMemberUuid,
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
  migrateExistingMembers,
};
