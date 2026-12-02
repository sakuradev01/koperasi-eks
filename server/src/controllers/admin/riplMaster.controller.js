import crypto from "crypto";
import { Member } from "../../models/member.model.js";
import { RiplMaster } from "../../models/riplMaster.model.js";
import { MemberRiplAcceptance } from "../../models/memberRiplAcceptance.model.js";
import { MemberRiplRequirement } from "../../models/memberRiplRequirement.model.js";
import { getActiveRipl, hashRiplContent, requestMemberRipl, cancelMemberRiplRequirement, refreshPendingRiplRequirements } from "../../services/ripl.service.js";

const actorId = (req) => req.user?.userId || req.user?._id || req.user?.id || null;
const safeError = (res, error) => res.status(error.statusCode || 500).json({ success: false, code: error.code || "RIPL_ERROR", message: error.statusCode ? error.message : "Permintaan RIPL gagal diproses." });

export async function listRiplVersions(_req, res) {
  const [versions, acceptanceCounts] = await Promise.all([
    RiplMaster.find().populate("createdBy updatedBy activatedBy", "name username").sort({ createdAt: -1 }).lean(),
    MemberRiplAcceptance.aggregate([
      { $group: { _id: "$versionKey", acceptedMemberCount: { $sum: 1 }, lastAcceptedAt: { $max: "$acceptedAt" } } },
    ]),
  ]);
  const countsByVersion = new Map(acceptanceCounts.map((item) => [item._id, item]));
  const data = versions.map((version) => ({
    ...version,
    acceptedMemberCount: countsByVersion.get(version.versionKey)?.acceptedMemberCount || 0,
    lastAcceptedAt: countsByVersion.get(version.versionKey)?.lastAcceptedAt || null,
  }));
  return res.json({ success: true, data });
}

export async function createRiplDraft(req, res) {
  const title = String(req.body?.title || "").trim();
  const displayLabel = String(req.body?.displayLabel || "").trim();
  const content = String(req.body?.content || "").trim();
  if (!title || !displayLabel || !content) return res.status(400).json({ success: false, code: "RIPL_FIELDS_REQUIRED", message: "Judul, label versi, dan isi RIPL wajib diisi." });
  const versionKey = `ripl-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${crypto.randomUUID().slice(0, 8)}`;
  const data = await RiplMaster.create({ versionKey, displayLabel, title, content, contentHash: hashRiplContent(content), status: "draft", createdBy: actorId(req), updatedBy: actorId(req) });
  return res.status(201).json({ success: true, data });
}

export async function updateRiplDraft(req, res) {
  const version = await RiplMaster.findOne({ versionKey: req.params.versionKey, status: "draft" });
  if (!version) return res.status(404).json({ success: false, code: "RIPL_DRAFT_NOT_FOUND", message: "Draft RIPL tidak ditemukan atau sudah dipublikasikan." });
  const title = String(req.body?.title || "").trim();
  const displayLabel = String(req.body?.displayLabel || "").trim();
  const content = String(req.body?.content || "").trim();
  if (!title || !displayLabel || !content) return res.status(400).json({ success: false, code: "RIPL_FIELDS_REQUIRED", message: "Judul, label versi, dan isi RIPL wajib diisi." });
  version.title = title;
  version.displayLabel = displayLabel;
  version.content = content;
  version.contentHash = hashRiplContent(content);
  version.updatedBy = actorId(req);
  await version.save();
  return res.json({ success: true, data: version });
}

export async function deleteRiplDraft(req, res) {
  const result = await RiplMaster.deleteOne({ versionKey: req.params.versionKey, status: "draft" });
  if (!result.deletedCount) return res.status(404).json({ success: false, code: "RIPL_DRAFT_NOT_FOUND", message: "Draft RIPL tidak ditemukan atau sudah dipublikasikan." });
  return res.json({ success: true, message: "Draft RIPL dihapus." });
}

export async function activateRiplDraft(req, res) {
  const target = await RiplMaster.findOne({ versionKey: req.params.versionKey, status: "draft" });
  if (!target) return res.status(404).json({ success: false, code: "RIPL_DRAFT_NOT_FOUND", message: "Draft RIPL tidak ditemukan atau sudah dipublikasikan." });
  const previous = await RiplMaster.findOne({ status: "active" });
  try {
    if (previous) {
      previous.status = "archived";
      await previous.save();
    }
    target.status = "active";
    target.activatedBy = actorId(req);
    target.activatedAt = new Date();
    target.updatedBy = actorId(req);
    await target.save();
  } catch (error) {
    if (previous) await RiplMaster.updateOne({ _id: previous._id, status: "archived" }, { $set: { status: "active" } }).catch(() => {});
    throw error;
  }
  let refreshedRequirements = 0;
  try {
    refreshedRequirements = await refreshPendingRiplRequirements(target.versionKey, actorId(req));
  } catch (error) {
    console.error("Refresh pending RIPL requests failed after activation:", error.message);
    if (previous) {
      try {
        await RiplMaster.updateOne(
          { _id: target._id, status: "active" },
          { $set: { status: "draft", activatedBy: null, activatedAt: null } },
        );
        await RiplMaster.updateOne(
          { _id: previous._id, status: "archived" },
          { $set: { status: "active" } },
        );
        await refreshPendingRiplRequirements(previous.versionKey, actorId(req));
        return res.status(500).json({ success: false, code: "RIPL_PENDING_REFRESH_FAILED", message: "Aktivasi dibatalkan karena permintaan anggota gagal diperbarui. Coba ulangi aktivasi." });
      } catch (rollbackError) {
        console.error("RIPL activation rollback failed:", rollbackError.message);
      }
    }
    return res.status(500).json({ success: false, code: "RIPL_PENDING_REFRESH_FAILED", message: "Aktivasi RIPL belum selesai diperbarui. Periksa status versi dan permintaan anggota sebelum mencoba lagi." });
  }
  return res.json({ success: true, data: target, refreshedRequirements, message: `Versi RIPL aktif. Tidak ada anggota baru yang diminta tanda tangan; ${refreshedRequirements} permintaan yang sudah ada diperbarui ke versi terbaru.` });
}

export async function getActiveRiplAdmin(_req, res) {
  const data = await getActiveRipl();
  if (!data) return res.status(404).json({ success: false, code: "RIPL_NOT_CONFIGURED", message: "Belum ada versi RIPL aktif." });
  return res.json({ success: true, data });
}

export async function requestRiplForMember(req, res) {
  const active = await getActiveRipl();
  if (!active) return res.status(409).json({ success: false, code: "RIPL_NOT_CONFIGURED", message: "Aktifkan versi RIPL terlebih dahulu." });
  const result = await requestMemberRipl(req.params.uuid, active.versionKey, actorId(req));
  if (!result.success) return safeError(res, result);
  return res.status(result.alreadyPending || result.alreadyAccepted ? 200 : 201).json({ success: true, data: result.data || null, version: { versionKey: active.versionKey, displayLabel: active.displayLabel }, alreadyPending: Boolean(result.alreadyPending), alreadyAccepted: Boolean(result.alreadyAccepted) });
}

export async function requestRiplForMembersBulk(req, res) {
  const active = await getActiveRipl();
  if (!active) return res.status(409).json({ success: false, code: "RIPL_NOT_CONFIGURED", message: "Aktifkan versi RIPL terlebih dahulu." });
  const uuids = Array.isArray(req.body?.uuids) ? [...new Set(req.body.uuids.map((uuid) => String(uuid || "").trim()).filter(Boolean))] : [];
  if (!uuids.length || uuids.length > 500) return res.status(400).json({ success: false, code: "RIPL_MEMBER_SELECTION_INVALID", message: "Pilih antara 1 sampai 500 anggota." });
  const results = await Promise.all(uuids.map(async (uuid) => ({ uuid, ...(await requestMemberRipl(uuid, active.versionKey, actorId(req))) })));
  return res.json({ success: true, data: { version: { versionKey: active.versionKey, displayLabel: active.displayLabel }, requested: results.filter((item) => item.success && !item.alreadyPending && !item.alreadyAccepted).length, alreadyPending: results.filter((item) => item.success && item.alreadyPending).length, alreadyAccepted: results.filter((item) => item.success && item.alreadyAccepted).length, rejected: results.filter((item) => !item.success).map(({ uuid, code, message }) => ({ uuid, code, message })) } });
}

export async function cancelRiplForMember(req, res) {
  const data = await cancelMemberRiplRequirement(req.params.uuid, actorId(req));
  if (!data) return res.status(404).json({ success: false, code: "RIPL_REQUIREMENT_NOT_PENDING", message: "Tidak ada permintaan tanda tangan yang menunggu." });
  return res.json({ success: true, data });
}

export async function getMemberRiplHistory(req, res) {
  const [acceptances, requirements] = await Promise.all([
    MemberRiplAcceptance.find({ memberUuid: req.params.uuid }).sort({ acceptedAt: -1 }).lean(),
    MemberRiplRequirement.find({ memberUuid: req.params.uuid }).populate("requestedBy cancelledBy", "name username").sort({ requestedAt: -1 }).lean(),
  ]);
  return res.json({ success: true, data: { acceptances, requirements } });
}

export async function getRiplVersionAcceptances(req, res) {
  const version = await RiplMaster.findOne({ versionKey: req.params.versionKey })
    .select("versionKey displayLabel title status historicalFrom historicalTo")
    .lean();
  if (!version) return res.status(404).json({ success: false, code: "RIPL_VERSION_NOT_FOUND", message: "Versi RIPL tidak ditemukan." });

  const acceptances = await MemberRiplAcceptance.find({ versionKey: version.versionKey })
    .select("memberUuid versionLabel source acceptedAt createdAt signatureImage")
    .sort({ acceptedAt: 1, createdAt: 1 })
    .lean();
  const members = await Member.find({ uuid: { $in: acceptances.map((item) => item.memberUuid) } })
    .select("uuid name")
    .lean();
  const memberByUuid = new Map(members.map((member) => [member.uuid, member]));
  const data = acceptances.map((acceptance) => ({
    uuid: acceptance.memberUuid,
    name: memberByUuid.get(acceptance.memberUuid)?.name || "Data anggota tidak tersedia",
    versionLabel: acceptance.versionLabel || version.displayLabel,
    source: acceptance.source,
    acceptedAt: acceptance.acceptedAt,
    signatureSaved: Boolean(acceptance.signatureImage),
  }));
  return res.json({ success: true, data: { version, acceptedMemberCount: data.length, members: data } });
}
