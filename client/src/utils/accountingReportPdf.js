import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";

export function createAccountingReportPdf(title, subtitle) {
  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
  doc.setProperties({ title, subject: subtitle, creator: "Koperasi SAMIT" });
  return doc;
}

export function addAccountingReportTable(doc, {
  title,
  subtitle,
  head,
  body,
  rowStyles = [],
  startY = 68,
  columnStyles = {},
  fontSize = 8,
}) {
  autoTable(doc, {
    startY,
    head: [head],
    body,
    theme: "grid",
    margin: { top: 68, right: 40, bottom: 34, left: 40 },
    headStyles: { fillColor: [30, 64, 175], textColor: [255, 255, 255], fontStyle: "bold" },
    styles: {
      font: "helvetica",
      fontSize,
      cellPadding: 5,
      lineColor: [226, 232, 240],
      lineWidth: 0.35,
      overflow: "linebreak",
      valign: "middle",
    },
    columnStyles,
    didParseCell: (data) => {
      if (data.section !== "body") return;
      const style = rowStyles[data.row.index];
      if (style) Object.assign(data.cell.styles, style);
    },
    didDrawPage: () => {
      const pageWidth = doc.internal.pageSize.getWidth();
      doc.setFont("helvetica", "bold");
      doc.setFontSize(15);
      doc.setTextColor(15, 23, 42);
      doc.text(title, 40, 30);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(subtitle, 40, 47, { maxWidth: pageWidth - 80 });
    },
  });

  return doc.lastAutoTable.finalY;
}

export function saveAccountingReportPdf(doc, filename) {
  const pageCount = doc.internal.getNumberOfPages();
  for (let page = 1; page <= pageCount; page += 1) {
    doc.setPage(page);
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(`${page} / ${pageCount}`, pageWidth - 40, pageHeight - 16, { align: "right" });
  }
  doc.save(filename);
}
