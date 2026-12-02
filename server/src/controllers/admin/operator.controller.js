import { User } from "../../models/user.model.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { ApiError } from "../../utils/ApiError.js";
import { ApiResponse } from "../../utils/ApiResponse.js";
import { normalizeSavingsPermission } from "../../utils/permissions.js";

// Default permissions untuk operator baru
const DEFAULT_OPERATOR_PERMISSIONS = {
  dashboard: { view: true, create: false, edit: false, delete: false },
  simpanan: { view: false, create: false, edit: false, delete: false, editCoaOnly: false },
  donasi: { view: false, create: false, edit: false, delete: false },
  manajemenPinjaman: { view: false, create: false, edit: false, delete: false },
  danaDarurat: { view: false, create: false, edit: false, delete: false },
  laporan: { view: false, create: false, edit: false, delete: false },
  invoice: { view: false, create: false, edit: false, delete: false },
  anggota: { view: false, create: false, edit: false, delete: false },
  riplMaster: { view: false, create: false, edit: false, delete: false },
  produkSimpanan: { view: false, create: false, edit: false, delete: false },
  produkPinjaman: { view: false, create: false, edit: false, delete: false },
  expenses: { view: false, create: false, edit: false, delete: false },
  akuntansi: { view: false, create: false, edit: false, delete: false },
  reports: { view: false, create: false, edit: false, delete: false },
  pengaturan: { view: false, create: false, edit: false, delete: false },
};

const cloneDefaultPermissions = () =>
  Object.fromEntries(
    Object.entries(DEFAULT_OPERATOR_PERMISSIONS).map(([key, value]) => [
      key,
      { ...value },
    ]),
  );

const mergeOperatorPermissions = (permissions = {}, existing = null) => {
  const merged = existing
    ? Object.fromEntries(
        Object.entries(existing).map(([key, value]) => [
          key,
          value && typeof value === "object" ? { ...value } : value,
        ]),
      )
    : cloneDefaultPermissions();

  for (const [key, value] of Object.entries(permissions || {})) {
    if (!value || typeof value !== "object") continue;
    const defaultPermission = DEFAULT_OPERATOR_PERMISSIONS[key];
    const currentPermission =
      merged[key] && typeof merged[key] === "object" ? merged[key] : {};
    merged[key] = {
      ...(defaultPermission || {}),
      ...currentPermission,
      ...value,
    };
  }

  if (merged.simpanan && typeof merged.simpanan === "object") {
    merged.simpanan = normalizeSavingsPermission(merged.simpanan);
  }

  return merged;
};

// GET /api/operators — List semua operator
export const getAllOperators = asyncHandler(async (req, res) => {
  const operators = await User.find(
    { role: "operator" },
    { password: 0 }
  ).sort({ createdAt: -1 });

  res.status(200).json(
    new ApiResponse(200, operators, "Data operator berhasil diambil")
  );
});

// POST /api/operators — Create operator baru
export const createOperator = async (req, res) => {
  try {
    const { username, password, name, permissions } = req.body;

    // Validasi input
    if (!username || !password || !name) {
      return res.status(400).json({
        success: false,
        message: "Username, password, dan nama wajib diisi",
      });
    }

    if (password.length < 6) {
      return res.status(400).json({
        success: false,
        message: "Password minimal 6 karakter",
      });
    }

    // Cek duplikat username
    const existing = await User.findOne({ username });
    if (existing) {
      return res.status(400).json({
        success: false,
        message: "Username sudah digunakan",
      });
    }

    // Merge permissions dengan default.  Mode editCoaOnly selalu dinormalisasi
    // agar create/delete tidak bisa ikut aktif karena payload lama/stale.
    const mergedPermissions = mergeOperatorPermissions(permissions);

    const operator = await User.create({
      username,
      password,
      name,
      role: "operator",
      permissions: mergedPermissions,
      isActive: true,
    });

    return res.status(201).json({
      success: true,
      data: operator.toJSON(),
      message: "Operator berhasil dibuat",
    });
  } catch (error) {
    console.error("CREATE OPERATOR ERROR:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Internal server error",
      error: error.toString(),
      stack: process.env.NODE_ENV === "development" ? error.stack : undefined,
    });
  }
};

// PUT /api/operators/:id — Update operator
export const updateOperator = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { username, password, name, permissions, isActive } = req.body;

  const operator = await User.findById(id);
  if (!operator || operator.role !== "operator") {
    throw new ApiError(404, "Operator tidak ditemukan");
  }

  // Update username — cek duplikat
  if (username && username !== operator.username) {
    const existing = await User.findOne({ username });
    if (existing) {
      throw new ApiError(400, "Username sudah digunakan");
    }
    operator.username = username;
  }

  if (name) operator.name = name;
  if (typeof isActive === "boolean") operator.isActive = isActive;

  // Update password
  if (password) {
    if (password.length < 6) {
      throw new ApiError(400, "Password minimal 6 karakter");
    }
    operator.password = password;
  }

  // Update permissions. Mixed type needs a NEW object reference + markModified,
  // otherwise Mongoose can skip persisting nested changes.
  if (permissions && typeof permissions === "object") {
    operator.permissions = mergeOperatorPermissions(
      permissions,
      operator.permissions || {},
    );
    operator.markModified("permissions");
  }

  await operator.save();

  res.status(200).json(
    new ApiResponse(200, operator.toJSON(), "Operator berhasil diupdate")
  );
});

// DELETE /api/operators/:id — Delete operator
export const deleteOperator = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const operator = await User.findOneAndDelete({ _id: id, role: "operator" });
  if (!operator) {
    throw new ApiError(404, "Operator tidak ditemukan");
  }

  res.status(200).json(
    new ApiResponse(200, null, "Operator berhasil dihapus")
  );
});

// PATCH /api/operators/:id/toggle-status — Aktif/nonaktifkan operator
export const toggleOperatorStatus = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const operator = await User.findById(id);
  if (!operator || operator.role !== "operator") {
    throw new ApiError(404, "Operator tidak ditemukan");
  }

  operator.isActive = !operator.isActive;
  await operator.save();

  res.status(200).json(
    new ApiResponse(200, operator.toJSON(), `Operator berhasil ${operator.isActive ? "diaktifkan" : "dinonaktifkan"}`)
  );
});
