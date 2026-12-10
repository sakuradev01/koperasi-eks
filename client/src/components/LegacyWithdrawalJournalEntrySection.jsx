/* eslint-disable react/prop-types */
import { useEffect, useMemo, useState } from "react";
import SearchableDropdown from "./SearchableDropdown.jsx";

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
    if (hasGroupingDots) normalized = parts.join("");
    else if (parts.length > 1) normalized = `${parts.slice(0, -1).join("") || "0"}.${fraction}`;
    else normalized = text;
  }
  const amount = Number(normalized);
  return Number.isFinite(amount) ? Math.max(0, amount) : 0;
}

function formatAmount(value) {
  return value > 0 ? Number(value).toLocaleString("id-ID", { maximumFractionDigits: 2 }) : "";
}

function createDefaultLines({ sourceAccountId, grossAmount, penaltyAmount, otherDeductionAmount, otherDeductionNote, bankCreditAmount }) {
  const lines = [
    { kind: "gross", accountId: "", description: "Pencairan saldo simpanan", debitDisplay: formatAmount(grossAmount), creditDisplay: "" },
    { kind: "bank", accountId: sourceAccountId, description: "Transfer bersih dan biaya bank", debitDisplay: "", creditDisplay: formatAmount(bankCreditAmount) },
  ];
  if (penaltyAmount > 0) {
    lines.push({ kind: "penalty", accountId: "", description: "Penalti penarikan", debitDisplay: "", creditDisplay: formatAmount(penaltyAmount) });
  }
  if (otherDeductionAmount > 0) {
    lines.push({ kind: "otherDeduction", accountId: "", description: otherDeductionNote || "Potongan lainnya", debitDisplay: "", creditDisplay: formatAmount(otherDeductionAmount) });
  }
  return lines;
}

function getKindLabel(kind) {
  if (kind === "gross") return "Pencairan bruto";
  if (kind === "bank") return "Akun sumber · Kredit";
  if (kind === "penalty") return "Penalti · Kredit";
  if (kind === "otherDeduction") return "Potongan lainnya · Kredit";
  return "Baris jurnal tambahan";
}

export default function LegacyWithdrawalJournalEntrySection({
  accounts,
  loadingRefs,
  sourceAccountId,
  grossAmount,
  penaltyAmount,
  bankFeeAmount,
  otherDeductionAmount,
  otherDeductionNote,
  netAmount,
  onChange,
}) {
  const [lines, setLines] = useState([]);
  const [nextCustomId, setNextCustomId] = useState(1);
  const gross = Number(grossAmount || 0);
  const penalty = Number(penaltyAmount || 0);
  const otherDeduction = Number(otherDeductionAmount || 0);
  const fee = Number(bankFeeAmount || 0);
  const bankCreditAmount = Math.max(0, Number(netAmount || 0) + fee);
  const accountOptions = useMemo(() => accounts.map((account) => ({
    value: String(account.id),
    label: [account.code, account.name].filter(Boolean).join(" · "),
    sublabel: account.submenuName || account.masterName,
  })), [accounts]);

  useEffect(() => {
    setLines((current) => {
      if (!current.length) return createDefaultLines({
        sourceAccountId,
        grossAmount: gross,
        penaltyAmount: penalty,
        otherDeductionAmount: otherDeduction,
        otherDeductionNote,
        bankCreditAmount,
      });

      let next = current.map((line) => {
        if (line.kind === "gross") return { ...line, debitDisplay: formatAmount(gross) };
        if (line.kind === "bank") return {
          ...line,
          accountId: sourceAccountId,
          creditDisplay: formatAmount(bankCreditAmount),
        };
        if (line.kind === "penalty") return { ...line, creditDisplay: formatAmount(penalty) };
        if (line.kind === "otherDeduction") return {
          ...line,
          description: otherDeductionNote.trim() || "Potongan lainnya",
          creditDisplay: formatAmount(otherDeduction),
        };
        return line;
      });

      if (penalty > 0 && !next.some((line) => line.kind === "penalty")) {
        next = [...next, { kind: "penalty", accountId: "", description: "Penalti penarikan", debitDisplay: "", creditDisplay: formatAmount(penalty) }];
      }
      if (penalty <= 0) next = next.filter((line) => line.kind !== "penalty");
      if (otherDeduction > 0 && !next.some((line) => line.kind === "otherDeduction")) {
        next = [...next, { kind: "otherDeduction", accountId: "", description: otherDeductionNote.trim() || "Potongan lainnya", debitDisplay: "", creditDisplay: formatAmount(otherDeduction) }];
      }
      if (otherDeduction <= 0) next = next.filter((line) => line.kind !== "otherDeduction");
      return next;
    });
  }, [sourceAccountId, gross, penalty, otherDeduction, otherDeductionNote, bankCreditAmount]);

  const totals = useMemo(() => lines.reduce((sum, line) => ({
    debit: sum.debit + parseAmount(line.debitDisplay),
    credit: sum.credit + parseAmount(line.creditDisplay),
  }), { debit: 0, credit: 0 }), [lines]);

  const journalLines = useMemo(() => lines.map((line) => ({
    accountId: line.accountId,
    description: line.description.trim(),
    debit: parseAmount(line.debitDisplay),
    credit: parseAmount(line.creditDisplay),
  })), [lines]);

  const validation = useMemo(() => {
    const complete = lines.length >= 2 && lines.every((line) => {
      const debit = parseAmount(line.debitDisplay);
      const credit = parseAmount(line.creditDisplay);
      return line.accountId && ((debit > 0) !== (credit > 0));
    });
    const bankLines = journalLines.filter((line) => line.accountId === sourceAccountId);
    const otherCredits = journalLines
      .filter((line) => line.accountId !== sourceAccountId)
      .reduce((sum, line) => sum + line.credit, 0);
    const balanced = complete
      && totals.debit > 0
      && Math.round(totals.debit * 100) === Math.round(totals.credit * 100)
      && Math.round(totals.debit * 100) === Math.round(gross * 100)
      && bankLines.length === 1
      && bankLines[0].debit === 0
      && Math.round(bankLines[0].credit * 100) === Math.round(bankCreditAmount * 100)
      && Math.round(otherCredits * 100) === Math.round((penalty + otherDeduction) * 100);

    if (!complete) return { balanced: false, message: "Pilih akun dan isi satu sisi debit atau kredit pada setiap baris." };
    if (Math.round(totals.debit * 100) !== Math.round(totals.credit * 100)) return { balanced: false, message: "Total debit dan kredit belum seimbang." };
    if (Math.round(totals.debit * 100) !== Math.round(gross * 100)) return { balanced: false, message: "Total jurnal harus sama dengan saldo bruto." };
    if (bankLines.length !== 1 || bankLines[0].debit > 0 || Math.round((bankLines[0]?.credit || 0) * 100) !== Math.round(bankCreditAmount * 100)) {
      return { balanced: false, message: "Akun sumber harus berada di sisi Kredit sebesar transfer bersih ditambah biaya bank." };
    }
    if (Math.round(otherCredits * 100) !== Math.round((penalty + otherDeduction) * 100)) return { balanced: false, message: "Kredit selain akun bank harus sama dengan penalti dan potongan lainnya." };
    return { balanced, message: balanced ? "Jurnal seimbang dan akun bank mengurangi saldo." : "Periksa kembali baris jurnal." };
  }, [bankCreditAmount, gross, journalLines, lines, otherDeduction, penalty, sourceAccountId, totals]);

  useEffect(() => {
    onChange(journalLines, validation.balanced);
  }, [journalLines, onChange, validation.balanced]);

  const updateLine = (index, key, value) => {
    setLines((current) => current.map((line, lineIndex) => {
      if (lineIndex !== index) return line;
      if (key === "debitDisplay" || key === "creditDisplay") {
        const oppositeKey = key === "debitDisplay" ? "creditDisplay" : "debitDisplay";
        const formatted = value === "" ? "" : formatAmount(parseAmount(value));
        return { ...line, [key]: formatted, [oppositeKey]: formatted ? "" : line[oppositeKey] };
      }
      return { ...line, [key]: value };
    }));
  };

  const addLine = () => {
    setLines((current) => [...current, { kind: `custom-${nextCustomId}`, accountId: "", description: "", debitDisplay: "", creditDisplay: "" }]);
    setNextCustomId((current) => current + 1);
  };

  return (
    <section className="mt-3 rounded-xl border border-slate-200 p-4">
      <div className="mb-3">
        <h3 className="font-semibold text-slate-900">Jurnal Umum *</h3>
        <p className="text-xs text-slate-600">Isi akun sesuai pembukuan. Total debit dan kredit harus sama dengan saldo bruto. Akun bank sumber wajib di sisi Kredit.</p>
      </div>

      <div className="space-y-3">
        {lines.map((line, index) => {
          const isBankLine = line.kind === "bank";
          const canRemove = line.kind.startsWith("custom-");
          return (
            <div key={line.kind} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-600">{getKindLabel(line.kind)}</span>
                {canRemove ? <button type="button" onClick={() => setLines((current) => current.filter((_, lineIndex) => lineIndex !== index))} className="rounded px-2 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-50">Hapus</button> : null}
              </div>
              <div className="grid grid-cols-1 gap-2 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,0.8fr)]">
                <SearchableDropdown
                  value={line.accountId}
                  onChange={(value) => updateLine(index, "accountId", value)}
                  options={accountOptions}
                  portal
                  disabled={loadingRefs || isBankLine}
                  ariaLabel={`Akun COA baris jurnal ${index + 1}`}
                  placeholder="Pilih akun COA"
                  searchPlaceholder="Cari kode, nama, atau kategori akun..."
                  className="min-w-0"
                />
                <input value={line.description} maxLength={255} onChange={(event) => updateLine(index, "description", event.target.value)} placeholder="Deskripsi (opsional)" className="min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
                <input inputMode="decimal" value={line.debitDisplay} onChange={(event) => updateLine(index, "debitDisplay", event.target.value)} placeholder="Debit (Rp)" disabled={line.kind === "bank" || line.kind === "penalty"} className="min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-right text-sm disabled:bg-slate-100 disabled:text-slate-500" />
                <input inputMode="decimal" value={line.creditDisplay} onChange={(event) => updateLine(index, "creditDisplay", event.target.value)} placeholder="Kredit (Rp)" disabled={["gross", "otherDeduction"].includes(line.kind)} className="min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-right text-sm disabled:bg-slate-100 disabled:text-slate-500" />
              </div>
              {isBankLine ? <p className="mt-1 text-xs text-slate-500">Akun ini mengikuti pilihan akun sumber pada bagian Data Transfer.</p> : null}
              {line.kind === "otherDeduction" ? <p className="mt-1 text-xs text-slate-500">Pilih akun COA yang menerima potongan ini, misalnya piutang Dana Talangan.</p> : null}
            </div>
          );
        })}
      </div>

      <button type="button" onClick={addLine} className="mt-3 rounded-lg border border-dashed border-slate-400 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">＋ Tambah baris</button>

      <div className={`mt-4 grid grid-cols-1 gap-3 rounded-xl border p-3 sm:grid-cols-3 ${validation.balanced ? "border-emerald-200 bg-emerald-50" : "border-amber-200 bg-amber-50"}`}>
        <div><span className="block text-xs text-slate-600">Total Debit</span><strong className="text-slate-900">Rp {totals.debit.toLocaleString("id-ID")}</strong></div>
        <div><span className="block text-xs text-slate-600">Total Kredit</span><strong className="text-slate-900">Rp {totals.credit.toLocaleString("id-ID")}</strong></div>
        <div><span className="block text-xs text-slate-600">Akun bank · Kredit</span><strong className="text-slate-900">Rp {bankCreditAmount.toLocaleString("id-ID")}</strong></div>
        <p className={`text-sm font-semibold sm:col-span-3 ${validation.balanced ? "text-emerald-800" : "text-amber-900"}`}>{validation.message}</p>
      </div>
    </section>
  );
}
