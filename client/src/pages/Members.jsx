import { useEffect, useState, useMemo } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import api from "../api/index.jsx";
import Pagination from "../components/Pagination.jsx";
import ConfirmDialog from "../components/ConfirmDialog.jsx";
import MemberDocumentImage from "../components/MemberDocumentImage.jsx";
import MultiSelectFilter from "../components/MultiSelectFilter.jsx";
import {
  getMemberInvoiceStatusEntries,
  matchesMemberInvoiceStatus,
  MEMBER_INVOICE_STATUS_ORDER,
} from "../utils/memberInvoiceStatus.js";
import { toast } from "react-toastify";

const getRegistrationStatus = (member) => {
  const explicit = String(member?.registrationStatus || "").toLowerCase();
  if (["pending", "approved", "rejected"].includes(explicit)) return explicit;
  return member?.isVerified ? "approved" : "pending";
};

const MEMBERSHIP_STATUS_META = {
  legacy: { label: "Lama — belum diatur", badgeClass: "bg-slate-100 text-slate-700" },
  draft: { label: "Draft — tabungan belum dibuka", badgeClass: "bg-amber-100 text-amber-800" },
  active: { label: "Aktif", badgeClass: "bg-emerald-100 text-emerald-800" },
  inactive: { label: "Nonaktif — tabungan ditutup", badgeClass: "bg-slate-200 text-slate-700" },
};

const INVOICE_STATUS_META = {
  draft: { label: "Draft", badgeClass: "bg-slate-100 text-slate-700" },
  sent: { label: "Sent", badgeClass: "bg-blue-100 text-blue-800" },
  partial: { label: "Partial", badgeClass: "bg-amber-100 text-amber-800" },
  paid: { label: "Paid", badgeClass: "bg-emerald-100 text-emerald-800" },
  overdue: { label: "Overdue", badgeClass: "bg-red-100 text-red-800" },
};

const SAVINGS_STATUS_OPTIONS = [
  { value: "completed", label: "✅ Lunas" },
  { value: "not_completed", label: "⏳ Belum Lunas" },
];

const INVOICE_STATUS_OPTIONS = [
  { value: "none", label: "Belum Ada Invoice" },
  ...MEMBER_INVOICE_STATUS_ORDER.map((status) => ({
    value: status,
    label: INVOICE_STATUS_META[status].label,
  })),
];

const VERIFICATION_STATUS_OPTIONS = [
  { value: "verified", label: "✅ Terverifikasi" },
  { value: "unverified", label: "🕐 Belum Verifikasi" },
  { value: "rejected", label: "❌ Ditolak" },
  { value: "address-pending", label: "📍 Alamat Pending" },
  { value: "identity-pending", label: "🤳 Wajah Pending" },
];

const MEMBERSHIP_STATUS_OPTIONS = Object.entries(MEMBERSHIP_STATUS_META).map(
  ([value, meta]) => ({ value, label: meta.label }),
);

const WITHDRAWAL_STATUS_OPTIONS = [
  { value: "none", label: "Belum Ada Pengajuan" },
  { value: "submitted", label: "Menunggu Finance" },
  { value: "reviewing", label: "Ditinjau" },
  { value: "approved", label: "Disetujui" },
  { value: "waiting_payment", label: "Menunggu Pencairan" },
  { value: "rejected", label: "Ditolak" },
  { value: "paid", label: "Sudah Dibayar" },
];

const getMembershipStatus = (member) => {
  const status = String(
    member?.membershipStatusClassification || member?.membershipStatusRaw || "",
  ).toLowerCase();
  return Object.prototype.hasOwnProperty.call(MEMBERSHIP_STATUS_META, status) ? status : "active";
};


const normalizeDateInputValue = (value) => {
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;

  const parsedDate = new Date(value);
  if (Number.isNaN(parsedDate.getTime())) return "";

  return parsedDate.toISOString().slice(0, 10);
};

const Members = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [members, setMembers] = useState([]);
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showModal, setShowModal] = useState(false);
  const [editingMember, setEditingMember] = useState(null);
  const [attachmentPreview, setAttachmentPreview] = useState(null);

  // Confirm dialog state
  const [confirmDialog, setConfirmDialog] = useState({
    isOpen: false,
    title: "",
    message: "",
    type: "warning",
    onConfirm: () => {},
  });
  const [confirmLoading, setConfirmLoading] = useState(false);

  // 🔴 NEW: state untuk UUID student & dropdown
  const [availableUuids, setAvailableUuids] = useState([]);
  const [filteredUuids, setFilteredUuids] = useState([]);
  const [showUuidDropdown, setShowUuidDropdown] = useState(false);
  const [loadingUuids, setLoadingUuids] = useState(false);
  
  // Pagination state
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 10;
  
  // Search & Filter state
  const [searchTerm, setSearchTerm] = useState("");
  const [filterStatus, setFilterStatus] = useState([]);
  const [filterVerification, setFilterVerification] = useState([]);
  const [filterInvoiceStatus, setFilterInvoiceStatus] = useState([]);
  const [filterWithdrawalStatus, setFilterWithdrawalStatus] = useState([]);
  const [filterMembershipStatus, setFilterMembershipStatus] = useState([]);
  const [filterRiplStatus, setFilterRiplStatus] = useState("");
  const [filterProduct, setFilterProduct] = useState([]);
  const [selectedMemberUuids, setSelectedMemberUuids] = useState([]);
  const [exporting, setExporting] = useState(false);
  const [verifyMember, setVerifyMember] = useState(null);
  const [verifyConfirmed, setVerifyConfirmed] = useState(false);
  const [verifyLoading, setVerifyLoading] = useState(false);
  const [verifyLoadingDetail, setVerifyLoadingDetail] = useState(false);
  const [verifyMembershipStatus, setVerifyMembershipStatus] = useState("draft");
  const [registrationRejectTarget, setRegistrationRejectTarget] = useState(null);
  const [registrationRejectReason, setRegistrationRejectReason] = useState("");
  const [registrationRejectLoading, setRegistrationRejectLoading] = useState(false);
  const [formData, setFormData] = useState({
    uuid: "",
    name: "",
    gender: "L",
    phone: "",
    city: "",
    completeAddress: "",
    accountNumber: "",
    bankName: "",
    accountHolderName: "",
    nik: "",
    birthPlace: "",
    birthDate: "",
    email: "",
    riplText: "",
    riplVersion: "",
    riplAgreedAt: "",
    signatureImage: "",
    ktpImage: "",
    selfieImage: "",
    livenessLeftImage: "",
    livenessRightImage: "",
    faceMatchScore: null,
    username: "",
    password: "",
    productId: "",
    savingsStartDate: "", // Tanggal mulai tabungan
    membershipStatus: "active",
  });
  useEffect(() => {
    // Read URL query param for filter
    const filterParam = searchParams.get("filter");
    if (filterParam === "unverified") {
      setFilterVerification(["unverified"]);
    } else if (filterParam === "address-pending") {
      setFilterVerification(["address-pending"]);
    } else if (filterParam === "identity-pending") {
      setFilterVerification(["identity-pending"]);
    } else if (filterParam === "rejected") {
      setFilterVerification(["rejected"]);
    }
    const withdrawalStatusParam = searchParams.get("withdrawalStatus");
    if (withdrawalStatusParam) setFilterWithdrawalStatus(withdrawalStatusParam.split(",").filter(Boolean));
    fetchMembers();
    fetchProducts();
    fetchAvailableUuids(); // 🔴 NEW: ambil daftar UUID dari API student
  }, []);

  const fetchProducts = async () => {
    try {
      const response = await api.get("/api/admin/products");
      if (response.data.success) {
        setProducts(response.data.data.filter(product => product.isActive));
      }
    } catch (err) {
      console.error("Products fetch error:", err);
    }
  };

  const fetchMembers = async () => {
    try {
      const response = await api.get("/api/admin/members");
      if (response.data.success) {
        setMembers(response.data.data);
      }
    } catch (err) {
      setError("Gagal memuat data anggota");
      console.error("Members fetch error:", err);
    } finally {
      setLoading(false);
    }
  };

  // 🔴 NEW: ambil semua UUID student
  const fetchAvailableUuids = async () => {
    setLoadingUuids(true);
    try {
      const response = await fetch("https://student.samit.co.id/api/students/uuids");
      const data = await response.json();
      if (data.success) {
        setAvailableUuids(data.data);
        setFilteredUuids(data.data);
      }
    } catch (error) {
      console.error("Error fetching UUIDs:", error);
    } finally {
      setLoadingUuids(false);
    }
  };

  // 🔴 NEW: ambil data student berdasarkan UUID & auto-fill form
  const fetchStudentInfo = async (uuid) => {
    try {
      const response = await fetch(`https://student.samit.co.id/api/students/info/${uuid}`);
      const data = await response.json();
      if (data.success) {
        const studentData = data.data;

        setFormData((prev) => ({
          ...prev,
          uuid: uuid,
          name: studentData.name || prev.name,
          phone: studentData.phone || "",
          city: prev.city || studentData.birth_place || "",
          gender: String(studentData.gender || prev.gender || "L").toUpperCase() === "L" ? "L" : "P",
          email: studentData.email || prev.email,
          birthPlace: studentData.birth_place || prev.birthPlace,
          birthDate: normalizeDateInputValue(studentData.birth_date),
          completeAddress: prev.completeAddress || "-", // default alamat
          username: generateUsername(studentData.name || prev.name || ""), // username dari nama
        }));
      }
    } catch (error) {
      console.error("Error fetching student info:", error);
    }
  };

  // 🔴 NEW: generate username dari nama
  const generateUsername = (name) => {
    return name
      .toLowerCase()
      .replace(/\s+/g, ".") // spasi -> titik
      .replace(/[^a-z0-9.]/g, ""); // buang karakter aneh
  };

  // 🔴 NEW: handle perubahan input UUID + filter dropdown
  const handleUuidChange = (value) => {
    setFormData((prev) => ({ ...prev, uuid: value }));

    const filtered = availableUuids.filter((uuid) =>
      uuid.toLowerCase().includes(value.toLowerCase())
    );
    setFilteredUuids(filtered);
    setShowUuidDropdown(value.length > 0 && filtered.length > 0);
  };

  // 🔴 NEW: pilih UUID dari dropdown
  const handleUuidSelect = (selectedUuid) => {
    setShowUuidDropdown(false);
    fetchStudentInfo(selectedUuid);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    
    // Validation
    if (!formData.name.trim()) {
      toast.error("⚠️ Nama anggota wajib diisi");
      return;
    }
    if (!formData.uuid.trim()) {
      toast.error("⚠️ UUID anggota wajib diisi");
      return;
    }
    
    try {
      if (editingMember) {
        const response = await api.put(
          `/api/admin/members/${editingMember.uuid}`,
          formData
        );
        if (response.data.success) {
          toast.success("✅ Data anggota berhasil diperbarui");
          fetchMembers();
          setShowModal(false);
          setEditingMember(null);
        }
      } else {
        // Ensure password is provided for new member
        const memberData = {
          ...formData,
          password: formData.password || "default123",
        };
        const response = await api.post("/api/admin/members", memberData);
        if (response.data.success) {
          toast.success("🎉 Anggota baru berhasil ditambahkan");
          fetchMembers();
          setShowModal(false);
          // 🔴 NEW: reset uuid juga
          setFormData({
            uuid: "",
            name: "",
            gender: "L",
            phone: "",
            city: "",
            completeAddress: "",
            accountNumber: "",
            bankName: "",
            accountHolderName: "",
            nik: "",
            birthPlace: "",
            birthDate: "",
            email: "",
            riplText: "",
            riplVersion: "",
            riplAgreedAt: "",
            signatureImage: "",
            ktpImage: "",
            selfieImage: "",
            livenessLeftImage: "",
            livenessRightImage: "",
            faceMatchScore: null,
            username: "",
            password: "",
            productId: "",
            savingsStartDate: "",
            membershipStatus: "active",
          });
        }
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Gagal menyimpan data");
      setError("Gagal menyimpan data");
      console.error("Submit error:", err);
    }
  };

  const handleEdit = async (member) => {
    setEditingMember(member);
    setFormData({
      uuid: member.uuid,
      name: member.name,
      gender: member.gender,
      phone: member.phone || "",
      city: member.city || "",
      completeAddress: member.completeAddress || "",
      accountNumber: member.accountNumber || "",
      bankName: member.bankName || "",
      accountHolderName: member.accountHolderName || "",
      nik: member.nik || "",
      birthPlace: member.birthPlace || "",
      birthDate: normalizeDateInputValue(member.birthDate),
      email: member.email || "",
      riplText: member.riplText || "",
      riplVersion: member.riplVersion || "",
      riplAgreedAt: member.riplAgreedAt || "",
      signatureImage: member.signatureImage || "",
      ktpImage: member.ktpImage || "",
      selfieImage: member.selfieImage || "",
      livenessLeftImage: member.livenessLeftImage || "",
      livenessRightImage: member.livenessRightImage || "",
      faceMatchScore: member.faceMatchScore ?? null,
      username: member.user?.username || "",
      password: "",
      productId: member.productId || "",
      savingsStartDate: member.savingsStartDate ? member.savingsStartDate.split("T")[0] : "",
      membershipStatus: member.membershipStatusRaw || "",
    });
    setShowModal(true);
    // List API strips base64 docs for perf — reload full member for edit form images
    try {
      const res = await api.get(`/api/admin/members/${member.uuid}`);
      if (res.data?.success && res.data.data) {
        const full = res.data.data;
        setEditingMember(full);
        setFormData((prev) => ({
          ...prev,
          riplText: full.riplText || "",
          riplVersion: full.riplVersion || "",
          riplAgreedAt: full.riplAgreedAt || "",
          signatureImage: full.signatureImage || "",
          ktpImage: full.ktpImage || "",
          selfieImage: full.selfieImage || "",
          livenessLeftImage: full.livenessLeftImage || "",
          livenessRightImage: full.livenessRightImage || "",
          faceMatchScore: full.faceMatchScore ?? null,
          membershipStatus: full.membershipStatusRaw || "",
          membershipStatusClassification: full.membershipStatusClassification || "legacy",
        }));
      }
    } catch (err) {
      console.error("Load member detail for edit:", err);
      toast.error("Gagal memuat foto/dokumen anggota (data teks tetap bisa diedit)");
    }
  };

  const handleDelete = (uuid, memberName) => {
    setConfirmDialog({
      isOpen: true,
      title: "Hapus Anggota",
      message: `Apakah Anda yakin ingin menghapus anggota "${memberName}"? Data simpanan terkait juga akan terpengaruh.`,
      type: "danger",
      onConfirm: async () => {
        setConfirmLoading(true);
        try {
          const response = await api.delete(`/api/admin/members/${uuid}`);
          if (response.data.success) {
            toast.success("🗑️ Anggota berhasil dihapus");
            fetchMembers();
          }
        } catch (err) {
          toast.error("Gagal menghapus data");
          setError("Gagal menghapus data");
          console.error("Delete error:", err);
        } finally {
          setConfirmLoading(false);
          setConfirmDialog(prev => ({ ...prev, isOpen: false }));
        }
      },
    });
  };

  const openVerifyPreview = async (member) => {
    setVerifyMember(member);
    setVerifyConfirmed(false);
    setVerifyMembershipStatus(
      ["draft", "active", "inactive"].includes(member.membershipStatusRaw)
        ? member.membershipStatusRaw
        : "draft",
    );
    setVerifyLoadingDetail(true);
    try {
      // List intentionally omits ktp/selfie/liveness/signature/ripl — detail has full docs
      const res = await api.get(`/api/admin/members/${member.uuid}`);
      if (res.data?.success && res.data.data) {
        const detail = { ...member, ...res.data.data, totalSavings: member.totalSavings };
        setVerifyMember(detail);
        setVerifyMembershipStatus(
          ["draft", "active", "inactive"].includes(detail.membershipStatusRaw)
            ? detail.membershipStatusRaw
            : "draft",
        );
      }
    } catch (err) {
      console.error("Load member detail for verify:", err);
      toast.error("Gagal memuat dokumen verifikasi — coba buka detail anggota");
    } finally {
      setVerifyLoadingDetail(false);
    }
  };

  const closeVerifyPreview = () => {
    setVerifyMember(null);
    setVerifyConfirmed(false);
    setVerifyLoading(false);
    setVerifyLoadingDetail(false);
    setVerifyMembershipStatus("draft");
  };

  const handleDoVerify = async () => {
    if (!verifyMember) return;
    if (!verifyConfirmed) {
      toast.error("Centang konfirmasi pemeriksaan terlebih dahulu");
      return;
    }
    setVerifyLoading(true);
    try {
      const response = await api.patch(`/api/admin/members/${verifyMember.uuid}/verify`, {
        membershipStatus: verifyMembershipStatus,
      });
      if (response.data.success) {
        toast.success("✅ Anggota berhasil diverifikasi");
        fetchMembers();
        closeVerifyPreview();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Gagal memverifikasi anggota");
    } finally {
      setVerifyLoading(false);
    }
  };

  const openRegistrationReject = (member) => {
    if (!member || member.registrationSource !== "student_dashboard" || getRegistrationStatus(member) !== "pending") {
      return;
    }
    setRegistrationRejectTarget(member);
    setRegistrationRejectReason("");
  };

  const closeRegistrationReject = () => {
    setRegistrationRejectTarget(null);
    setRegistrationRejectReason("");
  };

  const handleRegistrationReject = async () => {
    const reason = registrationRejectReason.trim();
    if (!registrationRejectTarget) return;
    if (reason.length < 5 || reason.length > 1000) {
      toast.error("Alasan penolakan wajib 5–1000 karakter");
      return;
    }

    setRegistrationRejectLoading(true);
    try {
      const response = await api.patch(`/api/admin/members/${registrationRejectTarget.uuid}/reject`, {
        rejectionReason: reason,
      });
      if (response.data?.success) {
        toast.success("Pengajuan ditolak dan masuk Riwayat Penolakan");
        closeRegistrationReject();
        closeVerifyPreview();
        fetchMembers();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Gagal menolak pengajuan");
    } finally {
      setRegistrationRejectLoading(false);
    }
  };

  const handleVerify = (uuid, memberName) => {
    const m = members.find((x) => x.uuid === uuid);
    if (m) {
      openVerifyPreview(m);
      return;
    }
    // fallback old behavior
    setConfirmDialog({
      isOpen: true,
      title: "Verifikasi Anggota",
      message: `Apakah Anda yakin ingin memverifikasi anggota "${memberName}"? Setelah diverifikasi, anggota bisa mengakses fitur tabungan.`,
      type: "warning",
      onConfirm: async () => {
        setConfirmLoading(true);
        try {
          const response = await api.patch(`/api/admin/members/${uuid}/verify`);
          if (response.data.success) {
            toast.success("✅ Anggota berhasil diverifikasi");
            fetchMembers();
          }
        } catch (err) {
          toast.error(err.response?.data?.message || "Gagal memverifikasi anggota");
        } finally {
          setConfirmLoading(false);
          setConfirmDialog(prev => ({ ...prev, isOpen: false }));
        }
      },
    });
  };

  const handleUnverify = (uuid, memberName) => {
    setConfirmDialog({
      isOpen: true,
      title: "Batalkan Verifikasi",
      message: `Apakah Anda yakin ingin membatalkan verifikasi anggota "${memberName}"?`,
      type: "danger",
      onConfirm: async () => {
        setConfirmLoading(true);
        try {
          const response = await api.patch(`/api/admin/members/${uuid}/unverify`);
          if (response.data.success) {
            toast.success("Verifikasi anggota berhasil dibatalkan");
            fetchMembers();
          }
        } catch (err) {
          toast.error(err.response?.data?.message || "Gagal membatalkan verifikasi");
        } finally {
          setConfirmLoading(false);
          setConfirmDialog(prev => ({ ...prev, isOpen: false }));
        }
      },
    });
  };
  const handleAddNew = () => {
    setEditingMember(null);
    // 🔴 NEW: reset uuid juga
    setFormData({
      uuid: "",
      name: "",
      gender: "L",
      phone: "",
      city: "",
      completeAddress: "",
      accountNumber: "",
      bankName: "",
      accountHolderName: "",
      nik: "",
      birthPlace: "",
      birthDate: "",
      email: "",
      riplText: "",
      signatureImage: "",
      ktpImage: "",
      selfieImage: "",
      livenessLeftImage: "",
      livenessRightImage: "",
      faceMatchScore: null,
      username: "",
      password: "",
      productId: "",
      savingsStartDate: "",
      membershipStatus: "active",
    });
    setShowModal(true);
  };

  const handleExportExcel = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const params = new URLSearchParams();
      const setSelected = (key, values) => {
        if (values.length > 0) params.set(key, values.join(","));
      };
      setSelected("completionStatus", filterStatus);
      setSelected("verificationStatus", filterVerification);
      setSelected("invoiceStatus", filterInvoiceStatus);
      setSelected("withdrawalStatus", filterWithdrawalStatus);
      setSelected("membershipStatus", filterMembershipStatus);
      setSelected("productId", filterProduct);
      if (searchTerm) params.set("search", searchTerm);

      // axios blob request via same instance (auth handled by interceptor)
      const res = await api.get(`/api/admin/members/export?${params.toString()}`, {
        responseType: "blob",
      });

      const blob = new Blob([res.data], { type: "application/vnd.ms-excel" });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const dateStr = new Date().toISOString().slice(0, 10);
      a.download = `anggota_export_${dateStr}.xls`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      toast.success("📥 Export berhasil");
    } catch (err) {
      console.error("Export error:", err);
      toast.error("Gagal export anggota");
    } finally {
      setExporting(false);
    }
  };

  const openAttachmentPreview = (item) => {
    if (!item?.value) return;
    setAttachmentPreview(item);
  };

  const closeAttachmentPreview = () => {
    setAttachmentPreview(null);
  };

  const handleRequestRipl = async (member) => {
    try {
      const { data } = await api.get("/api/admin/ripl-master/active");
      const active = data?.data;
      if (!active) throw new Error("Belum ada RIPL aktif.");
      setConfirmDialog({
        isOpen: true,
        title: "Minta TTD RIPL terbaru?",
        message: `${member.name} akan diminta membaca dan menyetujui ${active.displayLabel} (${active.title}). Permintaan ini tidak mengubah persetujuan anggota lain.`,
        type: "info",
        confirmText: "Kirim permintaan",
        onConfirm: async () => {
          setConfirmLoading(true);
          try {
            const response = await api.post(`/api/admin/ripl-master/members/${encodeURIComponent(member.uuid)}/requirement`);
            toast.success(response.data?.alreadyAccepted ? `${member.name} sudah menyetujui versi aktif.` : response.data?.alreadyPending ? `Permintaan untuk ${member.name} sudah menunggu.` : `Permintaan tanda tangan RIPL dibuat untuk ${member.name}.`);
            setConfirmDialog((prev) => ({ ...prev, isOpen: false }));
            await fetchMembers();
          } catch (error) {
            toast.error(error.response?.data?.message || error.message || "Permintaan tanda tangan RIPL gagal.");
          } finally {
            setConfirmLoading(false);
          }
        },
      });
    } catch (error) {
      toast.error(error.response?.data?.message || error.message || "Permintaan tanda tangan RIPL gagal.");
    }
  };

  const handleCancelRiplRequest = async (member) => {
    setConfirmDialog({
      isOpen: true,
      title: "Batalkan permintaan TTD RIPL?",
      message: `Permintaan tanda tangan ulang untuk ${member.name} akan dibatalkan.`,
      type: "warning",
      confirmText: "Batalkan permintaan",
      onConfirm: async () => {
        setConfirmLoading(true);
        try {
          await api.post(`/api/admin/ripl-master/members/${encodeURIComponent(member.uuid)}/requirement/cancel`);
          toast.success("Permintaan tanda tangan RIPL dibatalkan.");
          setConfirmDialog((prev) => ({ ...prev, isOpen: false }));
          await fetchMembers();
        } catch (error) {
          toast.error(error.response?.data?.message || "Permintaan RIPL gagal dibatalkan.");
        } finally {
          setConfirmLoading(false);
        }
      },
    });
  };

  const handleBulkRequestRipl = async () => {
    if (!selectedMemberUuids.length) return;
    try {
      const { data } = await api.get("/api/admin/ripl-master/active");
      const active = data?.data;
      if (!active) throw new Error("Belum ada RIPL aktif.");
      const memberUuids = [...selectedMemberUuids];
      setConfirmDialog({
        isOpen: true,
        title: `Minta TTD RIPL untuk ${memberUuids.length} anggota?`,
        message: `Anggota yang dipilih akan diminta membaca dan menyetujui ${active.displayLabel} (${active.title}). Anggota yang sudah menyetujui tidak akan diminta ulang.`,
        type: "info",
        confirmText: "Kirim permintaan",
        onConfirm: async () => {
          setConfirmLoading(true);
          try {
            const response = await api.post("/api/admin/ripl-master/members/requirements/bulk", { uuids: memberUuids });
            const result = response.data?.data || {};
            toast.success(`Permintaan: ${result.requested || 0}; sudah menunggu: ${result.alreadyPending || 0}; sudah menyetujui: ${result.alreadyAccepted || 0}; ditolak: ${result.rejected?.length || 0}.`);
            setSelectedMemberUuids([]);
            setConfirmDialog((prev) => ({ ...prev, isOpen: false }));
            await fetchMembers();
          } catch (error) {
            toast.error(error.response?.data?.message || error.message || "Permintaan massal gagal.");
          } finally {
            setConfirmLoading(false);
          }
        },
      });
    } catch (error) {
      toast.error(error.response?.data?.message || error.message || "Permintaan massal gagal.");
    }
  };
  // Search and filter logic with useMemo for performance
  const filteredMembers = useMemo(() => {
    let result = members;

    if (filterStatus.length > 0) {
      result = result.filter((member) => filterStatus.includes(
        member.isCompleted ? "completed" : "not_completed",
      ));
    }

    if (filterInvoiceStatus.length > 0) {
      result = result.filter((member) => matchesMemberInvoiceStatus(
        member.invoiceStatusCounts,
        filterInvoiceStatus,
      ));
    }

    if (filterWithdrawalStatus.length > 0) {
      result = result.filter((member) => filterWithdrawalStatus.includes(member.savingsWithdrawalStatus || "none"));
    }

    if (filterVerification.length > 0) {
      result = result.filter((member) => filterVerification.some((status) => {
        if (status === "verified") return member.isVerified === true;
        if (status === "unverified") return getRegistrationStatus(member) === "pending";
        if (status === "rejected") return getRegistrationStatus(member) === "rejected";
        if (status === "address-pending") return member.addressUpdateStatus === "pending";
        if (status === "identity-pending") return member.identityVerifyStatus === "pending";
        return false;
      }));
    }

    if (filterMembershipStatus.length > 0) {
      result = result.filter((member) => filterMembershipStatus.includes(getMembershipStatus(member)));
    }

    if (filterRiplStatus) {
      result = result.filter((member) => {
        const status = member.riplState?.status || "snapshot_missing";
        if (filterRiplStatus === "legacy") return ["legacy_unknown", "older_version"].includes(status);
        return status === filterRiplStatus;
      });
    }

    if (filterProduct.length > 0) {
      result = result.filter((member) => {
        const productId = String(member.product?._id || member.productId || "");
        return filterProduct.includes(productId);
      });
    }
    
    // Filter by search term
    if (searchTerm) {
      const searchLower = searchTerm.toLowerCase();
      result = result.filter(member => {
        const nameMatch = member.name.toLowerCase().includes(searchLower);
        const uuidMatch = member.uuid.toLowerCase().includes(searchLower);
        return nameMatch || uuidMatch;
      });
    }
    
    return result;
  }, [members, searchTerm, filterStatus, filterInvoiceStatus, filterWithdrawalStatus, filterVerification, filterMembershipStatus, filterRiplStatus, filterProduct]);

  // Pagination logic with useMemo for performance
  const paginationData = useMemo(() => {
    const totalPages = Math.ceil(filteredMembers.length / itemsPerPage);
    const startIndex = (currentPage - 1) * itemsPerPage;
    const endIndex = startIndex + itemsPerPage;
    const currentMembers = filteredMembers.slice(startIndex, endIndex);
    
    return { totalPages, currentMembers };
  }, [filteredMembers, currentPage, itemsPerPage]);

  const { totalPages, currentMembers } = paginationData;

  const toggleCurrentPageSelection = () => {
    const pageUuids = currentMembers.map((member) => member.uuid);
    const allSelected = pageUuids.length > 0 && pageUuids.every((uuid) => selectedMemberUuids.includes(uuid));
    setSelectedMemberUuids((current) => allSelected
      ? current.filter((uuid) => !pageUuids.includes(uuid))
      : [...new Set([...current, ...pageUuids])]);
  };

  const handlePageChange = (page) => {
    setCurrentPage(page);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Handle search
  const handleSearchChange = (e) => {
    setSearchTerm(e.target.value);
    setCurrentPage(1); // Reset to first page when searching
  };

  const clearSearch = () => {
    setSearchTerm("");
    setCurrentPage(1);
  };

  // 🔴 NEW: tutup dropdown UUID kalau klik di luar
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (!e.target.closest(".uuid-dropdown-container")) {
        setShowUuidDropdown(false);
      }
    };

    document.addEventListener("click", handleClickOutside);
    return () => {
      document.removeEventListener("click", handleClickOutside);
    };
  }, []);

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen p-4"> 
        <div className="text-center">
          <div className="animate-spin rounded-full h-16 w-16 sm:h-32 sm:w-32 border-b-2 border-pink-600 mx-auto"></div>
          <p className="mt-4 text-sm sm:text-base text-gray-600">🌸 Memuat data anggota...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center min-h-screen p-4">
        <div className="text-center">
          <div className="text-red-600 text-4xl sm:text-6xl mb-4">⚠️</div>
          <h2 className="text-xl sm:text-2xl font-bold text-gray-800 mb-2">Error</h2>
          <p className="text-sm sm:text-base text-red-600">{error}</p>
        </div>
      </div>
    );
  }

  const attachmentItems = [
    { key: "ktp", label: "Foto KTP", hint: "Dokumen identitas utama", value: formData.ktpImage, fit: "cover" },
    { key: "selfie", label: "Selfie Dengan KTP", hint: "Foto wajah sambil memegang KTP", value: formData.selfieImage, fit: "cover" },
    { key: "livenessLeft", label: "Verifikasi Wajah Kiri", hint: "Frame saat student menoleh ke kiri", value: formData.livenessLeftImage, fit: "cover" },
    { key: "livenessRight", label: "Verifikasi Wajah Kanan", hint: "Frame saat student menoleh ke kanan", value: formData.livenessRightImage, fit: "cover" },
    { key: "signature", label: "Tanda Tangan Digital", hint: "Tanda tangan yang dipakai saat submit", value: formData.signatureImage, fit: "contain" },
  ];
  const availableAttachmentsCount = attachmentItems.filter((item) => Boolean(item.value)).length;
  const faceMatchAvailable = formData.faceMatchScore !== null && formData.faceMatchScore !== "";

  return (
    <div className="p-4 sm:p-6">
      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center mb-6 space-y-4 sm:space-y-0">
        <h1 className="text-2xl sm:3xl font-bold text-gray-900">
          🌸 Manajemen Anggota
        </h1>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => navigate("/master/anggota/riwayat-penolakan")}
            className="bg-white border border-red-200 text-red-600 px-4 py-2 sm:px-5 sm:py-3 rounded-lg hover:bg-red-50 transition-all duration-200 font-medium text-sm sm:text-base shadow-sm"
          >
            🗂️ Riwayat Penolakan
          </button>
          <button
            onClick={handleExportExcel}
            disabled={exporting}
            className="bg-white border border-pink-200 text-pink-600 px-4 py-2 sm:px-6 sm:py-3 rounded-lg hover:bg-pink-50 transition-all duration-200 font-medium text-sm sm:text-base shadow-sm disabled:opacity-60"
          >
            {exporting ? "⏳ Export..." : "📊 Export Excel"}
          </button>
          <button
            onClick={handleAddNew}
            className="bg-gradient-to-r from-pink-500 to-rose-500 text-white px-4 py-2 sm:px-6 sm:py-3 rounded-lg hover:from-pink-600 hover:to-rose-600 transition-all duration-200 font-medium text-sm sm:text-base shadow-lg hover:shadow-xl"
          >
            ➕ Tambah Anggota
          </button>
        </div>
      </div>

      {/* Search & Filter Section */}
      <div className="bg-white rounded-lg shadow-sm p-4 mb-6 border border-pink-100">
        <div className="flex flex-col sm:flex-row gap-4 items-center">
          <div className="flex-1 relative">
            <div className="relative">
              <input
                type="text"
                placeholder="🔍 Cari berdasarkan nama atau UUID..."
                value={searchTerm}
                onChange={handleSearchChange}
                className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-pink-500 focus:border-pink-500"
              />
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                <svg className="h-5 w-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
              </div>
              {searchTerm && (
                <button
                  onClick={clearSearch}
                  className="absolute inset-y-0 right-0 pr-3 flex items-center"
                >
                  <svg className="h-5 w-5 text-gray-400 hover:text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              )}
            </div>
          </div>
          
          <MultiSelectFilter
            label="Status Tabungan"
            options={SAVINGS_STATUS_OPTIONS}
            selectedValues={filterStatus}
            onChange={(values) => { setFilterStatus(values); setCurrentPage(1); }}
          />
          <MultiSelectFilter
            label="Status Invoice"
            options={INVOICE_STATUS_OPTIONS}
            selectedValues={filterInvoiceStatus}
            onChange={(values) => { setFilterInvoiceStatus(values); setCurrentPage(1); }}
          />
          <MultiSelectFilter
            label="Status Penarikan"
            options={WITHDRAWAL_STATUS_OPTIONS}
            selectedValues={filterWithdrawalStatus}
            onChange={(values) => { setFilterWithdrawalStatus(values); setCurrentPage(1); }}
          />
          <MultiSelectFilter
            label="Verifikasi"
            options={VERIFICATION_STATUS_OPTIONS}
            selectedValues={filterVerification}
            onChange={(values) => { setFilterVerification(values); setCurrentPage(1); }}
          />
          <MultiSelectFilter
            label="Keanggotaan"
            options={MEMBERSHIP_STATUS_OPTIONS}
            selectedValues={filterMembershipStatus}
            onChange={(values) => { setFilterMembershipStatus(values); setCurrentPage(1); }}
          />
          <select value={filterRiplStatus} onChange={(event) => { setFilterRiplStatus(event.target.value); setCurrentPage(1); }} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-700">
            <option value="">Semua Status RIPL</option>
            <option value="current">RIPL terbaru disetujui</option>
            <option value="reacceptance_requested">Diminta tanda tangan ulang</option>
            <option value="snapshot_missing">Snapshot RIPL belum ada</option>
            <option value="legacy">RIPL lama / versi tidak diketahui</option>
          </select>
          <MultiSelectFilter
            label="Produk"
            options={products.map((product) => ({ value: String(product._id), label: `🌸 ${product.title}` }))}
            selectedValues={filterProduct}
            onChange={(values) => { setFilterProduct(values); setCurrentPage(1); }}
          />
          
          {/* Search Results Info */}
          <div className="text-sm text-gray-600">
            {searchTerm || filterStatus.length > 0 || filterInvoiceStatus.length > 0 || filterWithdrawalStatus.length > 0 || filterVerification.length > 0 || filterMembershipStatus.length > 0 || filterRiplStatus || filterProduct.length > 0 ? (
              <span className="flex items-center flex-wrap gap-1">
                <span className="font-medium text-pink-600">{filteredMembers.length}</span>
                <span>dari {members.length} anggota</span>
                {searchTerm && (
                  <span className="px-2 py-1 bg-pink-100 text-pink-800 rounded-full text-xs">
                  &quot;{searchTerm}&quot;
                  </span>
                )}
                {filterStatus.map((status) => (
                  <span key={status} className={`px-2 py-1 rounded-full text-xs ${status === "completed" ? "bg-green-100 text-green-800" : "bg-yellow-100 text-yellow-800"}`}>
                    {SAVINGS_STATUS_OPTIONS.find((option) => option.value === status)?.label}
                  </span>
                ))}
                {filterInvoiceStatus.map((status) => (
                  <span key={status} className="px-2 py-1 rounded-full text-xs bg-blue-100 text-blue-800">
                    Invoice: {INVOICE_STATUS_OPTIONS.find((option) => option.value === status)?.label || status}
                  </span>
                ))}
                {filterWithdrawalStatus.map((status) => (
                  <span key={status} className="px-2 py-1 rounded-full text-xs bg-amber-100 text-amber-800">
                    Penarikan: {WITHDRAWAL_STATUS_OPTIONS.find((option) => option.value === status)?.label || status}
                  </span>
                ))}
                {filterVerification.map((status) => (
                  <span key={status} className={`px-2 py-1 rounded-full text-xs ${status === "verified" ? "bg-green-100 text-green-800" : status === "rejected" ? "bg-red-100 text-red-800" : status === "identity-pending" ? "bg-violet-100 text-violet-800" : "bg-orange-100 text-orange-800"}`}>
                    {VERIFICATION_STATUS_OPTIONS.find((option) => option.value === status)?.label}
                  </span>
                ))}
                {filterMembershipStatus.map((status) => (
                  <span key={status} className={`px-2 py-1 rounded-full text-xs ${MEMBERSHIP_STATUS_META[status].badgeClass}`}>
                    {MEMBERSHIP_STATUS_META[status].label}
                  </span>
                ))}
                {filterProduct.map((productId) => (
                  <span key={productId} className="px-2 py-1 rounded-full text-xs bg-purple-100 text-purple-800">
                    🌸 {products.find((product) => String(product._id) === productId)?.title || productId}
                  </span>
                ))}
              </span>
            ) : (
              <span>Total: <span className="font-medium">{members.length}</span> anggota</span>
            )}
          </div>
        </div>
      </div>

      <div className="bg-white rounded-lg shadow-sm overflow-hidden border border-pink-100">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-pink-100 bg-white p-3">
          <span className="text-sm text-gray-600">{selectedMemberUuids.length} anggota dipilih</span>
          <button type="button" onClick={handleBulkRequestRipl} disabled={!selectedMemberUuids.length} className="rounded-lg bg-pink-600 px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">Minta TTD RIPL terbaru untuk pilihan</button>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200">
          <thead className="bg-gradient-to-r from-pink-50 to-rose-50">
            <tr>
              <th className="px-3 py-3"><input aria-label="Pilih anggota di halaman ini" type="checkbox" checked={currentMembers.length > 0 && currentMembers.every((member) => selectedMemberUuids.includes(member.uuid))} onChange={toggleCurrentPageSelection} /></th>
              <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-pink-700 uppercase tracking-wider">
                UUID
              </th>
              <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-pink-700 uppercase tracking-wider">
                Nama
              </th>
              <th className="hidden sm:table-cell px-3 sm:px-6 py-3 text-left text-xs font-medium text-pink-700 uppercase tracking-wider">
                Username
              </th>
              <th className="hidden md:table-cell px-3 sm:px-6 py-3 text-left text-xs font-medium text-pink-700 uppercase tracking-wider">
                Gender
              </th>
              <th className="hidden lg:table-cell px-3 sm:px-6 py-3 text-left text-xs font-medium text-pink-700 uppercase tracking-wider">
                Phone
              </th>
              <th className="hidden lg:table-cell px-3 sm:px-6 py-3 text-left text-xs font-medium text-pink-700 uppercase tracking-wider">
                City
              </th>
              <th className="hidden xl:table-cell px-3 sm:px-6 py-3 text-left text-xs font-medium text-pink-700 uppercase tracking-wider">
                No Rekening
              </th>
              <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-pink-700 uppercase tracking-wider">
                Produk
              </th>
              <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-pink-700 uppercase tracking-wider">
                Total
              </th>
              <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-pink-700 uppercase tracking-wider">
                Status Tabungan
              </th>
              <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-pink-700 uppercase tracking-wider">
                Status Invoice
              </th>
              <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-pink-700 uppercase tracking-wider">
                Status Penarikan
              </th>
              <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-pink-700 uppercase tracking-wider">
                Keanggotaan
              </th>
              <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-pink-700 uppercase tracking-wider">
                Verifikasi
              </th>
              <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-pink-700 uppercase tracking-wider">
                Status RIPL
              </th>
              <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-pink-700 uppercase tracking-wider">
                Aksi
              </th>
            </tr>
          </thead>
          <tbody className="bg-white divide-y divide-gray-200">
            {currentMembers.length === 0 ? (
              <tr>
                <td colSpan="17" className="px-6 py-12 text-center">
                  <div className="flex flex-col items-center">
                    <div className="text-6xl mb-4">🔍</div>
                    <h3 className="text-lg font-medium text-gray-900 mb-2">
                      {searchTerm ? 'Tidak ada hasil ditemukan' : 'Belum ada data anggota'}
                    </h3>
                    <p className="text-gray-500 mb-4">
                      {searchTerm 
                        ? `Tidak ada anggota yang cocok dengan pencarian "${searchTerm}"`
                        : 'Mulai dengan menambahkan anggota baru'
                      }
                    </p>
                    {searchTerm && (
                      <button
                        onClick={clearSearch}
                        className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md text-white bg-pink-600 hover:bg-pink-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-pink-500"
                      >
                        <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                        Hapus Filter
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ) : (
              currentMembers.map((member) => (
              <tr key={member._id} className="hover:bg-pink-50 transition-colors">
                <td className="px-3 py-3"><input aria-label={`Pilih ${member.name}`} type="checkbox" checked={selectedMemberUuids.includes(member.uuid)} onChange={() => setSelectedMemberUuids((current) => current.includes(member.uuid) ? current.filter((uuid) => uuid !== member.uuid) : [...current, member.uuid])} /></td>
                <td className="px-3 sm:px-6 py-3 sm:py-4 whitespace-nowrap text-xs sm:text-sm text-gray-900 font-mono">
                  {member.uuid}
                </td>
                <td className="px-3 sm:px-6 py-3 sm:py-4 whitespace-nowrap text-xs sm:text-sm font-medium text-gray-900">
                  <button
                    onClick={() => navigate(`/master/anggota/${member.uuid}`)}
                    className="text-pink-600 hover:text-pink-800 hover:underline font-semibold transition-colors cursor-pointer"
                    title={`Lihat detail ${member.name}`}
                  >
                    {member.name}
                  </button>
                </td>
                <td className="hidden sm:table-cell px-3 sm:px-6 py-3 sm:py-4 whitespace-nowrap text-xs sm:text-sm text-gray-500">
                  {member.user.username}
                </td>
                <td className="hidden md:table-cell px-3 sm:px-6 py-3 sm:py-4 whitespace-nowrap text-xs sm:text-sm text-gray-500">
                  <span className={`px-2 py-1 rounded-full text-xs ${member.gender === 'L' ? 'bg-blue-100 text-blue-800' : 'bg-pink-100 text-pink-800'}`}>
                    {member.gender === 'L' ? '👨 L' : '👩 P'}
                  </span>
                </td>
                <td className="hidden lg:table-cell px-3 sm:px-6 py-3 sm:py-4 whitespace-nowrap text-xs sm:text-sm text-gray-500">
                  {member.phone || "-"}
                </td>
                <td className="hidden lg:table-cell px-3 sm:px-6 py-3 sm:py-4 whitespace-nowrap text-xs sm:text-sm text-gray-500">
                  {member.city || "-"}
                </td>
                <td className="hidden xl:table-cell px-3 sm:px-6 py-3 sm:py-4 whitespace-nowrap text-xs sm:text-sm text-gray-500 font-mono">
                  {member.accountNumber || "-"}
                </td>
                <td className="px-3 sm:px-6 py-3 sm:py-4 whitespace-nowrap text-xs sm:text-sm text-gray-500">
                  {member.product ? (
                    <span className="px-2 py-1 bg-purple-100 text-purple-800 rounded-full text-xs">
                      🌸 {member.product.title}
                    </span>
                  ) : (
                    <span className="text-gray-400">-</span>
                  )}
                </td>
                <td className="px-3 sm:px-6 py-3 sm:py-4 whitespace-nowrap text-xs sm:text-sm text-gray-500 font-semibold">
                  <span className={`${member.totalSavings > 0 ? 'text-green-600' : 'text-gray-400'}`}>
                    {member.totalSavings ? `Rp ${member.totalSavings.toLocaleString('id-ID')}` : "Rp 0"}
                  </span>
                </td>
                <td className="px-3 sm:px-6 py-3 sm:py-4 whitespace-nowrap text-xs sm:text-sm">
                  {member.isCompleted ? (
                    <span className="px-2 py-1 bg-green-100 text-green-800 rounded-full text-xs font-semibold">
                      ✅ Lunas
                    </span>
                  ) : (
                    <span className="px-2 py-1 bg-yellow-100 text-yellow-800 rounded-full text-xs font-semibold">
                      ⏳ Belum
                    </span>
                  )}
                </td>
                <td className="px-3 sm:px-6 py-3 sm:py-4 min-w-40 text-xs sm:text-sm">
                  <div className="flex flex-wrap gap-1">
                    {getMemberInvoiceStatusEntries(member.invoiceStatusCounts).length > 0
                      ? getMemberInvoiceStatusEntries(member.invoiceStatusCounts)
                        .map(({ status, count }) => (
                          <span
                            key={status}
                            className={`px-2 py-1 rounded-full text-xs font-semibold ${INVOICE_STATUS_META[status].badgeClass}`}
                            title={`${count} invoice ${INVOICE_STATUS_META[status].label}`}
                          >
                            {INVOICE_STATUS_META[status].label}
                            {count > 1 ? ` (${count})` : ""}
                          </span>
                        ))
                      : <span className="px-2 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-500">Belum Ada Invoice</span>}
                  </div>
                </td>
                <td className="px-3 sm:px-6 py-3 sm:py-4 min-w-40 text-xs sm:text-sm">
                  {member.savingsWithdrawalStatus && member.savingsWithdrawalStatus !== "none" ? (
                    <div className="flex flex-col items-start gap-1">
                      <span className={`px-2 py-1 rounded-full text-xs font-semibold ${member.savingsWithdrawalStatus === "paid" ? "bg-emerald-100 text-emerald-800" : member.savingsWithdrawalStatus === "rejected" ? "bg-rose-100 text-rose-800" : "bg-amber-100 text-amber-800"}`}>
                        {WITHDRAWAL_STATUS_OPTIONS.find((option) => option.value === member.savingsWithdrawalStatus)?.label || member.savingsWithdrawalStatus}
                      </span>
                      {member.savingsWithdrawal?.requestNumber && <span className="font-mono text-[10px] text-gray-500">{member.savingsWithdrawal.requestNumber}</span>}
                    </div>
                  ) : <span className="px-2 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-500">Belum Ada Pengajuan</span>}
                </td>
                <td className="px-3 sm:px-6 py-3 sm:py-4 whitespace-nowrap text-xs sm:text-sm">
                  <span className={`px-2 py-1 rounded-full text-xs font-semibold ${MEMBERSHIP_STATUS_META[getMembershipStatus(member)].badgeClass}`}>
                    {MEMBERSHIP_STATUS_META[getMembershipStatus(member)].label}
                  </span>
                </td>
                <td className="px-3 sm:px-6 py-3 sm:py-4 whitespace-nowrap text-xs sm:text-sm">
                  <div className="flex flex-col items-start gap-1">
                    {getRegistrationStatus(member) === "approved" ? (
                      <span className="px-2 py-1 bg-green-100 text-green-800 rounded-full text-xs font-semibold">
                        ✅ Terverifikasi
                      </span>
                    ) : getRegistrationStatus(member) === "rejected" ? (
                      <span className="px-2 py-1 bg-red-100 text-red-800 rounded-full text-xs font-semibold">
                        ❌ Ditolak
                      </span>
                    ) : (
                      <button
                        onClick={() => openVerifyPreview(member)}
                        className="px-3 py-1 bg-blue-500 text-white rounded-full text-xs font-semibold hover:bg-blue-600 transition-colors"
                      >
                        🔍 Preview & Verifikasi
                      </button>
                    )}
                    {getRegistrationStatus(member) === "rejected" && member.registrationRejectionReason && (
                      <span className="max-w-[220px] truncate text-[10px] text-red-600" title={member.registrationRejectionReason}>
                        Alasan: {member.registrationRejectionReason}
                      </span>
                    )}
                    {member.registrationSource === "student_dashboard" && (
                      <span className="px-2 py-0.5 bg-indigo-50 text-indigo-600 rounded text-[10px]">
                        via Student
                      </span>
                    )}
                    {member.addressUpdateStatus === "pending" && (
                      <span className="px-2 py-0.5 bg-orange-50 text-orange-700 rounded text-[10px]">
                        📍 Alamat pending
                      </span>
                    )}
                    {member.identityVerifyStatus === "pending" && (
                      <span className="px-2 py-0.5 bg-violet-50 text-violet-700 rounded text-[10px]">
                        🤳 Wajah pending
                      </span>
                    )}
                  </div>
                </td>
                <td className="px-3 sm:px-6 py-3 sm:py-4 text-xs">
                  <span className={`inline-flex rounded-full px-2 py-1 font-semibold ${member.riplState?.status === "current" ? "bg-emerald-100 text-emerald-800" : member.riplState?.status === "reacceptance_requested" ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-700"}`}>
                    {member.riplState?.status === "current" ? "Terbaru disetujui" : member.riplState?.status === "reacceptance_requested" ? `Menunggu ${member.riplState.requiredVersionLabel || "TTD"}` : member.riplState?.status === "snapshot_missing" ? "Snapshot belum ada" : member.riplState?.status === "not_configured" ? "Belum diatur" : "Versi lama / belum diketahui"}
                  </span>
                </td>
                <td className="px-3 sm:px-6 py-3 sm:py-4 whitespace-nowrap text-xs sm:text-sm font-medium">
                  <div className="flex flex-col sm:flex-row space-y-1 sm:space-y-0 sm:space-x-2">
                    <button
                      onClick={() => handleEdit(member)}
                      className="text-pink-600 hover:text-pink-900 transition-colors"
                    >
                      ✏️ Edit
                    </button>
                    <button
                      onClick={() => handleDelete(member.uuid, member.name)}
                      className="text-red-600 hover:text-red-900 transition-colors"
                    >
                      🗑️ Hapus
                    </button>
                    {member.riplState?.status === "current" ? (
                      <span className="text-emerald-700">Sudah menyetujui versi aktif</span>
                    ) : member.riplState?.reacceptanceRequired ? (
                      <button onClick={() => handleCancelRiplRequest(member)} className="text-amber-700 hover:text-amber-900 transition-colors">Batalkan permintaan TTD</button>
                    ) : (
                      <button onClick={() => handleRequestRipl(member)} className="text-indigo-700 hover:text-indigo-900 transition-colors">Minta TTD RIPL terbaru</button>
                    )}
                  </div>
                </td>
              </tr>
            ))
            )}
          </tbody>
          </table>
        </div>
        
        {/* Pagination */}
        <Pagination
          currentPage={currentPage}
          totalPages={totalPages}
          onPageChange={handlePageChange}
          itemsPerPage={itemsPerPage}
          totalItems={filteredMembers.length}
        />
      </div>

      {/* Modal Form */}
      {showModal && (
        <div className="fixed inset-0 bg-gray-600 bg-opacity-50 overflow-y-auto h-full w-full z-50">
          <div className="relative mx-auto my-6 w-[min(96vw,72rem)] rounded-2xl border border-gray-200 bg-white shadow-2xl">
            <div className="max-h-[calc(100vh-3rem)] overflow-y-auto px-5 py-5 sm:px-6">
              <h3 className="text-lg leading-6 font-medium text-gray-900 mb-4">
                {editingMember ? "Edit Anggota" : "Tambah Anggota"}
              </h3>
              <form onSubmit={handleSubmit}>
                {!editingMember && (
                  // 🔴 NEW: input UUID + dropdown dari API student
                  <div className="mb-4 relative">
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      🔍 UUID Student (Pilih dari database)
                    </label>
                    <div className="relative uuid-dropdown-container">
                      <input
                        type="text"
                        value={formData.uuid}
                        onChange={(e) => handleUuidChange(e.target.value)}
                        onFocus={() =>
                          setShowUuidDropdown(filteredUuids.length > 0)
                        }
                        placeholder="Ketik untuk mencari UUID... (contoh: JPTG0001)"
                        className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-pink-500 pr-10"
                      />
                      {loadingUuids && (
                        <div className="absolute right-3 top-2">
                          <div className="animate-spin h-4 w-4 border-2 border-pink-500 border-t-transparent rounded-full"></div>
                        </div>
                      )}

                      {showUuidDropdown && filteredUuids.length > 0 && (
                        <div className="absolute z-50 w-full mt-1 bg-white border border-gray-300 rounded-md shadow-lg max-h-48 overflow-y-auto">
                          {filteredUuids.slice(0, 20).map((uuid) => (
                            <div
                              key={uuid}
                              onClick={() => handleUuidSelect(uuid)}
                              className="px-3 py-2 hover:bg-pink-50 cursor-pointer text-sm border-b border-gray-100 last:border-b-0"
                            >
                              <span className="font-mono text-pink-600">
                                {uuid}
                              </span>
                            </div>
                          ))}
                          {filteredUuids.length > 20 && (
                            <div className="px-3 py-2 text-sm text-gray-500 bg-gray-50">
                              ... dan {filteredUuids.length - 20} UUID lainnya
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                    <small className="text-gray-500 mt-1 block">
                      💡 Pilih UUID, data akan otomatis terisi.
                    </small>
                  </div>
                )}

                {editingMember && (
                  <div className="mb-4">
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      UUID
                    </label>
                    <input
                      type="text"
                      value={formData.uuid}
                      onChange={(e) =>
                        setFormData({ ...formData, uuid: e.target.value })
                      }
                      className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                      required
                    />
                  </div>
                )}

                <div className="mb-4">
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Nama
                  </label>
                  <input
                    type="text"
                    value={formData.name}
                    onChange={(e) =>
                      setFormData({ ...formData, name: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                    required
                  />
                </div>
                <div className="mb-4">
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Username
                  </label>
                  <input
                    type="text"
                    value={formData.username}
                    onChange={(e) =>
                      setFormData({ ...formData, username: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                    required
                  />
                </div>
                {editingMember && (
                  <div className="mb-4">
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Password (kosongkan jika tidak ingin mengubah)
                    </label>
                    <input
                      type="password"
                      value={formData.password}
                      onChange={(e) =>
                        setFormData({ ...formData, password: e.target.value })
                      }
                      className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                )}
                <div className="mb-4">
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Gender
                  </label>
                  <select
                    value={formData.gender}
                    onChange={(e) =>
                      setFormData({ ...formData, gender: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="L">Laki-laki</option>
                    <option value="P">Perempuan</option>
                  </select>
                </div>
                <div className="mb-4">
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Produk Simpanan (Opsional)
                  </label>
                  <select
                    value={formData.productId}
                    onChange={(e) =>
                      setFormData({ ...formData, productId: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="">Pilih Produk Simpanan</option>
                    {products.map((product) => (
                      <option key={product._id} value={product._id}>
                        {product.title} - Min. Rp{" "}
                        {product.depositAmount.toLocaleString("id-ID")}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="mb-4 rounded-lg border border-amber-100 bg-amber-50 p-3">
                  <label className="block text-sm font-semibold text-gray-800 mb-1">
                    Status Keanggotaan / Akses Tabungan
                  </label>
                  <select
                    value={formData.membershipStatus}
                    onChange={(e) => setFormData({ ...formData, membershipStatus: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-amber-400"
                  >
                    <option value="">Belum diatur (data lama)</option>
                    <option value="draft">Draft — tabungan belum dibuka</option>
                    <option value="active">Aktif — tabungan berjalan</option>
                    <option value="inactive">Nonaktif — tabungan ditutup</option>
                  </select>
                  <p className="mt-1 text-xs text-gray-600">
                    Draft tidak masuk proyeksi/laporan dan belum dapat membayar. Nonaktif menutup pembayaran baru.
                  </p>
                </div>
                <div className="mb-4">
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Phone
                  </label>
                  <input
                    type="text"
                    value={formData.phone}
                    onChange={(e) =>
                      setFormData({ ...formData, phone: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div className="mb-4">
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    City
                  </label>
                  <input
                    type="text"
                    value={formData.city}
                    onChange={(e) =>
                      setFormData({ ...formData, city: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div className="mb-4">
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Alamat Lengkap
                  </label>
                  <textarea
                    value={formData.completeAddress}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        completeAddress: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                    rows={3}
                  />
                </div>
                <div className="mb-4">
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Email
                  </label>
                  <input
                    type="email"
                    value={formData.email}
                    onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3 mb-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Tempat Lahir</label>
                    <input
                      type="text"
                      value={formData.birthPlace}
                      onChange={(e) => setFormData({ ...formData, birthPlace: e.target.value })}
                      className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Tanggal Lahir</label>
                    <input
                      type="date"
                      value={formData.birthDate}
                      onChange={(e) => setFormData({ ...formData, birthDate: e.target.value })}
                      className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                </div>
                <div className="mb-4">
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    NIK (No. KTP)
                  </label>
                  <input
                    type="text"
                    value={formData.nik}
                    onChange={(e) => setFormData({ ...formData, nik: e.target.value })}
                    maxLength={16}
                    placeholder="16 digit NIK"
                    className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div className="mb-4 border-t pt-3">
                  <p className="text-xs font-semibold text-gray-500 uppercase mb-2">🏦 Data Rekening Bank</p>
                  <div className="mb-3">
                    <label className="block text-sm font-medium text-gray-700 mb-1">Nama Bank</label>
                    <input
                      type="text"
                      value={formData.bankName}
                      onChange={(e) => setFormData({ ...formData, bankName: e.target.value })}
                      placeholder="Contoh: BCA, BNI, Mandiri"
                      className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                  <div className="mb-3">
                    <label className="block text-sm font-medium text-gray-700 mb-1">No Rekening</label>
                    <input
                      type="text"
                      value={formData.accountNumber}
                      onChange={(e) => setFormData({ ...formData, accountNumber: e.target.value })}
                      placeholder="Contoh: 1234567890"
                      className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Atas Nama</label>
                    <input
                      type="text"
                      value={formData.accountHolderName}
                      onChange={(e) => setFormData({ ...formData, accountHolderName: e.target.value })}
                      placeholder="Nama pemilik rekening"
                      className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                </div>
                <div className="mb-4">
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    📋 Teks RIPL (Snapshot persetujuan)
                  </label>
                  <textarea
                    value={formData.riplText}
                    readOnly
                    placeholder="Belum ada snapshot RIPL. Minta anggota menyetujui versi aktif melalui Master Anggota."
                    className="w-full px-3 py-2 border border-gray-300 rounded-md bg-gray-50 text-xs"
                    rows={4}
                  />
                  <small className="text-gray-500 mt-1 block">
                    Snapshot persetujuan bersifat historis dan hanya berubah ketika anggota menyetujui RIPL melalui alur resmi.
                  </small>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Versi RIPL</label>
                    <input
                      type="text"
                      value={formData.riplVersion}
                      readOnly
                      placeholder="Belum ada versi RIPL"
                      className="w-full px-3 py-2 border border-gray-300 rounded-md bg-gray-50"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Waktu Setuju RIPL</label>
                    <input
                      type="datetime-local"
                      value={formData.riplAgreedAt ? String(formData.riplAgreedAt).slice(0, 16) : ""}
                      readOnly
                      className="w-full px-3 py-2 border border-gray-300 rounded-md bg-gray-50"
                    />
                  </div>
                </div>
                <div className="mb-4 border-t border-gray-200 pt-4">
                  <div className="rounded-2xl border border-slate-200 bg-slate-50/90 p-4">
                    <div className="flex flex-col gap-3 xl:flex-row xl:items-start xl:justify-between">
                      <div className="max-w-2xl">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                          Lampiran Registrasi
                        </p>
                        <h4 className="mt-2 text-sm font-semibold text-slate-800">
                          Dokumen verifikasi dari student dashboard
                        </h4>
                        <p className="mt-1 text-xs leading-5 text-slate-500">
                          KTP, selfie, liveness kiri/kanan, dan tanda tangan digital ditampilkan terpisah agar admin mudah cek satu per satu.
                        </p>
                      </div>
                      <div className="grid grid-cols-2 gap-2 xl:min-w-[270px]">
                        <div className="rounded-2xl border border-slate-200 bg-white px-3 py-2">
                          <p className="text-[11px] font-medium text-slate-500">Lampiran siap</p>
                          <p className="mt-1 text-sm font-semibold text-slate-800">
                            {availableAttachmentsCount}/{attachmentItems.length}
                          </p>
                        </div>
                        <div className={`rounded-2xl border px-3 py-2 ${
                          faceMatchAvailable
                            ? "border-emerald-200 bg-emerald-50"
                            : "border-slate-200 bg-white"
                        }`}>
                          <p className="text-[11px] font-medium text-slate-500">Face Match</p>
                          <p className={`mt-1 text-sm font-semibold ${
                            faceMatchAvailable ? "text-emerald-700" : "text-slate-700"
                          }`}>
                            {faceMatchAvailable ? `${formData.faceMatchScore}%` : "Belum ada"}
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>
                  <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                    {attachmentItems.map((item) => (
                      <div
                        key={item.key}
                        className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md"
                      >
                        <div className="mb-3 border-b border-slate-100 pb-3">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="text-sm font-semibold leading-5 text-slate-800">{item.label}</p>
                              <p className="mt-1 text-[11px] leading-5 text-slate-500">{item.hint}</p>
                            </div>
                            <span className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                              item.value ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-600"
                            }`}>
                            {item.value ? "Tersimpan" : "Kosong"}
                            </span>
                          </div>
                        </div>
                        {item.value ? (
                          <button
                            type="button"
                            onClick={() => openAttachmentPreview(item)}
                            className="group block w-full text-left"
                          >
                            <MemberDocumentImage
                              value={item.value}
                              alt={item.label}
                              className={`h-44 w-full rounded-xl border border-slate-200 bg-slate-50 transition-transform duration-300 group-hover:scale-[1.01] ${
                                item.fit === "contain" ? "object-contain p-3" : "object-cover"
                              }`}
                              loading="lazy"
                              showOriginalLink={false}
                            />
                          </button>
                        ) : (
                          <div className="flex h-44 flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 text-center">
                            <span className="text-xs font-semibold text-slate-500">Belum ada file</span>
                            <span className="mt-1 text-[11px] leading-5 text-slate-400">
                              Attachment ini belum tersimpan pada data anggota.
                            </span>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
                <div className="mb-4">
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    📆 Tanggal Mulai Tabungan (Opsional)
                  </label>
                  <input
                    type="date"
                    value={formData.savingsStartDate}
                    onChange={(e) =>
                      setFormData({ ...formData, savingsStartDate: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <small className="text-gray-500 mt-1 block">
                    💡 Kosongkan untuk default bulan saat ini. Isi jika student sudah bayar dari bulan sebelumnya.
                  </small>
                </div>
                <div className="flex justify-end space-x-3">
                  <button
                    type="button"
                    onClick={() => setShowModal(false)}
                    className="px-4 py-2 bg-gray-300 text-gray-700 rounded-md hover:bg-gray-400"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700"
                  >
                    {editingMember ? "Update" : "Simpan"}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {attachmentPreview && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-4xl overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                  Preview Lampiran
                </p>
                <h4 className="mt-1 text-lg font-semibold text-slate-900">{attachmentPreview.label}</h4>
                <p className="mt-1 text-sm text-slate-500">{attachmentPreview.hint}</p>
              </div>
              <button
                type="button"
                onClick={closeAttachmentPreview}
                className="rounded-full border border-slate-200 p-2 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700"
              >
                <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="bg-slate-100 p-4">
              <div className="flex min-h-[55vh] items-center justify-center rounded-2xl border border-slate-200 bg-white p-4">
                <MemberDocumentImage
                  value={attachmentPreview.value}
                  alt={attachmentPreview.label}
                  className="max-h-[70vh] w-full rounded-xl object-contain"
                  showOriginalLink
                />
              </div>
            </div>
          </div>
        </div>
      )}


      {/* Verify Member Preview Modal */}
      {verifyMember && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-5xl max-h-[90vh] overflow-hidden rounded-2xl bg-white shadow-2xl flex flex-col">
            {/* Header */}
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4 bg-gradient-to-r from-blue-50 to-indigo-50">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-blue-600">Verifikasi Anggota Baru</p>
                <h3 className="mt-1 text-lg font-bold text-slate-900">🔍 Preview & Verifikasi — {verifyMember.name}</h3>
                <p className="mt-1 text-xs text-slate-500 font-mono">{verifyMember.uuid} • {verifyMember.user?.username || "-"}</p>
              </div>
              <button
                type="button"
                onClick={closeVerifyPreview}
                className="rounded-full border border-slate-200 p-2 text-slate-500 hover:bg-white hover:text-slate-700"
              >
                <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            {/* Body scrollable */}
            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
              {/* Info pribadi */}
              <div className="rounded-2xl border border-slate-200 p-4">
                <h4 className="text-sm font-semibold text-slate-800 mb-3">👤 Data Pribadi</h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
                  <div><span className="text-slate-500">Nama:</span> <span className="font-medium">{verifyMember.name || "-"}</span></div>
                  <div><span className="text-slate-500">NIK:</span> <span className="font-mono">{verifyMember.nik || "-"}</span></div>
                  <div><span className="text-slate-500">Gender:</span> {verifyMember.gender === 'L' ? '👨 Laki-laki' : verifyMember.gender === 'P' ? '👩 Perempuan' : '-'}</div>
                  <div><span className="text-slate-500">Tempat Lahir:</span> {verifyMember.birthPlace || "-"}</div>
                  <div><span className="text-slate-500">Tgl Lahir:</span> {verifyMember.birthDate ? new Date(verifyMember.birthDate).toLocaleDateString('id-ID') : "-"}</div>
                  <div><span className="text-slate-500">Email:</span> {verifyMember.email || "-"}</div>
                  <div><span className="text-slate-500">Phone:</span> {verifyMember.phone || "-"}</div>
                  <div><span className="text-slate-500">Kota:</span> {verifyMember.city || "-"}</div>
                  <div className="md:col-span-2"><span className="text-slate-500">Alamat:</span> <span>{verifyMember.completeAddress || "-"}</span></div>
                </div>
              </div>

              {/* Info rekening & produk */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-2xl border border-slate-200 p-4">
                  <h4 className="text-sm font-semibold text-slate-800 mb-3">🏦 Data Rekening & Akun</h4>
                  <div className="space-y-2 text-sm">
                    <div><span className="text-slate-500">Bank:</span> <span className="font-medium">{verifyMember.bankName || "-"}</span></div>
                    <div><span className="text-slate-500">No Rekening:</span> <span className="font-mono">{verifyMember.accountNumber || "-"}</span></div>
                    <div><span className="text-slate-500">Atas Nama:</span> {verifyMember.accountHolderName || "-"}</div>
                    <div><span className="text-slate-500">Username:</span> <span className="font-mono">{verifyMember.user?.username || "-"}</span></div>
                    <div><span className="text-slate-500">Sumber:</span> <span className="px-2 py-0.5 rounded text-[11px] bg-indigo-50 text-indigo-700">{verifyMember.registrationSource || "-"}</span></div>
                    <div><span className="text-slate-500">Tgl Daftar:</span> {verifyMember.createdAt ? new Date(verifyMember.createdAt).toLocaleString('id-ID') : "-"}</div>
                  </div>
                </div>
                <div className="rounded-2xl border border-slate-200 p-4">
                  <h4 className="text-sm font-semibold text-slate-800 mb-3">🌸 Produk & Status</h4>
                  <div className="space-y-2 text-sm">
                    <div><span className="text-slate-500">Produk:</span> <span className="font-medium">{verifyMember.product?.title || "-"}</span></div>
                    <div><span className="text-slate-500">Deposit:</span> {verifyMember.product?.depositAmount ? `Rp ${Number(verifyMember.product.depositAmount).toLocaleString('id-ID')}` : "-"}</div>
                    <div><span className="text-slate-500">Total Tabungan:</span> <span className="font-semibold text-green-600">{verifyMember.totalSavings ? `Rp ${Number(verifyMember.totalSavings).toLocaleString('id-ID')}` : "Rp 0"}</span></div>
                    <div><span className="text-slate-500">Status Lunas:</span> {verifyMember.isCompleted ? "✅ Lunas" : "⏳ Belum"}</div>
                    <div><span className="text-slate-500">RIPL:</span> {verifyMember.riplVersion || "-"} {verifyMember.faceMatchScore != null ? `• Face ${verifyMember.faceMatchScore}%` : ""}</div>
                  </div>
                </div>
              </div>

              {/* Dokumen foto */}
              <div className="rounded-2xl border border-slate-200 p-4">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-sm font-semibold text-slate-800">📸 Dokumen Verifikasi</h4>
                  <span className="text-[11px] text-slate-500">
                    {verifyLoadingDetail ? "Memuat dokumen..." : "Klik foto untuk preview besar"}
                  </span>
                </div>
                {verifyLoadingDetail && (
                  <div className="mb-3 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-xs text-blue-700">
                    Mengambil KTP / selfie / liveness dari server...
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {[
                    { key: 'ktpImage', label: 'Foto KTP', hint: 'Dokumen identitas' },
                    { key: 'selfieImage', label: 'Selfie + KTP', hint: 'Wajah memegang KTP' },
                    { key: 'livenessLeftImage', label: 'Liveness Kiri', hint: 'Menoleh kiri' },
                    { key: 'livenessRightImage', label: 'Liveness Kanan', hint: 'Menoleh kanan' },
                    { key: 'signatureImage', label: 'Tanda Tangan', hint: 'Digital signature' },
                  ].map((doc) => {
                    const val = verifyMember[doc.key];
                    return (
                      <div key={doc.key} className="rounded-xl border border-slate-200 bg-white p-3">
                        <div className="flex items-center justify-between mb-2">
                          <p className="text-xs font-semibold text-slate-700">{doc.label}</p>
                          <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${val ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>{val ? 'Ada' : 'Kosong'}</span>
                        </div>
                        <p className="text-[11px] text-slate-500 mb-2">{doc.hint}</p>
                        {val ? (
                          <button
                            type="button"
                            onClick={() => {
                              setAttachmentPreview({ label: doc.label, hint: doc.hint, value: val });
                            }}
                            className="block w-full group"
                          >
                            <MemberDocumentImage
                              value={val}
                              alt={doc.label}
                              className="h-36 w-full rounded-lg border border-slate-200 object-cover group-hover:opacity-90"
                              showOriginalLink={false}
                            />
                          </button>
                        ) : (
                          <div className="h-36 rounded-lg border border-dashed border-slate-300 bg-slate-50 flex items-center justify-center text-[11px] text-slate-400">Tidak ada foto</div>
                        )}
                      </div>
                    );
                  })}
                </div>
                {verifyMember.riplText && (
                  <div className="mt-4 rounded-xl bg-slate-50 border border-slate-200 p-3">
                    <p className="text-[11px] font-semibold text-slate-600 mb-1">📋 Teks RIPL</p>
                    <p className="text-xs text-slate-700 whitespace-pre-wrap leading-5">{verifyMember.riplText}</p>
                  </div>
                )}
              </div>
            </div>

            {/* Footer with checkbox + actions */}
            <div className="border-t border-slate-200 px-6 py-4 bg-slate-50 space-y-3">
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
                <label htmlFor="verify-membership-status" className="block text-sm font-semibold text-amber-950">
                  Status keanggotaan setelah verifikasi
                </label>
                <select
                  id="verify-membership-status"
                  value={verifyMembershipStatus}
                  onChange={(event) => setVerifyMembershipStatus(event.target.value)}
                  disabled={verifyLoading || verifyLoadingDetail}
                  className="mt-2 w-full rounded-lg border border-amber-200 bg-white px-3 py-2 text-sm text-slate-700 outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-100"
                >
                  <option value="draft">Draft — verifikasi selesai, tabungan belum dibuka</option>
                  <option value="active">Aktif — tabungan dapat digunakan</option>
                  <option value="inactive">Nonaktif — tabungan ditutup</option>
                </select>
                <p className="mt-1 text-xs text-amber-800">
                  Default Draft menjaga anggota tidak masuk proyeksi sebelum Finance membuka tabungannya.
                </p>
              </div>
              <label className="flex items-start gap-3 cursor-pointer group">
                <input
                  type="checkbox"
                  checked={verifyConfirmed}
                  onChange={(e) => setVerifyConfirmed(e.target.checked)}
                  className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <span className="text-sm text-slate-700 group-hover:text-slate-900">
                  Saya sudah memeriksa <span className="font-semibold">data pribadi, dokumen foto KTP/selfie/liveness, dan data rekening</span> anggota ini dengan teliti dan memastikan data benar.
                </span>
              </label>
              <div className="flex justify-end gap-3">
                {verifyMember.registrationSource === "student_dashboard" && getRegistrationStatus(verifyMember) === "pending" && (
                  <button
                    type="button"
                    onClick={() => openRegistrationReject(verifyMember)}
                    disabled={verifyLoading || verifyLoadingDetail || registrationRejectLoading}
                    className="mr-auto px-5 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed text-sm font-semibold shadow"
                  >
                    ❌ Tolak Pengajuan
                  </button>
                )}
                <button
                  type="button"
                  onClick={closeVerifyPreview}
                  className="px-4 py-2 bg-white border border-slate-200 text-slate-700 rounded-lg hover:bg-slate-100 text-sm"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={handleDoVerify}
                  disabled={!verifyConfirmed || verifyLoading || verifyLoadingDetail}
                  className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed text-sm font-semibold shadow"
                >
                  {verifyLoadingDetail ? "⏳ Memuat dokumen..." : verifyLoading ? "⏳ Memverifikasi..." : "✅ Verifikasi Anggota Ini"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {registrationRejectTarget && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white shadow-2xl">
            <div className="border-b border-red-100 bg-red-50 px-6 py-4">
              <h3 className="text-lg font-bold text-red-900">Tolak Pengajuan Anggota</h3>
              <p className="mt-1 text-sm text-red-700">
                {registrationRejectTarget.name} · <span className="font-mono">{registrationRejectTarget.uuid}</span>
              </p>
            </div>
            <div className="px-6 py-5">
              <label htmlFor="registration-rejection-reason" className="block text-sm font-semibold text-gray-800 mb-2">
                Alasan penolakan <span className="text-red-600">*</span>
              </label>
              <textarea
                id="registration-rejection-reason"
                value={registrationRejectReason}
                onChange={(event) => setRegistrationRejectReason(event.target.value)}
                placeholder="Contoh: Selfie dengan KTP belum terlihat jelas. Silakan unggah ulang seluruh dokumen."
                maxLength={1000}
                className="w-full min-h-[130px] resize-y rounded-lg border border-gray-300 p-3 text-sm focus:outline-none focus:ring-2 focus:ring-red-400"
              />
              <div className="mt-1 flex justify-between text-xs text-gray-500">
                <span>Minimal 5 karakter. Alasan akan terlihat oleh siswa.</span>
                <span>{registrationRejectReason.length}/1000</span>
              </div>
            </div>
            <div className="flex justify-end gap-3 border-t border-gray-100 bg-gray-50 px-6 py-4">
              <button type="button" onClick={closeRegistrationReject} disabled={registrationRejectLoading} className="px-4 py-2 rounded-lg bg-white border border-gray-300 text-gray-700 hover:bg-gray-100 disabled:opacity-50">
                Batal
              </button>
              <button type="button" onClick={handleRegistrationReject} disabled={registrationRejectLoading || registrationRejectReason.trim().length < 5} className="px-5 py-2 rounded-lg bg-red-600 text-white font-semibold hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed">
                {registrationRejectLoading ? "Memproses..." : "Ya, Tolak Pengajuan"}
              </button>
            </div>
          </div>
        </div>
      )}


            {/* Confirm Dialog */}
      <ConfirmDialog
        isOpen={confirmDialog.isOpen}
        onClose={() => setConfirmDialog(prev => ({ ...prev, isOpen: false }))}
        onConfirm={confirmDialog.onConfirm}
        title={confirmDialog.title}
        message={confirmDialog.message}
        confirmText={confirmDialog.confirmText}
        type={confirmDialog.type}
        loading={confirmLoading}
      />
    </div>
  );
};

export default Members;
