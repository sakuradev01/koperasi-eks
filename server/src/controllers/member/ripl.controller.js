import crypto from "crypto";
import { Member } from "../../models/member.model.js";
import { MemberRiplRequirement } from "../../models/memberRiplRequirement.model.js";
import { getActiveRipl, getMemberRiplState, acceptMemberRipl } from "../../services/ripl.service.js";
import { saveBase64ImageToFile } from "../../utils/uploadsDir.js";

export async function getPublicActiveRipl(_req, res) {
  try {
    const active = await getActiveRipl();
    if (!active) return res.status(404).json({ success: false, code: "RIPL_NOT_CONFIGURED", message: "Belum ada versi RIPL aktif." });
    return res.json({ success: true, data: { version: active.versionKey, versionKey: active.versionKey, title: active.title, displayLabel: active.displayLabel, content: active.content, contentHash: active.contentHash } });
  } catch {
    return res.status(503).json({ success: false, code: "RIPL_STATUS_UNAVAILABLE", message: "RIPL belum dapat dimuat." });
  }
}

export async function acceptMemberRiplController(req, res) {
  const uuid = String(req.member?.uuid || "").trim();
  const versionKey = String(req.body?.version || req.body?.versionKey || "").trim();
  const signatureImage = String(req.body?.signatureImage || "").trim();
  if (!uuid || !versionKey) return res.status(400).json({ success: false, code: "RIPL_VERSION_REQUIRED", message: "Versi RIPL tidak lengkap." });
  if (!/^data:image\/(png|jpeg|webp);base64,/i.test(signatureImage)) return res.status(400).json({ success: false, code: "RIPL_SIGNATURE_REQUIRED", message: "Tanda tangan digital wajib diisi." });
  if (Buffer.byteLength(signatureImage, "utf8") > 2 * 1024 * 1024) return res.status(413).json({ success: false, code: "RIPL_SIGNATURE_TOO_LARGE", message: "Ukuran tanda tangan terlalu besar." });

  const [member, state, active, pending] = await Promise.all([
    Member.findById(req.member.memberId).select("_id uuid").lean(),
    getMemberRiplState(uuid),
    getActiveRipl(),
    MemberRiplRequirement.findOne({ memberUuid: uuid, status: "pending" }).lean(),
  ]);
  if (!member) return res.status(401).json({ success: false, code: "MEMBER_NOT_FOUND", message: "Anggota tidak ditemukan." });
  if (state.status !== "reacceptance_requested" || !pending) return res.status(409).json({ success: false, code: "RIPL_REQUIREMENT_NOT_PENDING", message: "Tidak ada permintaan tanda tangan RIPL yang menunggu." });
  if (!active || active.versionKey !== versionKey || pending.requiredVersionKey !== versionKey) return res.status(409).json({ success: false, code: "RIPL_VERSION_MISMATCH", requiredVersion: pending.requiredVersionKey, message: "Versi RIPL berubah. Muat ulang halaman sebelum menyetujui." });

  const signaturePath = saveBase64ImageToFile(signatureImage, "members", `ripl-${crypto.randomUUID()}`);
  if (!signaturePath || /^data:image\//i.test(String(signaturePath))) return res.status(500).json({ success: false, code: "RIPL_SIGNATURE_STORAGE_FAILED", message: "Tanda tangan gagal disimpan. Silakan coba lagi." });
  const result = await acceptMemberRipl({ uuid, memberId: member._id, versionKey, signaturePath });
  if (!result.success) return res.status(result.statusCode || 409).json({ success: false, code: result.code, message: result.message });
  return res.json({ success: true, message: "Persetujuan RIPL terbaru berhasil disimpan.", data: result.data });
}
