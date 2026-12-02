import crypto from "crypto";
import { Member } from "../models/member.model.js";
import { RiplMaster } from "../models/riplMaster.model.js";
import { MemberRiplRequirement } from "../models/memberRiplRequirement.model.js";
import { MemberRiplAcceptance } from "../models/memberRiplAcceptance.model.js";

export const hashRiplContent = (content) => crypto.createHash("sha256").update(String(content || ""), "utf8").digest("hex");

export async function getActiveRipl() {
  return RiplMaster.findOne({ status: "active" }).lean();
}

export async function getMemberRiplState(uuid, memberRecord = null) {
  const member = memberRecord || await Member.findOne({ uuid }).select("uuid riplText riplVersion riplAgreedAt").lean();
  if (!member) return { status: "member_missing", reacceptanceRequired: false };

  const pending = await MemberRiplRequirement.findOne({ memberUuid: uuid, status: "pending" }).sort({ requestedAt: -1 }).lean();
  if (pending) {
    return {
      status: "reacceptance_requested",
      reacceptanceRequired: true,
      requiredVersionKey: pending.requiredVersionKey,
      requiredVersionLabel: pending.requiredVersionLabel || pending.requiredVersionKey,
      requestedAt: pending.requestedAt,
    };
  }

  const active = await getActiveRipl();
  if (!active) return { status: "not_configured", reacceptanceRequired: false };

  const accepted = await MemberRiplAcceptance.exists({ memberUuid: uuid, versionKey: active.versionKey });
  if (accepted) return { status: "current", reacceptanceRequired: false, currentVersionKey: active.versionKey };
  if (!String(member.riplText || "").trim()) return { status: "snapshot_missing", reacceptanceRequired: false, currentVersionKey: active.versionKey };
  if (!String(member.riplVersion || "").trim()) return { status: "legacy_unknown", reacceptanceRequired: false, currentVersionKey: active.versionKey };
  return { status: "older_version", reacceptanceRequired: false, currentVersionKey: active.versionKey };
}

export async function requireCurrentRiplAcceptance(req, res, next) {
  try {
    const member = await Member.findById(req.member?.memberId).select("_id uuid").lean();
    if (!member) return res.status(401).json({ success: false, code: "MEMBER_NOT_FOUND", message: "Anggota tidak ditemukan." });
    const state = await getMemberRiplState(member.uuid, member);
    if (state.reacceptanceRequired) {
      return res.status(409).json({
        success: false,
        code: "RIPL_REACCEPTANCE_REQUIRED",
        requiredVersion: state.requiredVersionKey,
        message: "Setujui RIPL terbaru terlebih dahulu untuk melanjutkan akses tabungan.",
      });
    }
    req.riplMember = member;
    return next();
  } catch (error) {
    return res.status(503).json({ success: false, code: "RIPL_STATUS_UNAVAILABLE", message: "Status RIPL belum dapat diperiksa. Silakan coba lagi." });
  }
}

export async function requestMemberRipl(uuid, versionKey, actorId) {
  const [member, version, current, accepted] = await Promise.all([
    Member.findOne({ uuid }).select("uuid name").lean(),
    RiplMaster.findOne({ versionKey, status: "active" }).lean(),
    MemberRiplRequirement.findOne({ memberUuid: uuid, status: "pending" }).lean(),
    MemberRiplAcceptance.exists({ memberUuid: uuid, versionKey }),
  ]);
  if (!member) return { success: false, code: "MEMBER_NOT_FOUND", statusCode: 404, message: "Anggota tidak ditemukan." };
  if (!version) return { success: false, code: "RIPL_VERSION_NOT_ACTIVE", statusCode: 409, message: "Versi RIPL yang dipilih bukan versi aktif." };
  if (accepted) return { success: true, alreadyAccepted: true };
  if (current) {
    if (current.requiredVersionKey === versionKey) return { success: true, alreadyPending: true, data: current };
    return { success: false, code: "RIPL_REQUIREMENT_ALREADY_PENDING", statusCode: 409, message: "Anggota sudah memiliki permintaan tanda tangan yang belum selesai." };
  }
  try {
    const requirement = await MemberRiplRequirement.create({ memberUuid: uuid, requiredVersionKey: versionKey, requiredVersionLabel: version.displayLabel, requestedBy: actorId || null, requestedAt: new Date() });
    return { success: true, data: requirement };
  } catch (error) {
    if (error?.code === 11000) return { success: false, code: "RIPL_REQUIREMENT_ALREADY_PENDING", statusCode: 409, message: "Permintaan tanda tangan baru saja dibuat untuk anggota ini." };
    throw error;
  }
}

export async function refreshPendingRiplRequirements(versionKey, actorId) {
  const active = await RiplMaster.findOne({ versionKey, status: "active" }).select("displayLabel").lean();
  if (!active) throw new Error("Cannot refresh RIPL requirements without the active version.");
  const pending = await MemberRiplRequirement.find({ status: "pending", requiredVersionKey: { $ne: versionKey } }).select("_id requiredVersionKey requiredVersionLabel requestedBy requestedAt").lean();
  const changedAt = new Date();
  for (const requirement of pending) {
    await MemberRiplRequirement.updateOne(
      { _id: requirement._id, status: "pending", requiredVersionKey: requirement.requiredVersionKey },
      {
        $push: { versionHistory: { fromVersionKey: requirement.requiredVersionKey, toVersionKey: versionKey, changedBy: actorId || null, changedAt, fromRequestedBy: requirement.requestedBy || null, fromRequestedAt: requirement.requestedAt || null, reason: "active_version_changed" } },
        $set: { requiredVersionKey: versionKey, requiredVersionLabel: active.displayLabel, requestedBy: actorId || null, requestedAt: changedAt },
      },
    );
  }
  return pending.length;
}

export async function cancelMemberRiplRequirement(uuid, actorId) {
  const requirement = await MemberRiplRequirement.findOneAndUpdate(
    { memberUuid: uuid, status: "pending" },
    { $set: { status: "cancelled", cancelledBy: actorId || null, cancelledAt: new Date() } },
    { new: true },
  );
  return requirement;
}

export async function acceptMemberRipl({ uuid, memberId, versionKey, signaturePath }) {
  const [member, active, requirement] = await Promise.all([
    Member.findOne({ uuid }).select("_id uuid riplText riplVersion riplAgreedAt signatureImage").lean(),
    getActiveRipl(),
    MemberRiplRequirement.findOne({ memberUuid: uuid, status: "pending" }).lean(),
  ]);
  if (!member) return { success: false, code: "MEMBER_NOT_FOUND", statusCode: 404, message: "Anggota tidak ditemukan." };
  if (!active || active.versionKey !== versionKey || requirement?.requiredVersionKey !== versionKey) {
    return { success: false, code: "RIPL_VERSION_MISMATCH", statusCode: 409, message: "Versi RIPL berubah. Muat ulang halaman sebelum menyetujui." };
  }
  const acceptedAt = new Date();
  let receipt = await MemberRiplAcceptance.findOne({ memberUuid: uuid, versionKey }).lean();
  if (!receipt) {
    try {
      receipt = await MemberRiplAcceptance.create({
        memberUuid: uuid,
        memberId: memberId || member._id,
        versionKey,
        versionLabel: active.displayLabel,
        title: active.title,
        acceptedText: active.content,
        contentHash: active.contentHash || hashRiplContent(active.content),
        signatureImage: signaturePath,
        source: "reacceptance",
        acceptedAt,
      });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      receipt = await MemberRiplAcceptance.findOne({ memberUuid: uuid, versionKey }).lean();
    }
  }
  const completedAt = receipt?.acceptedAt || acceptedAt;
  const completion = await MemberRiplRequirement.updateOne(
    { _id: requirement._id, status: "pending", requiredVersionKey: versionKey },
    { $set: { status: "completed", completedAt, acceptanceId: receipt?._id || null } },
  );
  if (!completion.matchedCount) {
    return { success: false, code: "RIPL_VERSION_MISMATCH", statusCode: 409, message: "Versi RIPL berubah. Muat ulang halaman sebelum menyetujui." };
  }

  try {
    const memberUpdate = await Member.updateOne(
      { _id: member._id },
      { $set: { riplText: active.content, riplVersion: versionKey, riplAgreedAt: completedAt, signatureImage: receipt?.signatureImage || signaturePath } },
    );
    if (!memberUpdate.matchedCount) {
      await MemberRiplRequirement.updateOne(
        { _id: requirement._id, status: "completed", requiredVersionKey: versionKey, acceptanceId: receipt?._id || null },
        { $set: { status: "pending", completedAt: null, acceptanceId: null } },
      );
      return { success: false, code: "MEMBER_NOT_FOUND", statusCode: 404, message: "Anggota tidak ditemukan." };
    }
  } catch (error) {
    await MemberRiplRequirement.updateOne(
      { _id: requirement._id, status: "completed", requiredVersionKey: versionKey, acceptanceId: receipt?._id || null },
      { $set: { status: "pending", completedAt: null, acceptanceId: null } },
    ).catch(() => {});
    throw error;
  }
  return { success: true, data: { versionKey, acceptedAt: completedAt } };
}

export async function getMemberRiplSummaryMap(members = []) {
  const uuids = members.map((member) => member.uuid).filter(Boolean);
  const active = await getActiveRipl();
  if (!uuids.length) return new Map();
  const [pending, accepted] = await Promise.all([
    MemberRiplRequirement.find({ memberUuid: { $in: uuids }, status: "pending" }).select("memberUuid requiredVersionKey requiredVersionLabel requestedAt requestedBy").lean(),
    active ? MemberRiplAcceptance.find({ memberUuid: { $in: uuids }, versionKey: active.versionKey }).select("memberUuid").lean() : [],
  ]);
  const pendingMap = new Map(pending.map((item) => [item.memberUuid, item]));
  const acceptedSet = new Set(accepted.map((item) => item.memberUuid));
  return new Map(members.map((member) => {
    const requirement = pendingMap.get(member.uuid);
    let status = "not_configured";
    if (requirement) status = "reacceptance_requested";
    else if (!active) status = "not_configured";
    else if (acceptedSet.has(member.uuid)) status = "current";
    else if (!String(member.riplText || "").trim()) status = "snapshot_missing";
    else if (!String(member.riplVersion || "").trim()) status = "legacy_unknown";
    else status = "older_version";
    return [member.uuid, { status, reacceptanceRequired: Boolean(requirement), requiredVersionKey: requirement?.requiredVersionKey || "", requiredVersionLabel: requirement?.requiredVersionLabel || "", requestedAt: requirement?.requestedAt || null, currentVersionKey: active?.versionKey || "" }];
  }));
}
