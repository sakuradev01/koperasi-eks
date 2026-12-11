import { timingSafeEqual } from "node:crypto";
import { Member } from "../../models/member.model.js";
import { MemberRiplRequirement } from "../../models/memberRiplRequirement.model.js";
import { Savings } from "../../models/savings.model.js";
import { SavingsWithdrawal } from "../../models/savingsWithdrawal.model.js";
import { calculateSavingsSchedule } from "../../services/savingsSchedule.service.js";
import { ApiResponse } from "../../utils/ApiResponse.js";
import { asyncHandler } from "../../utils/asyncHandler.js";

const MAX_STUDENT_UUIDS = 50;
const COMPLETED_PERIODS = 36;

const expectedPanelApiKey = () =>
  String(process.env.PANEL_API_KEY || process.env.STUDENT_API_KEY || "").trim();

const requirePanelApiKey = (req, res, next) => {
  const expected = expectedPanelApiKey();
  if (!expected) {
    return res.status(503).json({
      success: false,
      message: "Kredensial integrasi Panel belum dikonfigurasi.",
    });
  }

  const provided = String(req.get("X-API-Key") || "");
  const expectedBytes = Buffer.from(expected);
  const providedBytes = Buffer.from(provided);
  const isValid =
    providedBytes.length === expectedBytes.length &&
    timingSafeEqual(expectedBytes, providedBytes);

  if (!isValid) {
    return res.status(401).json({ success: false, message: "Integrasi tidak diizinkan." });
  }

  return next();
};

const resolveMembershipStatus = (member, latestPaidWithdrawal, paidSchedulePeriods, hasPendingRipl) => {
  const membershipStatus = String(member.membershipStatus || "").trim().toLowerCase();
  const registrationStatus = String(member.registrationStatus || "").trim().toLowerCase();

  // Finance classifies pending address/RIPL changes as gray until reviewed.
  if (member.addressUpdateStatus === "pending" || hasPendingRipl) {
    return "not_member";
  }

  if (membershipStatus === "inactive") {
    if (!latestPaidWithdrawal) return "unclassified";

    const paidPeriods = Number(latestPaidWithdrawal.paidPeriodCount);
    const withdrawalType = String(latestPaidWithdrawal.withdrawalType || "");
    if (paidPeriods >= COMPLETED_PERIODS || withdrawalType === "completed") {
      return "completed_36";
    }
    if (withdrawalType === "early") return "withdrawn_early";
    if (
      withdrawalType === "admin_legacy" &&
      Number.isFinite(paidPeriods) &&
      paidPeriods < COMPLETED_PERIODS
    ) {
      return "withdrawn_early";
    }
  }

  if (registrationStatus === "rejected") return "not_member";
  if (registrationStatus === "pending" || member.isVerified !== true) return "not_member";

  // A verified draft is orange; legacy verified records with no explicit
  // membershipStatus are active according to getEffectiveMembershipStatus.
  if (membershipStatus === "active" || membershipStatus === "draft" || membershipStatus === "") {
    return paidSchedulePeriods >= COMPLETED_PERIODS ? "completed_36" : "active";
  }

  return "unclassified";
};

const getAlumniMembershipStatuses = asyncHandler(async (req, res) => {
  const input = req.body?.uuids;
  if (!Array.isArray(input)) {
    return res.status(400).json({ success: false, message: "Daftar UUID siswa wajib diisi." });
  }
  if (input.length > MAX_STUDENT_UUIDS) {
    return res.status(413).json({
      success: false,
      message: "Maksimal " + MAX_STUDENT_UUIDS + " UUID siswa per permintaan.",
    });
  }

  const uuids = [...new Set(input
    .map((value) => String(value || "").trim())
    .filter((value) => value.length > 0 && value.length <= 128 && !/[\u0000-\u001f]/.test(value)))];

  if (!uuids.length) {
    return res.status(200).json(new ApiResponse(200, { statuses: [] }));
  }

  const [members, pendingRiplRequirements] = await Promise.all([
    Member.find({ uuid: { $in: uuids } })
      .select("uuid isVerified registrationStatus membershipStatus addressUpdateStatus productId currentUpgradeId")
      .populate("productId", "depositAmount termDuration")
      .populate("currentUpgradeId")
      .lean(),
    MemberRiplRequirement.find({ memberUuid: { $in: uuids }, status: "pending" })
      .select("memberUuid")
      .lean(),
  ]);
  const pendingRiplUuids = new Set(pendingRiplRequirements.map((item) => item.memberUuid));
  const memberIds = members.map((member) => member._id);
  const [latestPaidWithdrawals, savingsRows] = memberIds.length
    ? await Promise.all([
      SavingsWithdrawal.find({ memberId: { $in: memberIds }, status: "paid" })
        .select("memberId paidPeriodCount withdrawalType paidAt createdAt")
        .sort({ paidAt: -1, createdAt: -1, _id: -1 })
        .lean(),
      Savings.find({
        memberId: { $in: memberIds },
        installmentPeriod: { $lte: COMPLETED_PERIODS },
        status: { $in: ["Approved", "Partial"] },
      })
        .select("memberId type status installmentPeriod amount")
        .lean(),
    ])
    : [[], []];

  const memberByUuid = new Map(members.map((member) => [member.uuid, member]));
  const withdrawalByMemberId = new Map();
  const savingsByMemberId = new Map();
  for (const withdrawal of latestPaidWithdrawals) {
    const memberId = String(withdrawal.memberId);
    if (!withdrawalByMemberId.has(memberId)) withdrawalByMemberId.set(memberId, withdrawal);
  }
  for (const saving of savingsRows) {
    const memberId = String(saving.memberId);
    const memberSavings = savingsByMemberId.get(memberId) || [];
    memberSavings.push(saving);
    savingsByMemberId.set(memberId, memberSavings);
  }

  const statuses = uuids.map((uuid) => {
    const member = memberByUuid.get(uuid);
    if (!member) return { uuid, status: "not_member" };

    const memberId = String(member._id);
    const withdrawal = withdrawalByMemberId.get(memberId) || null;
    const contractPeriods = Math.min(
      COMPLETED_PERIODS,
      Math.max(1, Number(member.productId?.termDuration) || COMPLETED_PERIODS),
    );
    const schedule = calculateSavingsSchedule({
      termDuration: contractPeriods,
      baseDeposit: member.productId?.depositAmount || 0,
      upgrade: member.currentUpgradeId || null,
      savings: savingsByMemberId.get(memberId) || [],
    });
    const paidSchedulePeriods = schedule.periods.filter((period) => period.isFullyPaid).length;

    return {
      uuid,
      status: resolveMembershipStatus(member, withdrawal, paidSchedulePeriods, pendingRiplUuids.has(uuid)),
    };
  });

  return res.status(200).json(
    new ApiResponse(200, { statuses }, "Status anggota Koperasi berhasil diambil."),
  );
});

export { getAlumniMembershipStatuses, requirePanelApiKey };
