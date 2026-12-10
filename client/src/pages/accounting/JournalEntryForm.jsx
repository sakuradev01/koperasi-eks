import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useSelector } from "react-redux";
import toast from "react-hot-toast";
import SearchableDropdown from "../../components/SearchableDropdown.jsx";
import {
  createJournalEntry,
  getAllCategories,
  getJournalEntry,
  updateJournalEntry,
} from "../../api/accountingApi";
import "./JournalEntryForm.css";

function parseAmount(value) {
  const text = String(value ?? "").replace(/[^\d,.]/g, "");
  if (!text) return 0;
  let normalized;
  const commaIndex = text.lastIndexOf(",");
  if (commaIndex >= 0) {
    const integer = text.slice(0, commaIndex).replace(/\D/g, "");
    const fraction = text.slice(commaIndex + 1).replace(/\D/g, "");
    normalized = `${integer || "0"}${fraction ? `.${fraction}` : ""}`;
  } else {
    const parts = text.split(".");
    const fraction = parts.at(-1) || "";
    const hasGroupingDots = parts.length > 1 && fraction.length >= 3;

    // In id-ID formatting, dots are group separators. Keep treating them as
    // separators as the user continues typing after values such as "1.000".
    if (hasGroupingDots) {
      normalized = parts.join("");
    } else if (parts.length > 1) {
      normalized = `${parts.slice(0, -1).join("") || "0"}.${fraction}`;
    } else {
      normalized = text;
    }
  }
  const amount = Number(normalized);
  return Number.isFinite(amount) ? Math.max(0, amount) : 0;
}

function formatAmount(value) {
  if (!value) return "";
  return Number(value).toLocaleString("id-ID", { maximumFractionDigits: 2 });
}

function cents(value) {
  return Math.round((parseAmount(value) + Number.EPSILON) * 100);
}

function newLine() {
  return { accountId: "", description: "", debitDisplay: "", creditDisplay: "" };
}

function normalizeEntryLine(line) {
  const account = line.accountId && typeof line.accountId === "object" ? line.accountId : null;
  return {
    ...(line._id ? { _id: line._id } : {}),
    accountId: account ? String(account._id) : String(line.accountId || ""),
    description: line.description || "",
    debitDisplay: formatAmount(Number(line.debit || 0)),
    creditDisplay: formatAmount(Number(line.credit || 0)),
  };
}

export default function JournalEntryForm() {
  const { id } = useParams();
  const navigate = useNavigate();
  const isEditing = Boolean(id);
  const { userData: currentUser } = useSelector((state) => state.auth);
  const accountingPermissions = currentUser?.permissions?.akuntansi || {};
  const canUseForm = currentUser?.role === "admin"
    || (accountingPermissions.view === true
      && (isEditing ? accountingPermissions.edit === true : accountingPermissions.create === true));
  const [loading, setLoading] = useState(isEditing);
  const [saving, setSaving] = useState(false);
  const [accounts, setAccounts] = useState([]);
  const [editBlockedMessage, setEditBlockedMessage] = useState("");
  const [linkedClosure, setLinkedClosure] = useState(null);
  const [form, setForm] = useState({
    transactionDate: new Date().toISOString().slice(0, 10),
    description: "",
    notes: "",
    lines: [newLine(), newLine()],
  });

  useEffect(() => {
    let active = true;
    const load = async () => {
      if (!canUseForm) {
        setLoading(false);
        return;
      }
      setEditBlockedMessage("");
      setLinkedClosure(null);
      setLoading(true);
      try {
        const [categoryResponse, entryResponse] = await Promise.all([
          getAllCategories(),
          isEditing ? getJournalEntry(id) : Promise.resolve(null),
        ]);
        if (!active) return;
        setAccounts((categoryResponse.data || []).filter((item) => item.type === "account"));
        if (isEditing) {
          if (!entryResponse?.success || !entryResponse.data) throw new Error("Journal entry not found.");
          const entry = entryResponse.data;
          if (entry.savingsWithdrawalId) {
            const withdrawal = typeof entry.savingsWithdrawalId === "object" ? entry.savingsWithdrawalId : null;
            const expense = withdrawal?.expenseId && typeof withdrawal.expenseId === "object" ? withdrawal.expenseId : null;
            const bankAccountId = String(expense?.accountId?._id || expense?.accountId || "");
            if (withdrawal?.source !== "admin_legacy" || withdrawal?.status !== "paid" || !bankAccountId) {
              setEditBlockedMessage("Data penutupan atau akun bank sumber tidak lengkap. Hubungi Finance sebelum mengubah jurnal ini.");
              return;
            }
            setLinkedClosure({
              bankAccountId,
              grossAmount: Number(withdrawal.grossAmount || 0),
              expectedNonBankCredit: Number(withdrawal.penaltyAmount || 0) + Number(withdrawal.otherDeductionAmount || 0),
              expectedBankCredit: Number(withdrawal.netAmount || 0) + Number(withdrawal.bankFeeAmount || 0),
            });
          }
          setForm({
            transactionDate: new Date(entry.transactionDate).toISOString().slice(0, 10),
            description: entry.description || "",
            notes: entry.notes || "",
            lines: (entry.lines || []).map(normalizeEntryLine),
          });
        }
      } catch (error) {
        if (active) toast.error(error.response?.data?.message || error.message || "Failed to load journal entry.");
      } finally {
        if (active) setLoading(false);
      }
    };
    load();
    return () => { active = false; };
  }, [id, isEditing, canUseForm]);

  const totals = useMemo(() => form.lines.reduce((sum, line) => ({
    debit: sum.debit + cents(line.debitDisplay),
    credit: sum.credit + cents(line.creditDisplay),
  }), { debit: 0, credit: 0 }), [form.lines]);

  const closureValidationMessage = useMemo(() => {
    if (!linkedClosure) return "";
    const bankLines = form.lines.filter((line) => line.accountId === linkedClosure.bankAccountId);
    if (bankLines.length !== 1) return "Pertahankan satu baris akun bank sumber.";
    if (totals.debit !== cents(linkedClosure.grossAmount) || totals.credit !== cents(linkedClosure.grossAmount)) {
      return "Total Debit dan Kredit harus tetap sama dengan saldo bruto penutupan.";
    }
    if (cents(bankLines[0].debitDisplay) !== 0 || cents(bankLines[0].creditDisplay) !== cents(linkedClosure.expectedBankCredit)) {
      return "Nominal kredit bank harus tetap sama dengan bukti transfer.";
    }
    const nonBankCredit = form.lines
      .filter((line) => line.accountId !== linkedClosure.bankAccountId)
      .reduce((sum, line) => sum + cents(line.creditDisplay), 0);
    if (nonBankCredit !== cents(linkedClosure.expectedNonBankCredit)) {
      return "Total kredit selain bank harus tetap sama dengan penalti dan potongan lainnya.";
    }
    return "";
  }, [form.lines, linkedClosure, totals]);

  const accountOptions = useMemo(() => accounts
    .filter((account) => account.id != null)
    .map((account) => ({
      value: String(account.id),
      label: [account.code, account.name].filter(Boolean).join(" · ") || "Unnamed account",
      sublabel: account.submenuName || account.masterName || "",
    })), [accounts]);

  const valid = useMemo(() => form.transactionDate
    && form.description.trim()
    && form.lines.length >= 2
    && form.lines.every((line) => {
      const debit = cents(line.debitDisplay);
      const credit = cents(line.creditDisplay);
      return line.accountId && ((debit > 0) !== (credit > 0));
    })
    && totals.debit > 0
    && totals.debit === totals.credit
    && !closureValidationMessage, [closureValidationMessage, form, totals]);

  const changeLine = useCallback((index, key, value) => {
    setForm((previous) => ({
      ...previous,
      lines: previous.lines.map((line, lineIndex) => lineIndex === index ? { ...line, [key]: value } : line),
    }));
  }, []);

  const updateAmount = (index, side, value) => {
    const displayKey = `${side}Display`;
    const oppositeKey = `${side === "debit" ? "credit" : "debit"}Display`;
    const formatted = formatAmount(parseAmount(value));
    setForm((previous) => ({
      ...previous,
      lines: previous.lines.map((line, lineIndex) => lineIndex === index
        ? { ...line, [displayKey]: formatted, [oppositeKey]: formatted ? "" : line[oppositeKey] }
        : line),
    }));
  };

  const addLine = () => setForm((previous) => ({ ...previous, lines: [...previous.lines, newLine()] }));
  const removeLine = (index) => setForm((previous) => {
    const line = previous.lines[index];
    if (previous.lines.length <= 2 || (linkedClosure && line?.accountId === linkedClosure.bankAccountId)) return previous;
    return { ...previous, lines: previous.lines.filter((_, lineIndex) => lineIndex !== index) };
  });

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    const payload = {
      transactionDate: form.transactionDate,
      description: form.description.trim(),
      notes: form.notes.trim(),
      lines: form.lines.map((line) => ({
        ...(line._id ? { _id: line._id } : {}),
        accountId: line.accountId,
        description: line.description.trim(),
        debit: parseAmount(line.debitDisplay),
        credit: parseAmount(line.creditDisplay),
      })),
    };
    try {
      const response = isEditing
        ? await updateJournalEntry(id, payload)
        : await createJournalEntry(payload);
      if (!response?.success) throw new Error(response?.message || "Unable to save journal entry.");
      const entryId = response.data?._id || id;
      toast.success(isEditing ? "Journal entry updated." : "Journal entry created.");
      navigate(`/akuntansi/transaksi?highlight=journal:${entryId}`);
    } catch (error) {
      toast.error(error.response?.data?.message || error.message || "Failed to save journal entry.");
    } finally {
      setSaving(false);
    }
  };

  if (!canUseForm) {
    return (
      <div className="p-6">
        <div className="journal-entry-card max-w-2xl">
          <h1 className="text-lg font-semibold text-gray-900">Akses ditolak</h1>
          <p className="mt-2 text-sm text-gray-600">Akun Anda belum memiliki izin yang diperlukan untuk Jurnal Umum.</p>
          <button type="button" className="journal-entry-secondary mt-4" onClick={() => navigate("/akuntansi/transaksi")}>Kembali ke Transaksi</button>
        </div>
      </div>
    );
  }
  if (loading) return <div className="p-6 text-sm text-gray-500">Loading journal entry…</div>;
  if (editBlockedMessage) {
    return (
      <div className="journal-entry-page">
        <div className="journal-entry-card max-w-2xl">
          <p className="journal-entry-eyebrow">ACCOUNTING / TRANSACTIONS</p>
          <h1 className="mt-2 text-lg font-semibold text-gray-900">Jurnal tidak dapat diedit di sini</h1>
          <p className="mt-2 text-sm text-gray-600">{editBlockedMessage}</p>
          <button type="button" className="journal-entry-secondary mt-4" onClick={() => navigate("/akuntansi/transaksi")}>
            Kembali ke Transaksi
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="journal-entry-page">
      <div className="journal-entry-heading">
        <div>
          <p className="journal-entry-eyebrow">ACCOUNTING / TRANSACTIONS</p>
          <h1>{isEditing ? "Edit journal entry" : "Journal entry"}</h1>
          <p>Record equal debit and credit amounts across one or more accounts.</p>
        </div>
        <button type="button" className="journal-entry-secondary" onClick={() => navigate("/akuntansi/transaksi")}>Cancel</button>
      </div>

      <form className="journal-entry-card" onSubmit={handleSubmit}>
        {linkedClosure && (
          <div className="mb-5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            Jurnal penutupan ini sudah dibayar. Tambah baris untuk memisahkan akun pokok dan bunga, lalu sesuaikan debit/kreditnya. Tanggal dan kredit bank tetap mengikuti bukti transfer; total jurnal harus tetap sama dengan saldo bruto.
          </div>
        )}
        <div className="journal-entry-header-fields">
          <label>
            Date
            <input type="date" value={form.transactionDate} onChange={(event) => setForm({ ...form, transactionDate: event.target.value })} required disabled={Boolean(linkedClosure)} />
          </label>
          <label>
            Description
            <input value={form.description} maxLength={500} onChange={(event) => setForm({ ...form, description: event.target.value })} placeholder="What is this journal entry for?" required />
          </label>
        </div>

        <div className="journal-entry-lines-wrap">
          <table className="journal-entry-lines">
            <thead>
              <tr><th>Account</th><th>Description</th><th>Debit (Rp)</th><th>Credit (Rp)</th><th aria-label="Actions" /></tr>
            </thead>
            <tbody>
              {form.lines.map((line, index) => {
                const isLockedBankLine = Boolean(linkedClosure?.bankAccountId && line.accountId === linkedClosure.bankAccountId);
                return (
                  <tr key={line._id || `new-${index}`}>
                    <td>
                      <SearchableDropdown
                        value={line.accountId}
                        onChange={(value) => changeLine(index, "accountId", value)}
                        options={accountOptions}
                        placeholder="Select account"
                        ariaLabel={`Search account for line ${index + 1}`}
                        searchPlaceholder="Search account code, name, or group..."
                        className="journal-entry-account-picker"
                        portal
                        disabled={isLockedBankLine}
                      />
                    </td>
                    <td><input value={line.description} maxLength={255} onChange={(event) => changeLine(index, "description", event.target.value)} placeholder="Optional" /></td>
                    <td><input inputMode="decimal" value={line.debitDisplay} onChange={(event) => updateAmount(index, "debit", event.target.value)} placeholder="0" readOnly={isLockedBankLine} /></td>
                    <td><input inputMode="decimal" value={line.creditDisplay} onChange={(event) => updateAmount(index, "credit", event.target.value)} placeholder="0" readOnly={isLockedBankLine} /></td>
                    <td><button type="button" className="journal-entry-remove" onClick={() => removeLine(index)} disabled={form.lines.length <= 2 || isLockedBankLine} aria-label={`Remove line ${index + 1}`}>×</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <button type="button" className="journal-entry-add-line" onClick={addLine}>＋ Add line</button>

        <div className={`journal-entry-totals ${valid ? "is-balanced" : "is-unbalanced"}`}>
          <div><span>Total Debit</span><strong>Rp {formatAmount(totals.debit / 100) || "0"}</strong></div>
          <div><span>Total Credit</span><strong>Rp {formatAmount(totals.credit / 100) || "0"}</strong></div>
          <div><span>Difference</span><strong>Rp {formatAmount(Math.abs(totals.debit - totals.credit) / 100) || "0"}</strong></div>
          <span className="journal-entry-balance-status">{valid ? "Balanced" : "Not balanced"}</span>
          {closureValidationMessage && <p className="text-sm font-semibold text-amber-900 sm:col-span-3">{closureValidationMessage}</p>}
        </div>

        <label className="journal-entry-notes">
          Note (optional)
          <textarea rows={3} value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} placeholder="Add a note" />
        </label>

        <div className="journal-entry-footer">
          <button type="button" className="journal-entry-secondary" onClick={() => navigate("/akuntansi/transaksi")}>Cancel</button>
          <button type="submit" className="journal-entry-primary" disabled={!valid || saving}>
            {saving ? "Saving…" : "Save journal entry"}
          </button>
        </div>
      </form>
    </div>
  );
}
