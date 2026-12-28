export const isPoClosed = (po = {}) =>
  String(po?.status || "").toUpperCase() === "CLOSED";

export const isPoOpen = (po = {}) => !isPoClosed(po);

export const getPoInvoicedAmount = (po = {}) => {
  if (Array.isArray(po?.linkedInvoices) && po.linkedInvoices.length > 0) {
    return po.linkedInvoices.reduce(
      (sum, inv) => sum + Number(inv?.invoiceAmount || 0),
      0,
    );
  }
  return Number(po?.totalInvoicedAmount || 0);
};

export const getPoReceivedAmount = (po = {}) => {
  if (Array.isArray(po?.linkedInvoices) && po.linkedInvoices.length > 0) {
    return po.linkedInvoices.reduce(
      (sum, inv) => sum + Number(inv?.paidAmount || 0) + Number(inv?.tdsAmount || 0),
      0,
    );
  }
  return Number(po?.totalPaidAmount || 0);
};

export const getPoRemainingToInvoice = (po = {}) => {
  if (isPoClosed(po)) return 0;
  return Math.max(0, Number(po?.totalAmount || 0) - getPoInvoicedAmount(po));
};

export const getPoPendingPayment = (po = {}) => {
  if (isPoClosed(po)) return 0;
  return Math.max(0, Number(po?.totalAmount || 0) - getPoReceivedAmount(po));
};

export const getPoInvoiceCounts = (po = {}) => {
  if (typeof po?.invoiceCount === "number") {
    return {
      total: po.invoiceCount,
      pending: Number(po.pendingInvoiceCount || 0),
      paid: Number(po.paidInvoiceCount || 0),
    };
  }
  const linked = Array.isArray(po?.linkedInvoices) ? po.linkedInvoices : [];
  const paid = linked.filter(
    (inv) =>
      ["PAID", "RECONCILED"].includes(String(inv?.status || "").toUpperCase()) ||
      inv?.isFullyPaid ||
      Number(inv?.remainingAmount || 0) <= 0.01,
  ).length;
  return {
    total: linked.length,
    pending: Math.max(0, linked.length - paid),
    paid,
  };
};

export const buildPoInvoicesUrl = (po = {}) => {
  const params = new URLSearchParams();
  if (po?._id) params.set("linkedPO", po._id);
  if (po?.poNumber) params.set("poNumber", po.poNumber);
  return `/invoice-data/viewall-invoices?${params.toString()}`;
};

export const buildSingleInvoiceUrl = (invoiceId) =>
  `/invoice-data/viewall-invoices?invoiceId=${invoiceId}`;

/**
 * Returns true if the PO has at least one non-reversed, non-cancelled active invoice.
 * When true, editing the PO is locked until active invoice(s) are reversed & approved.
 */
export const hasActivePoInvoices = (po = {}) => {
  if (typeof po?.isEditLocked === "boolean") return po.isEditLocked;
  if (typeof po?.hasActiveInvoices === "boolean") return po.hasActiveInvoices;
  const linked = Array.isArray(po?.linkedInvoices) ? po.linkedInvoices : [];
  if (linked.length > 0) {
    return linked.some((inv) => {
      if (!inv || inv.isDeleted || inv.isReversed) return false;
      if (String(inv.approvalStatus || "").toLowerCase() === "rejected") return false;
      return !["REVERSED", "CANCELLED", "CANCELED", "VOID"].includes(String(inv.status || "").toUpperCase());
    });
  }
  return Number(po?.invoiceCount || 0) > 0 || Number(po?.totalInvoicedAmount || 0) > 0.01;
};
