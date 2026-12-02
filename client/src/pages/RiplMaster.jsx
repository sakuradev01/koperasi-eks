import { useEffect, useState } from "react";
import api from "../api/index.jsx";
import { toast } from "react-toastify";

const emptyDraft = { displayLabel: "", title: "", content: "" };

const formatDateTime = (value) => value ? new Date(value).toLocaleString("id-ID") : "-";
const acceptanceSourceLabel = {
  historical_import: "Arsip lama anggota",
  registration: "Pendaftaran",
  reacceptance: "TTD ulang",
};

const statusStyle = {
  active: "bg-emerald-100 text-emerald-800",
  draft: "bg-amber-100 text-amber-800",
  archived: "bg-slate-100 text-slate-700",
};

export default function RiplMaster() {
  const [versions, setVersions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState(emptyDraft);
  const [editingKey, setEditingKey] = useState("");
  const [preview, setPreview] = useState(null);
  const [memberHistory, setMemberHistory] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(false);

  const loadVersions = async () => {
    setLoading(true);
    try {
      const response = await api.get("/api/admin/ripl-master");
      setVersions(response.data?.data || []);
    } catch (error) {
      toast.error(error.response?.data?.message || "Gagal memuat versi RIPL.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadVersions(); }, []);

  const resetForm = () => {
    setDraft(emptyDraft);
    setEditingKey("");
  };

  const saveDraft = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      if (editingKey) await api.put(`/api/admin/ripl-master/${encodeURIComponent(editingKey)}`, draft);
      else await api.post("/api/admin/ripl-master", draft);
      toast.success(editingKey ? "Draft RIPL diperbarui." : "Draft RIPL dibuat.");
      resetForm();
      await loadVersions();
    } catch (error) {
      toast.error(error.response?.data?.message || "Draft RIPL gagal disimpan.");
    } finally {
      setSaving(false);
    }
  };

  const editDraft = (version) => {
    setEditingKey(version.versionKey);
    setDraft({ displayLabel: version.displayLabel || "", title: version.title || "", content: version.content || "" });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const activate = async (version) => {
    const confirmed = window.confirm(`Aktifkan ${version.displayLabel} — ${version.title}? Versi aktif dipakai untuk pendaftaran baru. Hanya anggota yang sebelumnya sudah diminta tanda tangan yang tetap diwajibkan, dengan versi terbaru.`);
    if (!confirmed) return;
    try {
      await api.post(`/api/admin/ripl-master/${encodeURIComponent(version.versionKey)}/activate`);
      toast.success("RIPL aktif diperbarui. Hanya permintaan anggota yang sudah ada yang diarahkan ke versi terbaru.");
      await loadVersions();
    } catch (error) {
      toast.error(error.response?.data?.message || "Versi RIPL gagal diaktifkan.");
    }
  };

  const removeDraft = async (version) => {
    if (!window.confirm(`Hapus draft ${version.displayLabel}?`)) return;
    try {
      await api.delete(`/api/admin/ripl-master/${encodeURIComponent(version.versionKey)}`);
      toast.success("Draft RIPL dihapus.");
      await loadVersions();
    } catch (error) {
      toast.error(error.response?.data?.message || "Draft RIPL gagal dihapus.");
    }
  };

  const viewMemberHistory = async (version) => {
    setHistoryLoading(true);
    setMemberHistory({ version, members: [] });
    try {
      const response = await api.get(`/api/admin/ripl-master/${encodeURIComponent(version.versionKey)}/acceptances`);
      setMemberHistory(response.data?.data || { version, members: [] });
    } catch (error) {
      setMemberHistory(null);
      toast.error(error.response?.data?.message || "Riwayat anggota gagal dimuat.");
    } finally {
      setHistoryLoading(false);
    }
  };

  return (
    <main className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
      <header>
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-pink-600">Master Data / Koperasi</p>
        <h1 className="mt-1 text-2xl font-bold text-slate-900">RIPL Master</h1>
        <p className="mt-2 max-w-3xl text-sm text-slate-600">Kelola versi Ringkasan Informasi Produk dan Layanan. Mengaktifkan versi baru tidak otomatis meminta anggota menandatangani ulang.</p>
      </header>

      <form onSubmit={saveDraft} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-slate-900">{editingKey ? "Edit Draft" : "Buat Draft RIPL"}</h2>
          {editingKey && <button type="button" onClick={resetForm} className="rounded-lg border px-3 py-2 text-sm">Batal edit</button>}
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <label className="block text-sm font-medium text-slate-700">Label versi
            <input required value={draft.displayLabel} onChange={(event) => setDraft({ ...draft, displayLabel: event.target.value })} placeholder="Contoh: RIPL Tabungan Desember 2026" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" />
          </label>
          <label className="block text-sm font-medium text-slate-700">Judul dokumen
            <input required value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} placeholder="Ringkasan Informasi Produk dan Layanan" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" />
          </label>
        </div>
        <label className="block text-sm font-medium text-slate-700">Isi RIPL
          <textarea required rows={12} value={draft.content} onChange={(event) => setDraft({ ...draft, content: event.target.value })} placeholder="Tulis seluruh ketentuan yang akan dibaca dan disetujui anggota." className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm leading-6" />
        </label>
        <div className="flex justify-end">
          <button disabled={saving} className="rounded-lg bg-pink-600 px-5 py-2.5 font-semibold text-white hover:bg-pink-700 disabled:opacity-50">{saving ? "Menyimpan…" : editingKey ? "Simpan Draft" : "Buat Draft"}</button>
        </div>
      </form>

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b p-5">
          <div><h2 className="text-lg font-semibold text-slate-900">Riwayat versi</h2><p className="text-sm text-slate-500">Versi aktif dan arsip tetap tersimpan untuk audit.</p></div>
          <button onClick={loadVersions} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium">Muat ulang</button>
        </div>
        {loading ? <p className="p-8 text-center text-slate-500">Memuat RIPL…</p> : versions.length === 0 ? <p className="p-8 text-center text-slate-500">Belum ada versi RIPL.</p> : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-4 py-3">Versi</th><th className="px-4 py-3">Judul</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Dibuat</th><th className="px-4 py-3">Diaktifkan</th><th className="px-4 py-3">Aksi</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {versions.map((version) => <tr key={version.versionKey} className="align-top">
                  <td className="whitespace-nowrap px-4 py-4 font-medium text-slate-900">{version.displayLabel}<div className="mt-1 max-w-48 truncate font-mono text-[10px] text-slate-400">{version.versionKey}</div></td>
                  <td className="px-4 py-4">{version.title}</td>
                  <td className="px-4 py-4"><span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${statusStyle[version.status] || statusStyle.archived}`}>{version.status === "active" ? "Aktif" : version.status === "draft" ? "Draft" : "Arsip"}</span>{version.imported && <div className="mt-2 text-xs text-slate-500">Riwayat impor</div>}<div className="mt-2 text-xs text-slate-600">{version.acceptedMemberCount || 0} anggota tercatat</div></td>
                  <td className="whitespace-nowrap px-4 py-4 text-slate-600">{formatDateTime(version.createdAt)}<div className="mt-1 text-xs">{version.createdBy?.name || version.createdBy?.username || "-"}</div></td>
                  <td className="whitespace-nowrap px-4 py-4 text-slate-600">{formatDateTime(version.activatedAt)}<div className="mt-1 text-xs">{version.activatedBy?.name || version.activatedBy?.username || "-"}</div></td>
                  <td className="px-4 py-4"><div className="flex flex-wrap gap-2">
                    <button onClick={() => setPreview(version)} className="rounded-md border px-2.5 py-1.5 text-xs font-medium">Lihat isi</button>
                    <button onClick={() => viewMemberHistory(version)} className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700">Riwayat anggota</button>
                    {version.status === "draft" && <><button onClick={() => editDraft(version)} className="rounded-md border border-blue-200 px-2.5 py-1.5 text-xs font-medium text-blue-700">Edit</button><button onClick={() => activate(version)} className="rounded-md bg-pink-600 px-2.5 py-1.5 text-xs font-medium text-white">Aktifkan</button><button onClick={() => removeDraft(version)} className="rounded-md border border-rose-200 px-2.5 py-1.5 text-xs font-medium text-rose-700">Hapus</button></>}
                  </div></td>
                </tr>)}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {preview && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" role="dialog" aria-modal="true" aria-label="Pratinjau RIPL">
        <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
          <div className="flex items-start justify-between gap-4 border-b p-5"><div><h2 className="text-lg font-semibold">{preview.title}</h2><p className="text-sm text-slate-500">{preview.displayLabel}</p></div><button onClick={() => setPreview(null)} aria-label="Tutup pratinjau" className="rounded-lg border px-3 py-1.5">Tutup</button></div>
          <pre className="overflow-y-auto whitespace-pre-wrap p-5 font-sans text-sm leading-7 text-slate-700">{preview.content}</pre>
        </div>
      </div>}

      {memberHistory && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" role="dialog" aria-modal="true" aria-label="Riwayat persetujuan anggota">
        <div className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
          <div className="flex items-start justify-between gap-4 border-b p-5">
            <div><h2 className="text-lg font-semibold">Riwayat persetujuan anggota</h2><p className="text-sm text-slate-500">{memberHistory.version?.displayLabel} · {memberHistory.acceptedMemberCount ?? memberHistory.members?.length ?? 0} catatan</p></div>
            <button onClick={() => setMemberHistory(null)} aria-label="Tutup riwayat" className="rounded-lg border px-3 py-1.5">Tutup</button>
          </div>
          {historyLoading ? <p className="p-8 text-center text-slate-500">Memuat riwayat anggota…</p> : !memberHistory.members?.length ? <p className="p-8 text-center text-slate-500">Belum ada catatan anggota untuk versi ini.</p> : (
            <div className="overflow-auto">
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead className="sticky top-0 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-4 py-3">Anggota</th><th className="px-4 py-3">UUID</th><th className="px-4 py-3">Tanggal persetujuan</th><th className="px-4 py-3">Sumber</th><th className="px-4 py-3">Bukti tanda tangan</th></tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {memberHistory.members.map((member) => <tr key={member.uuid}>
                    <td className="whitespace-nowrap px-4 py-3 font-medium text-slate-900">{member.name}</td>
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-slate-600">{member.uuid}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-600">{member.acceptedAt ? formatDateTime(member.acceptedAt) : "Tanggal tidak tersimpan"}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-600">{acceptanceSourceLabel[member.source] || "Tidak diketahui"}</td>
                    <td className="whitespace-nowrap px-4 py-3">{member.signatureSaved ? <span className="font-medium text-emerald-700">Tersimpan</span> : <span className="text-amber-700">Tidak tersimpan</span>}</td>
                  </tr>)}
                </tbody>
              </table>
            </div>
          )}
          <p className="border-t bg-slate-50 px-5 py-3 text-xs text-slate-500">Tanggal kosong dan versi lama tanpa label dipertahankan sebagai tidak diketahui; tidak dibuat-buat.</p>
        </div>
      </div>}
    </main>
  );
}
