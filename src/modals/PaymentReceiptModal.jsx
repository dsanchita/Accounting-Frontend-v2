import React, { useState, useEffect } from "react";
import { useAuth } from "../contexts/AuthContext";
import { toast } from "react-toastify";
import dayjs from "dayjs";
import { getJournalByIdApi } from "../apis/journalApi";
import { getAccountsApi } from "../apis/accountApi";
import JournalDetailsModal from "./JournalDetailsModal";
import {
  getInvoicePaymentsApi,
  recordInvoicePaymentApi,
  reverseInvoicePaymentApi,
  validateInvoiceAccountsApi,
} from "../apis/invoice.api";

// Lucide Icons
import { X, Loader2, CheckCircle, AlertCircle, Calendar, CreditCard, Banknote, Calculator, Receipt, FileText, User, ChevronDown, Upload, RotateCcw, Paperclip } from "lucide-react";
import PaymentProofList from "../components/PaymentProofList";

const PaymentReceiptModal = ({ open, onClose, onSuccess, onPaymentReversed, invoiceData }) => {
  const { user } = useAuth();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [paymentHistory, setPaymentHistory] = useState([]);
  const [bankLedgers, setBankLedgers] = useState([]);
  const [loadingBankLedgers, setLoadingBankLedgers] = useState(false);
  const [accountValidation, setAccountValidation] = useState(null);
  const [selectedPaymentMode, setSelectedPaymentMode] = useState("bank_transfer");
  const [showAdvanced, setShowAdvanced] = useState(true);
  const [selectedJournal, setSelectedJournal] = useState(null);
  const [journalModalOpen, setJournalModalOpen] = useState(false);
  const [paymentSummary, setPaymentSummary] = useState({
    totalAmount: 0,
    totalReceived: 0,
    pendingAmount: 0,
  });

  const getPaymentReceivedAmount = (payment = {}) =>
    Number(payment.receivedAmount ?? payment.amountReceived ?? payment.amountPaid ?? 0);

  const getPaymentTdsAmount = (payment = {}) =>
    Number(payment.tdsAdjusted ?? payment.tdsAmount ?? 0);

  const getPaymentSettledAmount = (payment = {}) =>
    Number(payment.originalAmount ?? payment.settledAmount ?? payment.grossAmount ?? getPaymentReceivedAmount(payment) + getPaymentTdsAmount(payment));

  const getJournalId = (journalRef) =>
    typeof journalRef === "object" && journalRef !== null ? journalRef._id : journalRef;

  const getDefaultBankLedgerStorageKey = () =>
    user?.company?._id ? `defaultBankLedger:${user.company._id}` : "";

  const isBankLedger = (account = {}) => {
    const group = typeof account.groupId === "object" ? account.groupId : {};
    const groupName = account.groupName || group.name || "";
    const nature = group.nature || account.groupNature || "";
    const scheduleLineItem =
      account.scheduleMapping?.scheduleLineItem ||
      account.scheduleLineItem ||
      group.scheduleLineItem ||
      "";

    return (
      account.isActive !== false &&
      nature === "Asset" &&
      /bank/i.test(groupName) &&
      scheduleLineItem === "Cash and Cash Equivalents"
    );
  };

  // Payment form state
  const [formData, setFormData] = useState({
    paymentDate: dayjs().format("YYYY-MM-DD"),
    postingDate: dayjs().format("YYYY-MM-DD"),
    amountPaid: 0,
    paymentMode: "bank_transfer",
    referenceNumber: "",
    bankAccountId: "",
    tdsAmount: 0,
    adjustmentEnabled: false,
    adjustmentAmount: 0,
    adjustmentDirection: "deduction",
    adjustmentSource: "auto",
    remarks: "",
    createJournal: true,
  });

  useEffect(() => {
    if (open && invoiceData) {
      if (invoiceData.approvalStatus !== "Approved") {
        setError("Invoice must be approved before recording payments");
        toast.error("Please approve the invoice first");
        return;
      }

      resetState();
      loadInvoiceData();
    }
  }, [open, invoiceData]);

  useEffect(() => {
    if (open && invoiceData) {
      if (invoiceData.approvalStatus !== "Approved") {
        setError("Invoice must be approved before recording payments");
        toast.error("Please approve the invoice first");
        return;
      }

      // Check if sales journal is posted
      if (!invoiceData.salesJournalId) {
        setError("Sales journal must be posted before recording payments");
        toast.error("Please post the sales journal first");
        return;
      }

      resetState();
      loadInvoiceData();
    }
  }, [open, invoiceData]);

  const [proofFiles, setProofFiles] = useState([]);
  const [reversingPaymentId, setReversingPaymentId] = useState(null);

  const resetState = () => {
    setLoading(false);
    setError(null);
    setPaymentHistory([]);
    setBankLedgers([]);
    setAccountValidation(null);
    setShowAdvanced(true);
    setSelectedJournal(null);
    setJournalModalOpen(false);
    setProofFiles([]);
    setReversingPaymentId(null);
    setFormData({
      paymentDate: dayjs().format("YYYY-MM-DD"),
    postingDate: dayjs().format("YYYY-MM-DD"),
      amountPaid: calculateDefaultAmount(),
      paymentMode: "bank_transfer",
      referenceNumber: "",
      bankAccountId: "",
      tdsAmount: 0,
      adjustmentEnabled: false,
      adjustmentAmount: 0,
      adjustmentDirection: "deduction",
      adjustmentSource: "auto",
      remarks: "",
      createJournal: true,
    });
    setPaymentSummary({
      totalAmount: 0,
      totalReceived: 0,
      pendingAmount: 0,
    });
  };

  const calculateDefaultAmount = () => {
    if (!invoiceData) return 0;

    // Use paymentSummary if available, otherwise calculate from invoiceData
    if (paymentSummary.pendingAmount > 0) {
      return paymentSummary.pendingAmount;
    }

    // Calculate pending amount from invoiceData — exclude reversed payments
    const activePayments = (invoiceData.payments || invoiceData.paymentIds || []).filter(
      (p) => !p.isReversed,
    );
    const totalReceived = activePayments.reduce(
      (sum, payment) => sum + getPaymentSettledAmount(payment),
      0,
    );

    const totalAmount = invoiceData.amountDue || invoiceData.invoiceAmount || 0;
    const pendingAmount = totalAmount - totalReceived;

    return Math.max(0, pendingAmount);
  };

  const loadInvoiceData = async () => {
    if (!invoiceData || !user?.company?._id) return;

    setLoading(true);
    try {
      // Load payment history
      const paymentRes = await getInvoicePaymentsApi(
        user.company._id,
        invoiceData._id,
      );

      if (paymentRes?.data) {
        const payments = Array.isArray(paymentRes.data) ? paymentRes.data : [];
        setPaymentHistory(Array.isArray(payments) ? payments : []);

        // Exclude reversed payments so pending amount reflects true outstanding
        const activePayments = payments.filter((p) => !p.isReversed);
        const totalReceived = activePayments.reduce(
          (sum, payment) => sum + getPaymentSettledAmount(payment),
          0,
        );
        const totalAmount = Number(invoiceData.amountDue || invoiceData.invoiceAmount || 0);
        const invoiceTds = Number(invoiceData?.tdsAmount || invoiceData?.totalTDSAmount || 0);
        const netPayable = totalAmount - invoiceTds;
        const pendingAmount = Math.max(0, netPayable - totalReceived);

        setPaymentSummary({
          totalAmount,
          totalReceived,
          pendingAmount,
          netPayable,
          invoiceTds,
        });
        setFormData((prev) => ({
          ...prev,
          amountPaid: pendingAmount,
          tdsAmount: 0,
        }));
      }
      const accountRes = await validateInvoiceAccountsApi(user.company._id);
      setAccountValidation(accountRes.data);
      await loadBankLedgers();
    } catch (error) {
      console.error("Error loading invoice data:", error);
      setError("Failed to load invoice details");
      toast.error("Failed to load payment information");
    } finally {
      setLoading(false);
    }
  };

  const loadBankLedgers = async () => {
    if (!user?.company?._id) return;

    setLoadingBankLedgers(true);
    try {
      const response = await getAccountsApi(user.company._id);
      const ledgers = (response?.data || []).filter(isBankLedger);
      const savedLedgerId = localStorage.getItem(getDefaultBankLedgerStorageKey());
      const defaultLedgerId = ledgers.some((ledger) => ledger._id === savedLedgerId)
        ? savedLedgerId
        : ledgers[0]?._id || "";

      setBankLedgers(ledgers);
      setFormData((prev) => ({
        ...prev,
        bankAccountId: prev.bankAccountId || defaultLedgerId,
      }));
    } catch (error) {
      console.error("Error loading bank ledgers:", error);
      toast.error("Failed to load bank ledgers");
    } finally {
      setLoadingBankLedgers(false);
    }
  };

  const validateAccountsForPayment = async () => {
    if (!user?.company?._id) return;

    setLoading(true);
    try {
      const response = await validateInvoiceAccountsApi(user.company._id);
      setAccountValidation(response.data);

      if (response.data?.allRequiredAccountsExist) {
        toast.success("All payment accounts are configured");
      } else {
        const missing = response.data?.missingAccounts?.filter((acc) => !acc.optional) || [];
        if (missing.length > 0) {
          toast.error(`${missing.length} required accounts missing`);
          return false;
        }
      }
      return true;
    } catch (error) {
      console.error("Error validating accounts:", error);
      toast.error("Failed to validate accounts");
      return false;
    } finally {
      setLoading(false);
    }
  };

  const handleReversePayment = async (payment) => {
    if (!payment?._id || !invoiceData?._id || !user?.company?._id) return;
    if (!window.confirm(`Reverse payment of ₹${getPaymentReceivedAmount(payment).toFixed(2)} dated ${dayjs(payment.paymentDate).format("DD MMM YYYY")}?`)) {
      return;
    }
    setReversingPaymentId(payment._id);
    try {
      await reverseInvoicePaymentApi({
        companyId: user.company._id,
        paymentId: payment._id,
        invoiceId: invoiceData._id,
      });
      toast.success("Payment reversed and remaining invoice amount updated");
      await loadInvoiceData();
      if (onPaymentReversed) {
        onPaymentReversed();
      }
    } catch (err) {
      console.error("Failed to reverse payment:", err);
      toast.error(err?.response?.data?.message || "Failed to reverse payment");
    } finally {
      setReversingPaymentId(null);
    }
  };

  const handleSubmitPayment = async () => {
    if (!invoiceData || !user?.company?._id) return;

    if (invoiceData.approvalStatus !== "Approved") {
      toast.error("Payment can be recorded only after invoice approval");
      return;
    }

    // Double-check sales journal is posted
    if (!invoiceData.salesJournalId) {
      toast.error("Sales journal must be posted before recording payments");
      return;
    }

    // Validation
    if (formData.amountPaid < 0) {
      toast.error("Payment amount cannot be negative");
      return;
    }

    const pendingAmount = paymentSummary.pendingAmount || calculateDefaultAmount();
    const actualReceiptAmount = Number(formData.amountPaid || 0);
    const manualAdjustmentAmount = formData.adjustmentEnabled ? Number(formData.adjustmentAmount || 0) : 0;
    const expectedSettlementAmount =
      formData.adjustmentEnabled && formData.adjustmentDirection === "extra"
        ? actualReceiptAmount - manualAdjustmentAmount
        : actualReceiptAmount + manualAdjustmentAmount;

    if (actualReceiptAmount <= 0) {
      toast.error("Enter a payment amount");
      return;
    }

    if (!proofFiles || proofFiles.length === 0) {
      toast.error("Please attach at least one payment proof (photo or document)");
      return;
    }

    if (formData.adjustmentEnabled && manualAdjustmentAmount <= 0) {
      toast.error("Enter an adjustment amount");
      return;
    }

    if (expectedSettlementAmount <= 0) {
      toast.error("Settlement amount must be greater than zero");
      return;
    }

    if (expectedSettlementAmount > pendingAmount + 0.0001) {
      toast.error(`Settlement exceeds outstanding amount of ₹${pendingAmount.toFixed(2)}`);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      // Validate accounts if journal creation is requested
      if (formData.createJournal && !(Number(formData.amountPaid || 0) === 0 && Number(formData.tdsAmount || 0) > 0)) {
        const accountsValid = await validateAccountsForPayment();
        if (!accountsValid) {
          setLoading(false);
          return;
        }
      }

      const response = await recordInvoicePaymentApi({
        invoiceId: invoiceData._id,
        companyId: user.company._id,
        clientId: invoiceData?.billTo?._id || invoiceData?.billTo?.clientId || "",
        amountPaid: formData.amountPaid,
        bankLedgerId: formData.paymentMode === "cash" ? "" : formData.bankAccountId,
        tdsAmount: formData.tdsAmount,
        expectedAmount: expectedSettlementAmount,
        adjustmentSource: formData.adjustmentEnabled ? formData.adjustmentSource : "none",
        paymentDate: formData.paymentDate,
        postingDate: formData.postingDate || formData.paymentDate,
        proofFiles,
        referenceNumber: formData.referenceNumber,
        remarks: formData.remarks,
        paymentMode: Number(formData.amountPaid || 0) > 0 ? formData.paymentMode : "other",
      });

      toast.success("Payment recorded successfully!");

      if (onSuccess) {
        onSuccess({
          ...(response?.payment?.data || {}),
          receivedAmount: Number(formData.amountPaid || 0),
          tdsAmount: Number(formData.tdsAmount || 0),
        });
      }

      onClose();
    } catch (error) {
      console.error("Error recording payment:", error);
      const errorMessage = error.response?.data?.message || "Failed to record payment";
      setError(errorMessage);
      toast.error(errorMessage);
    } finally {
      setLoading(false);
    }
  };

  const calculateTotals = () => {
    // Use paymentSummary if available
    if (paymentSummary.totalAmount > 0) {
      return paymentSummary;
    }

    // Fallback calculation
    if (!invoiceData) return { totalAmount: 0, totalReceived: 0, pendingAmount: 0, netPayable: 0, invoiceTds: 0 };

    const totalAmount = Number(invoiceData.amountDue || invoiceData.invoiceAmount || 0);
    const invoiceTds = Number(invoiceData?.tdsAmount || invoiceData?.totalTDSAmount || 0);
    const netPayable = Number(invoiceData?.netPayable || totalAmount - invoiceTds);
    
    const totalReceived = Array.isArray(paymentHistory)
      ? paymentHistory.filter((p) => !p.isReversed).reduce((sum, payment) => sum + getPaymentSettledAmount(payment), 0)
      : 0;
    const pendingAmount = Math.max(0, netPayable - totalReceived);

    return { totalAmount, totalReceived, pendingAmount, netPayable, invoiceTds };
  };

  const handleClose = () => {
    if (!loading) {
      onClose();
    }
  };

  const handleOpenJournal = async (journalId) => {
    if (!journalId || !user?.company?._id) return;
    try {
      const response = await getJournalByIdApi(user.company._id, getJournalId(journalId));
      setSelectedJournal(response.data || response);
      setJournalModalOpen(true);
    } catch (error) {
      console.error("Error loading journal details:", error);
      toast.error("Failed to load journal details");
    }
  };

  const paymentModes = [
    { value: "bank_transfer", label: "Bank Transfer", icon: "🏦" },
    { value: "cash", label: "Cash", icon: "💵" },
    { value: "cheque", label: "Cheque", icon: "📄" },
    { value: "online", label: "Online Payment", icon: "🌐" },
    { value: "upi", label: "UPI", icon: "📱" },
    { value: "card", label: "Credit/Debit Card", icon: "💳" },
  ];

  if (!open) return null;

  const totals = calculateTotals();
  const invoiceTds = Number(invoiceData?.tdsAmount || invoiceData?.totalTDSAmount || 0);
  const netPayable = totals.totalAmount - invoiceTds;
  const paymentAmount = Number(formData.amountPaid || 0);
  const manualAdjustmentAmount = formData.adjustmentEnabled ? Number(formData.adjustmentAmount || 0) : 0;
  const expectedSettlementAmount =
    formData.adjustmentEnabled && formData.adjustmentDirection === "extra"
      ? paymentAmount - manualAdjustmentAmount
      : paymentAmount + manualAdjustmentAmount;
  const adjustmentDifference = expectedSettlementAmount - paymentAmount;
  const adjustmentAmount = formData.adjustmentEnabled ? Math.abs(adjustmentDifference) : 0;
  const hasAdjustment = formData.adjustmentEnabled && adjustmentAmount > 0.009;
  const adjustmentLabel =
    adjustmentDifference > 0
      ? formData.adjustmentSource === "forex"
        ? "Forex Loss"
        : ["online", "upi", "card"].includes(formData.paymentMode)
          ? "Payment Gateway Charges"
          : "Bank Charges"
      : formData.adjustmentSource === "forex"
        ? "Forex Gain"
        : "Extra Receipt";
  const remainingAfterPayment = Math.max(0, totals.pendingAmount - Math.max(0, expectedSettlementAmount));
  const hasNegativeValues = formData.amountPaid < 0;
  const settlementExceedsOutstanding = expectedSettlementAmount > totals.pendingAmount + 0.0001;
  const invalidAdjustment = formData.adjustmentEnabled && (
    manualAdjustmentAmount <= 0 ||
    expectedSettlementAmount <= 0 ||
    settlementExceedsOutstanding
  );
  const submitDisabled =
    loading ||
    totals.pendingAmount <= 0 ||
    hasNegativeValues ||
    paymentAmount <= 0 ||
    invalidAdjustment;

  return (
    <div className="fixed inset-0 bg-black/30 backdrop-blur-md flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-lg shadow-xl max-w-2xl w-full max-h-[90vh] overflow-hidden">
        {/* Header */}
        <div className="sticky top-0 bg-gradient-to-r from-green-700 to-green-500 text-white p-4">
          <div className="flex justify-between items-center">
            <div className="flex items-center">
              <Banknote className="h-6 w-6 mr-3" />
              <div>
                <h2 className="text-lg font-semibold">Record Payment Receipt</h2>
                <p className="text-sm opacity-90">Invoice: {invoiceData?.invoiceNo}</p>
                {!invoiceData?.salesJournalId && <p className="text-xs bg-red-500 text-white px-2 py-1 rounded mt-1">⚠️ Sales journal not posted</p>}
              </div>
            </div>
            <button onClick={handleClose} disabled={loading} className="hover:bg-green-600 p-1 rounded-full disabled:opacity-50">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Content */}
        <div className="p-6 overflow-y-auto max-h-[60vh]">
          {loading && !paymentHistory.length ? (
            <div className="flex flex-col items-center justify-center py-8">
              <Loader2 className="animate-spin h-10 w-10 text-green-600 mb-4" />
              <p className="text-gray-600">Loading invoice details...</p>
            </div>
          ) : error ? (
            <div className="bg-red-50 border border-red-200 rounded-lg p-4">
              <div className="flex items-center mb-3">
                <AlertCircle className="h-5 w-5 text-red-500 mr-2" />
                <h3 className="font-semibold text-red-700">Error</h3>
              </div>
              <p className="text-red-600 text-sm">{error}</p>
              <button onClick={loadInvoiceData} className="mt-3 px-4 py-2 bg-red-100 text-red-700 rounded-md hover:bg-red-200 text-sm">
                Try Again
              </button>
            </div>
          ) : (
            <div className="space-y-6">

              <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
                <div className="grid gap-2 grid-cols-2 md:grid-cols-4">
                  {/* Total Invoice Amount */}
                  <div className="rounded-md border border-blue-200 bg-white/80 p-2 text-center">
                    <div className="text-xs font-bold text-blue-700">₹{totals.totalAmount.toFixed(2)}</div>
                    <div className="text-[10px] text-blue-600">Invoice Total</div>
                  </div>

                  {/* TDS Amount */}
                  <div className="rounded-md border border-violet-200 bg-white/80 p-2 text-center">
                    <div className="text-xs font-bold text-violet-700">₹{totals.invoiceTds.toFixed(2)}</div>
                    <div className="text-[10px] text-violet-600">TDS Deduction</div>
                  </div>

                  {/* Net Payable Amount */}
                  <div className="rounded-md border border-green-200 bg-white/80 p-2 text-center">
                    <div className="text-xs font-bold text-green-600">₹{totals.netPayable.toFixed(2)}</div>
                    <div className="text-[10px] text-green-600">Net Payable</div>
                  </div>

                  {/* Pending Amount */}
                  <div className="rounded-md border border-slate-200 bg-white/80 p-2 text-center">
                    <div className={`text-xs font-bold ${totals.pendingAmount > 0 ? "text-red-600" : "text-green-600"}`}>
                      ₹{totals.pendingAmount.toFixed(2)}
                    </div>
                    <div className="text-[10px] text-gray-600">Pending Cash</div>
                  </div>
                </div>

  {/* Client Info - Compact */}
  <div className="mt-2 text-xs text-blue-700 flex flex-wrap items-center gap-x-3 gap-y-1">
    <span>Client: <span className="font-semibold">{invoiceData?.billTo?.name}</span></span>
    {invoiceData?.billTo?.GSTIN && <span>GSTIN: <span className="font-mono">{invoiceData.billTo.GSTIN}</span></span>}
  </div>
</div>
              

              {/* Payment Form */}
              <div className="space-y-4">
                <h3 className="font-semibold text-gray-800 flex items-center">
                  <Receipt className="h-5 w-5 text-green-500 mr-2" />
                  Payment Details
                </h3>

                <div className="grid grid-cols-2 gap-4">
                  {/* Payment Date (Client Paid) */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      <Calendar className="h-4 w-4 inline mr-1" />
                      Payment Date (Client Paid)
                    </label>
                    <input
                      type="date"
                      value={formData.paymentDate}
                      onChange={(e) => setFormData((prev) => ({ ...prev, paymentDate: e.target.value }))}
                      className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-green-500"
                    />
                  </div>

                  {/* Posting Date (System) */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      <Calendar className="h-4 w-4 inline mr-1 text-indigo-600" />
                      Posting Date (System)
                    </label>
                    <input
                      type="date"
                      value={formData.postingDate}
                      onChange={(e) => setFormData((prev) => ({ ...prev, postingDate: e.target.value }))}
                      className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                </div>

                {/* Required Payment Proof Attachment */}
                <div className="rounded-lg border border-dashed border-indigo-300 bg-indigo-50/40 p-3">
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label className="text-xs font-semibold text-gray-800 flex items-center gap-1.5">
                      <Paperclip className="h-3.5 w-3.5 text-indigo-600" />
                      Payment Proof (Photo / Receipt / Document) <span className="text-red-500">*</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 cursor-pointer transition">
                      <Upload className="h-3.5 w-3.5" />
                      Attach Proof
                      <input
                        type="file"
                        multiple
                        accept=".jpg,.jpeg,.png,.webp,.pdf,.doc,.docx,.xls,.xlsx"
                        className="hidden"
                        onChange={(e) => {
                          const picked = Array.from(e.target.files || []);
                          if (picked.length > 0) {
                            setProofFiles((prev) => [...prev, ...picked].slice(0, 5));
                          }
                          e.target.value = "";
                        }}
                      />
                    </label>
                  </div>
                  {proofFiles.length === 0 ? (
                    <p className="text-[11px] text-amber-700">
                      Attach at least 1 payment screenshot, bank advice, UPI slip, or receipt before submitting (max 5 files, 10MB each).
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5 mt-1.5">
                      {proofFiles.map((file, idx) => (
                        <span
                          key={`${file.name}-${idx}`}
                          className="inline-flex items-center gap-1.5 rounded-md border border-indigo-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700"
                        >
                          <FileText className="h-3 w-3 text-indigo-500" />
                          <span className="max-w-[160px] truncate">{file.name}</span>
                          <button
                            type="button"
                            onClick={() => setProofFiles((prev) => prev.filter((_, i) => i !== idx))}
                            className="text-slate-400 hover:text-red-600"
                            title="Remove file"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-4">

                  {/* Payment Amount */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      <Banknote className="h-4 w-4 inline mr-1" />
                      Actual Bank Receipt
                    </label>
                    <div className="relative">
                      <span className="absolute left-3 top-2.5 text-gray-500">₹</span>
                      <input
                        type="number"
                        value={formData.amountPaid}
                        onChange={(e) => setFormData((prev) => ({ ...prev, amountPaid: parseFloat(e.target.value) || 0 }))}
                        min="0"
                        step="0.01"
                        className="w-full pl-8 pr-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-green-500"
                      />
                      <div className="text-xs text-gray-500 mt-1">Expected settlement: ₹{totals.pendingAmount.toFixed(2)}</div>
                    </div>
                  </div>

                  {/* Payment Mode */}
                  {Number(formData.amountPaid || 0) > 0 && (
                  <div className="col-span-2">
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      <CreditCard className="h-4 w-4 inline mr-1" />
                      Payment Mode
                    </label>
                    <div className="grid grid-cols-3 gap-2">
                      {paymentModes.map((mode) => (
                        <button
                          key={mode.value}
                          type="button"
                          onClick={() => {
                            setSelectedPaymentMode(mode.value);
                            setFormData((prev) => ({ ...prev, paymentMode: mode.value }));
                          }}
                          className={`p-3 rounded-lg border text-sm flex flex-col items-center justify-center ${
                            selectedPaymentMode === mode.value ? "border-green-500 bg-green-50 text-green-700" : "border-gray-200 hover:bg-gray-50"
                          }`}
                        >
                          <span className="text-lg mb-1">{mode.icon}</span>
                          <span>{mode.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                  )}

                  {Number(formData.amountPaid || 0) > 0 && formData.paymentMode !== "cash" && (
                    <div className="col-span-2 rounded-lg border border-blue-100 bg-blue-50 p-3">
                      <label className="block text-sm font-semibold text-blue-900">
                        Bank Ledger
                      </label>
                      <select
                        value={formData.bankAccountId}
                        onChange={(e) => {
                          const ledgerId = e.target.value;
                          setFormData((prev) => ({ ...prev, bankAccountId: ledgerId }));
                          if (ledgerId) {
                            localStorage.setItem(getDefaultBankLedgerStorageKey(), ledgerId);
                          }
                        }}
                        disabled={loadingBankLedgers}
                        className="mt-2 w-full rounded-md border border-blue-200 bg-white px-3 py-2 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-60"
                      >
                        {bankLedgers.length === 0 ? (
                          <option value="">Bank Account will be created automatically</option>
                        ) : (
                          bankLedgers.map((ledger) => (
                            <option key={ledger._id} value={ledger._id}>
                              {ledger.name} {ledger.code ? `(${ledger.code})` : ""}
                            </option>
                          ))
                        )}
                      </select>
                      <div className="mt-1 text-xs text-blue-700">
                        {bankLedgers.length === 0
                          ? "No Bank Accounts ledger exists yet. The backend will create Bank Account under Assets > Current Assets > Cash and Cash Equivalents."
                          : "The selected ledger is saved as the default for future receipts on this company."}
                      </div>
                    </div>
                  )}

                  {/* Reference Number */}
                  <div className="col-span-2">
                    <label className="block text-sm font-medium text-gray-700 mb-1">Reference Number</label>
                    <input
                      type="text"
                      value={formData.referenceNumber}
                      onChange={(e) => setFormData((prev) => ({ ...prev, referenceNumber: e.target.value }))}
                      placeholder="e.g., UPI Ref No, Cheque No, Transaction ID"
                      className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-green-500"
                    />
                  </div>

                  <div className="col-span-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <label className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                      <input
                        type="checkbox"
                        checked={formData.adjustmentEnabled}
                        onChange={(e) =>
                          setFormData((prev) => ({
                            ...prev,
                            adjustmentEnabled: e.target.checked,
                            adjustmentAmount: e.target.checked ? prev.adjustmentAmount : 0,
                          }))
                        }
                        className="h-4 w-4 rounded border-slate-300 text-green-600 focus:ring-green-500"
                      />
                      Adjust difference manually
                    </label>

                    {formData.adjustmentEnabled && (
                      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <label className="text-xs font-semibold text-slate-600">
                          Adjustment Type
                          <select
                            value={formData.adjustmentDirection}
                            onChange={(e) => setFormData((prev) => ({ ...prev, adjustmentDirection: e.target.value }))}
                            className="mt-1 w-full rounded-md border border-slate-200 bg-white px-2 py-2 text-sm text-slate-800"
                          >
                            <option value="deduction">Bank/Gateway Deduction</option>
                            <option value="extra">Extra Receipt / Gain</option>
                          </select>
                        </label>

                        <label className="text-xs font-semibold text-slate-600">
                          Adjustment Amount
                          <div className="relative mt-1">
                            <span className="absolute left-2.5 top-2 text-gray-500">₹</span>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              value={formData.adjustmentAmount}
                              onChange={(e) =>
                                setFormData((prev) => ({
                                  ...prev,
                                  adjustmentAmount: parseFloat(e.target.value) || 0,
                                }))
                              }
                              className="w-full rounded-md border border-slate-200 bg-white py-2 pl-7 pr-2 text-sm text-slate-800"
                            />
                          </div>
                        </label>

                        <label className="text-xs font-semibold text-slate-600">
                          Source
                          <select
                            value={formData.adjustmentSource}
                            onChange={(e) => setFormData((prev) => ({ ...prev, adjustmentSource: e.target.value }))}
                            className="mt-1 w-full rounded-md border border-slate-200 bg-white px-2 py-2 text-sm text-slate-800"
                          >
                            <option value="auto">Auto detect</option>
                            <option value="bank">Bank deduction</option>
                            <option value="gateway">Payment gateway</option>
                            <option value="forex">Foreign exchange</option>
                          </select>
                        </label>
                      </div>
                    )}
                  </div>

                  {hasAdjustment && (
                    <div className="col-span-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
                      <div className="flex items-center justify-between text-sm">
                        <span className="font-semibold text-amber-800">Manual adjustment</span>
                        <span className="font-bold text-amber-900">₹{adjustmentAmount.toFixed(2)}</span>
                      </div>
                      <div className="mt-2 rounded-md bg-white/80 px-3 py-2 text-xs text-amber-800">
                        Ledger: <span className="font-bold">{adjustmentLabel}</span>
                      </div>
                    </div>
                  )}

                  {/* Remarks */}
                  <div className="col-span-2">
                    <label className="block text-sm font-medium text-gray-700 mb-1">Remarks</label>
                    <textarea
                      value={formData.remarks}
                      onChange={(e) => setFormData((prev) => ({ ...prev, remarks: e.target.value }))}
                      placeholder="Additional notes about this payment..."
                      rows="2"
                      className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-green-500"
                    />
                  </div>
                </div>

                {/* Advanced Options */}
                <div className="border-t pt-4">
                  <button onClick={() => setShowAdvanced(!showAdvanced)} className="flex items-center text-sm text-gray-600 hover:text-gray-800">
                    <ChevronDown className={`h-4 w-4 mr-1 transition-transform ${showAdvanced ? "rotate-180" : ""}`} />
                    Advanced Options
                  </button>

                  {showAdvanced && (
                    <div className="mt-3 space-y-3 p-3 bg-gray-50 rounded-lg">
                      <div className="flex items-center">
                        <input
                          type="checkbox"
                          id="createJournal"
                          checked={formData.createJournal}
                          onChange={(e) => setFormData((prev) => ({ ...prev, createJournal: e.target.checked }))}
                          className="h-4 w-4 text-green-600 rounded focus:ring-green-500"
                        />
                        <label htmlFor="createJournal" className="ml-2 text-sm text-gray-700">
                          Create RECEIPT journal for this payment (recommended)
                        </label>
                      </div>

                      {formData.createJournal && accountValidation && (
                        <div className="text-sm">
                          {accountValidation.allRequiredAccountsExist ? (
                            <div className="flex items-center text-green-600">
                              <CheckCircle className="h-4 w-4 mr-1" />
                              All required accounts are configured
                            </div>
                          ) : (
                            <div className="text-amber-600">
                              <AlertCircle className="h-4 w-4 inline mr-1" />
                              Some accounts need configuration
                            </div>
                          )}
                        </div>
                      )}

                      <div className="rounded-lg border border-emerald-100 bg-emerald-50 p-3 text-sm">
                        <div className="flex items-center justify-between">
                          <span className="text-gray-600">Pending Amount</span>
                          <span className="font-semibold text-slate-900">₹{totals.pendingAmount.toFixed(2)}</span>
                        </div>
                        <div className="flex items-center justify-between mt-2">
                          <span className="text-gray-600">Actual Bank Receipt</span>
                          <span className="font-semibold text-slate-900">₹{paymentAmount.toFixed(2)}</span>
                        </div>
                        {hasAdjustment && (
                          <div className="flex items-center justify-between mt-2">
                            <span className="text-gray-600">{adjustmentLabel}</span>
                            <span className="font-semibold text-amber-700">₹{adjustmentAmount.toFixed(2)}</span>
                          </div>
                        )}
                        <div className="flex items-center justify-between mt-2 border-t border-emerald-200 pt-2">
                          <span className="font-medium text-gray-700">Remaining After Payment</span>
                          <span className="font-bold text-slate-900">
                            ₹{remainingAfterPayment.toFixed(2)}
                          </span>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {hasNegativeValues && (
                  <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                    Negative payment values are not allowed.
                  </div>
                )}

                {invalidAdjustment && (
                  <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                    {settlementExceedsOutstanding
                      ? "Receipt plus adjustment cannot exceed the pending amount."
                      : "Adjustment makes the settlement invalid."}
                  </div>
                )}

                {/* Payment History */}
                {paymentHistory.length > 0 && (
                  <div className="border-t pt-4">
                    <h4 className="font-medium text-gray-700 mb-2 flex items-center">
                      <FileText className="h-4 w-4 mr-2" />
                      Previous Payments ({paymentHistory.length})
                    </h4>
                    <div className="space-y-2 max-h-40 overflow-y-auto">
                      {paymentHistory.map((payment, idx) => (
                        <div
                          key={idx}
                          className={`p-3 rounded-lg border ${
                            payment.isReversed
                              ? "bg-red-50 border-red-200"
                              : "bg-gray-50 border-gray-200"
                          }`}
                        >
                          <div className="flex justify-between items-start">
                            <div>
                              <div className="flex items-center gap-2">
                                <div className={`font-medium text-sm ${payment.isReversed ? "line-through text-slate-400" : ""}`}>
                                  ₹{getPaymentReceivedAmount(payment).toFixed(2)}
                                </div>
                                {payment.isReversed && (
                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-red-100 text-red-600 border border-red-200">
                                    ↩ Reversed
                                  </span>
                                )}
                              </div>
                              <div className={`text-xs mt-0.5 ${payment.isReversed ? "text-slate-400" : "text-gray-600"}`}>
                                Payment Date: {dayjs(payment.paymentDate).format("DD MMM YYYY")} • Posting Date: {dayjs(payment.postingDate || payment.createdAt || payment.paymentDate).format("DD MMM YYYY")}
                                {payment.referenceNumber && ` • ${payment.referenceNumber}`}
                              </div>
                              <PaymentProofList
                                companyId={user?.company?._id}
                                paymentId={payment._id}
                                proofDocuments={payment.proofDocuments}
                              />
                              {Number(payment.tdsAdjusted || payment.tdsAmount || 0) > 0 && (
                                <div className={`text-xs mt-1 ${payment.isReversed ? "text-slate-400" : "text-violet-600"}`}>
                                  TDS: ₹{getPaymentTdsAmount(payment).toFixed(2)} | Settlement: ₹{getPaymentSettledAmount(payment).toFixed(2)}
                                </div>
                              )}
                              {Number(payment.adjustmentAmount || 0) > 0 && (
                                <div className={`text-xs mt-1 ${payment.isReversed ? "text-slate-400" : "text-amber-700"}`}>
                                  {String(payment.adjustmentType || "ADJUSTMENT").replace(/_/g, " ")}: ₹{Number(payment.adjustmentAmount || 0).toFixed(2)}
                                </div>
                              )}
                            </div>
                            <div className="text-right">
                              <span
                                className={`px-2 py-1 text-xs rounded-full ${
                                  payment.isReversed
                                    ? "bg-red-100 text-red-500 line-through"
                                    : payment.status === "posted"
                                    ? "bg-green-100 text-green-800"
                                    : "bg-yellow-100 text-yellow-800"
                                }`}
                              >
                                {payment.paymentMode || "bank_transfer"}
                              </span>
                              {payment.journalId && (
                                <button
                                  type="button"
                                  onClick={() => handleOpenJournal(payment.journalId)}
                                  className="text-xs text-blue-600 mt-1 font-semibold hover:text-blue-800 block ml-auto"
                                >
                                  Journal: {payment.paymentJournal?.number || payment.journalNumber || "View"}
                                </button>
                              )}
                              {!payment.isReversed && payment._id && (
                                <button
                                  type="button"
                                  disabled={reversingPaymentId === payment._id}
                                  onClick={() => handleReversePayment(payment)}
                                  className="inline-flex items-center gap-1 mt-1.5 px-2 py-0.5 rounded border border-red-200 bg-red-50 text-red-700 text-[11px] font-semibold hover:bg-red-100 disabled:opacity-50"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  {reversingPaymentId === payment._id ? "Reversing..." : "Reverse"}
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer / Action Buttons */}
        <div className="sticky bottom-0 bg-gray-50 border-t border-gray-200 p-4">
          <div className="flex justify-between">
            <button onClick={handleClose} disabled={loading} className="px-4 py-2 border border-gray-300 rounded-md hover:bg-gray-100 disabled:opacity-50">
              Cancel
            </button>

            <div className="space-x-3">
              <button
                onClick={handleSubmitPayment}
                disabled={submitDisabled}
                className="px-4 py-2 bg-green-600 text-white rounded-md hover:bg-green-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {loading ? (
                  <>
                    <Loader2 className="animate-spin h-4 w-4 inline mr-2" />
                    Processing...
                  </>
                ) : (
                  `Record Settlement (₹${paymentAmount.toFixed(2)})`
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
      <JournalDetailsModal
        open={journalModalOpen}
        onClose={() => setJournalModalOpen(false)}
        journal={selectedJournal}
      />
    </div>
  );
};

export default PaymentReceiptModal;
