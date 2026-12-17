import { useEffect, useMemo, useState } from "react";
import * as XLSX from "xlsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  BarChart3,
  Calendar,
  Check,
  CheckCircle2,
  Download,
  FilePlus2,
  Filter,
  Landmark,
  Link2,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Unlink,
  Upload,
  X,
} from "lucide-react";
import { toast } from "react-toastify";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../contexts/AuthContext";
import {
  autoMatchBankTransactionsApi,
  createEntryFromBankTransactionApi,
  createPaymentFromBankTransactionApi,
  deleteBankTransactionApi,
  getReconciliationOverviewApi,
  manualMatchApi,
  unmatchApi,
  uploadBankStatementApi,
} from "../apis/reconciliationApi";
import { getAccountsApi, isBankLikeLedger } from "../apis/accountApi";
import AccountSearchDropdown from "../components/AccountSearchDropdown";

const statusStyles = {
  MATCHED: "bg-emerald-100 text-emerald-700 border-emerald-200",
  PARTIAL: "bg-amber-100 text-amber-700 border-amber-200",
  UNMATCHED: "bg-rose-100 text-rose-700 border-rose-200",
  EXACT: "bg-emerald-50 text-emerald-700 border-emerald-200",
  POTENTIAL: "bg-blue-50 text-blue-700 border-blue-200",
};

const fmtCurrency = (value) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(value || 0));

const fmtDate = (value) =>
  value
    ? new Date(value).toLocaleDateString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      })
    : "—";

const getBookEntryDate = (payment) =>
  payment?.date ||
  payment?.paymentDate ||
  payment?.journalDate ||
  payment?.paymentDetails?.paymentDate ||
  payment?.paymentDetails?.date ||
  null;

const getBookEntryReference = (payment) =>
  payment?.paymentDetails?.invoice?.invoiceNo ||
  payment?.reference ||
  payment?.paymentDetails?.reference ||
  payment?.journalNumber ||
  payment?.journalLineId ||
  "Manual Entry";

const getBookEntryDescription = (payment) =>
  payment?.description ||
  payment?.paymentDetails?.notes ||
  payment?.paymentDetails?.invoice?.clientName ||
  payment?.paymentDetails?.invoice?.customerName ||
  "No description";

const getBookEntryTotalAmount = (payment) =>
  Number(
    payment?.totalAmount ??
      payment?.grossAmount ??
      payment?.paymentDetails?.amountPaid ??
      payment?.amount ??
      0,
  );

const getJournalLines = (payment) =>
  Array.isArray(payment?.journalLines) ? payment.journalLines : [];

const readWorkbookRows = async (file) => {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: "array", cellDates: true });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  return readBankStatementRows(sheet);
};

const excelEpoch = Date.UTC(1899, 11, 30);

const normalize = (value) =>
  String(value ?? "")
    .replace(/\uFEFF/g, "")
    .trim()
    .toLowerCase()
    .replace(/[\r\n_\-()/]+/g, " ")
    .replace(/\s+/g, " ");

const PLACEHOLDER_REFS = new Set(["", "-", "--", "NA", "N/A", "NIL", "NONE", "NULL"]);
const sanitizeRef = (value) => {
  const text = String(value ?? "").trim();
  return PLACEHOLDER_REFS.has(text.toUpperCase()) ? "" : text;
};

/**
 * Parses Indian DD/MM/YYYY [HH:mm:ss AM/PM], DD-MM-YYYY, ISO YYYY-MM-DD, and Excel date serials
 * WITHOUT misinterpreting DD/MM/YYYY as MM/DD/YYYY via native Date(text).
 */
const parseUploadedDate = (value) => {
  if (value == null || value === "") return null;

  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return new Date(excelEpoch + value * 24 * 60 * 60 * 1000).toISOString();
  }

  const text = String(value).trim();
  if (!text) return null;

  // 1. Check DD/MM/YYYY or DD-MM-YYYY (with optional time) FIRST
  const dmyMatch = text.match(
    /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i,
  );
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]);
    let year = Number(dmyMatch[3]);
    if (year < 100) year += 2000;

    let hour = Number(dmyMatch[4] || 0);
    const minute = Number(dmyMatch[5] || 0);
    const second = Number(dmyMatch[6] || 0);
    const meridiem = (dmyMatch[7] || "").toUpperCase();
    if (meridiem === "PM" && hour < 12) hour += 12;
    if (meridiem === "AM" && hour === 12) hour = 0;

    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const parsed = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
      if (
        !Number.isNaN(parsed.getTime()) &&
        parsed.getUTCFullYear() === year &&
        parsed.getUTCMonth() === month - 1 &&
        parsed.getUTCDate() === day
      ) {
        return parsed.toISOString();
      }
    }
  }

  // 2. ISO YYYY-MM-DD
  const isoMatch = text.match(/^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})(?:[T\s](.*))?$/);
  if (isoMatch) {
    const isoDate = new Date(text);
    if (!Number.isNaN(isoDate.getTime())) {
      return isoDate.toISOString();
    }
  }

  // 3. Fallback e.g. "06 Apr 2026"
  const directDate = new Date(text);
  if (!Number.isNaN(directDate.getTime())) {
    return directDate.toISOString();
  }

  return null;
};

const BANK_STATEMENT_FIELDS = [
  { key: "transactionDate", label: "Value / Txn Date" },
  { key: "postedDate", label: "Posted Date (Optional)" },
  { key: "description", label: "Particulars / Desc" },
  { key: "referenceNumber", label: "Txn ID / Ref / UTR" },
  { key: "chequeNo", label: "Cheque No (Optional)" },
  { key: "debitAmount", label: "Withdrawals (DR)" },
  { key: "creditAmount", label: "Deposits (CR)" },
  { key: "amount", label: "Transaction Amount" },
  { key: "direction", label: "Cr / Dr" },
  { key: "closingBalance", label: "Available Balance" },
];

const FIELD_ALIASES = {
  transactionDate: ["value date", "value date inr", "date", "transaction date", "txn date", "posting date"],
  postedDate: ["txn posted date", "posted date", "post date", "transaction posted date"],
  description: ["description", "particulars", "narration", "remarks", "transaction details", "details", "particulars details"],
  referenceNumber: ["transaction id", "txn id", "utr", "utr number", "ref no", "reference", "ref number", "reference number", "reference no"],
  chequeNo: ["chequeno", "cheque no", "chq no", "instrument no", "instrument number"],
  debitAmount: ["withdrawal", "withdrawals", "debit", "debit amount", "dr amount", "paid out", "withdrawal amount"],
  creditAmount: ["deposit", "deposits", "credit", "credit amount", "cr amount", "paid in", "deposit amount"],
  amount: ["transaction amount inr", "transaction amount", "amount", "amount inr", "value", "transaction value", "net amount", "debit credit amount"],
  direction: ["cr dr", "cr/dr", "dr cr", "type", "transaction type", "debit credit", "transaction mode", "credit debit", "direction"],
  closingBalance: ["available balance inr", "available balance", "closing balance", "running balance", "balance", "balance inr"],
};

const normalizeHeader = (value = "") => normalize(value);

const getDirection = (value) => {
  const normalized = normalize(value);
  if (/(credit|deposit|receipt|paid in|\bcr\b)/.test(normalized)) return "CREDIT";
  if (/(debit|withdrawal|payment|paid out|\bdr\b)/.test(normalized)) return "DEBIT";
  return "";
};

const getAmountDirection = (value, columnName = "") => {
  const valueDirection = getDirection(value);
  if (valueDirection) return valueDirection;
  return getDirection(columnName);
};

const detectColumnMapping = (columns = []) => {
  const normalizedColumns = columns.map((column) => ({ column, normalized: normalizeHeader(column) }));
  const mapping = {};

  Object.keys(FIELD_ALIASES).forEach((fieldKey) => {
    const aliases = FIELD_ALIASES[fieldKey] || [];
    for (const alias of aliases) {
      const exactMatch = normalizedColumns.find(({ normalized }) => normalized === normalizeHeader(alias));
      if (exactMatch) {
        mapping[fieldKey] = exactMatch.column;
        return;
      }
    }

    const containsMatches = normalizedColumns.flatMap(({ column, normalized }) =>
      aliases
        .map((alias) => normalizeHeader(alias))
        .filter((normalizedAlias) => normalizedAlias.length > 2 && normalized.includes(normalizedAlias))
        .map((normalizedAlias) => ({ column, specificity: normalizedAlias.length })),
    );
    const bestMatch = containsMatches.sort((left, right) => right.specificity - left.specificity)[0];
    if (bestMatch) mapping[fieldKey] = bestMatch.column;
  });

  return mapping;
};

const parseAmount = (value) => {
  if (value == null || value === "" || String(value).trim() === "-") return 0;
  if (typeof value === "number" && Number.isFinite(value)) return Math.abs(value);

  const text = String(value).trim();
  if (!text) return 0;

  const cleaned = text
    .replace(/[₹$€£,\s]/g, "")
    .replace(/[()]/g, "")
    .replace(/(?:CR|DR|CREDIT|DEBIT)$/i, "")
    .trim();

  const directValue = Number(cleaned);
  if (Number.isFinite(directValue)) return Math.abs(directValue);

  const numberMatch = text.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
  return numberMatch ? Math.abs(Number(numberMatch[0])) : 0;
};

const parseSignedBalance = (value) => {
  if (value == null || value === "" || String(value).trim() === "-") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;

  const text = String(value).trim();
  if (!text) return null;

  const isNegative = text.startsWith("-") || /\(.*\)/.test(text) || /\b(?:DR|DEBIT)\b/i.test(text);
  const cleaned = text
    .replace(/[₹$€£,\s]/g, "")
    .replace(/[()]/g, "")
    .replace(/(?:CR|DR|CREDIT|DEBIT)$/i, "")
    .trim();

  if (!cleaned) return null;
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed)) return null;
  return isNegative && parsed > 0 ? -parsed : parsed;
};

const readBankStatementRows = (sheet) => {
  const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "", raw: false });
  const headerIndex = matrix.slice(0, 25).findIndex((row) => {
    const columns = row.map(normalize).filter(Boolean);
    const hasDate = columns.some((column) =>
      [...FIELD_ALIASES.transactionDate, ...FIELD_ALIASES.postedDate].some(
        (alias) => column === normalize(alias) || column.includes(normalize(alias)),
      ),
    );
    const hasDescription = columns.some((column) =>
      FIELD_ALIASES.description.some((alias) => column === normalize(alias) || column.includes(normalize(alias))),
    );
    return hasDate && hasDescription;
  });

  if (headerIndex < 0) {
    return XLSX.utils.sheet_to_json(sheet, { defval: "", raw: false });
  }

  return XLSX.utils.sheet_to_json(sheet, { range: headerIndex, defval: "", raw: false });
};

const parseStatementRows = (rows = [], mapping = {}, selectedLedgerId = "", fileName = "") => {
  const referenceCounts = new Map();
  rows.forEach((row) => {
    const ref = sanitizeRef(row[mapping.referenceNumber]) || sanitizeRef(row[mapping.chequeNo]);
    const upper = ref.toUpperCase();
    if (upper) referenceCounts.set(upper, (referenceCounts.get(upper) || 0) + 1);
  });

  const nonEmptyRows = rows.filter((row) =>
    Object.values(row).some((v) => String(v ?? "").trim() !== ""),
  );
  const firstParsedDate = parseUploadedDate(nonEmptyRows[0]?.[mapping.transactionDate]) || parseUploadedDate(nonEmptyRows[0]?.[mapping.postedDate]);
  const lastRow = nonEmptyRows[nonEmptyRows.length - 1];
  const lastParsedDate = parseUploadedDate(lastRow?.[mapping.transactionDate]) || parseUploadedDate(lastRow?.[mapping.postedDate]);
  const isDescending =
    firstParsedDate && lastParsedDate
      ? new Date(firstParsedDate).getTime() > new Date(lastParsedDate).getTime()
      : false;

  return nonEmptyRows.map((row, index) => {
      const valueDate = parseUploadedDate(row[mapping.transactionDate]);
      const postedAt = parseUploadedDate(row[mapping.postedDate]);
      const transactionDate = valueDate || postedAt;

      let debitAmount = parseAmount(row[mapping.debitAmount]);
      let creditAmount = parseAmount(row[mapping.creditAmount]);
      const singleAmount = parseAmount(row[mapping.amount]);
      const directionFromCell = getDirection(row[mapping.direction]);
      const inferredDirection = getAmountDirection(row[mapping.amount], mapping.amount) || directionFromCell;

      if (!debitAmount && !creditAmount && singleAmount) {
        if (inferredDirection === "DEBIT") debitAmount = singleAmount;
        else if (inferredDirection === "CREDIT") creditAmount = singleAmount;
        else if (String(row[mapping.amount] ?? "").includes("-")) debitAmount = singleAmount;
        else creditAmount = singleAmount;
      }

      const closingBalance = parseSignedBalance(row[mapping.closingBalance]);
      const primaryRef = sanitizeRef(row[mapping.referenceNumber]);
      const chequeRef = sanitizeRef(row[mapping.chequeNo]);
      const referenceNumber = primaryRef || chequeRef;
      const description = String(row[mapping.description] || "").trim();
      const errors = [];
      const warnings = [];

      if (!transactionDate) errors.push("Invalid or missing date");
      if (!description) errors.push("Missing description");
      if (!debitAmount && !creditAmount && !singleAmount) errors.push("Withdrawal or deposit is required");
      if (debitAmount > 0 && creditAmount > 0) errors.push("Both withdrawal and deposit cannot be filled");
      if (!referenceNumber) warnings.push("Missing Txn ID / reference number");
      if (referenceNumber && referenceCounts.get(referenceNumber.toUpperCase()) > 1) {
        warnings.push("Duplicate reference in uploaded file");
      }

      const direction =
        creditAmount > 0
          ? "CREDIT"
          : debitAmount > 0
            ? "DEBIT"
            : inferredDirection || directionFromCell || "";
      const amount = direction === "CREDIT" ? creditAmount : direction === "DEBIT" ? debitAmount : singleAmount || 0;

      return {
        rowNumber: index + 2,
        statementOrder: isDescending ? nonEmptyRows.length - index : index + 1,
        originalRowData: row,
        transactionDate,
        valueDate: valueDate || transactionDate,
        postedAt: postedAt || transactionDate,
        description,
        referenceNumber,
        chequeNo: chequeRef,
        debitAmount: debitAmount || 0,
        creditAmount: creditAmount || 0,
        amount,
        direction,
        closingBalance,
        bankLedgerId: selectedLedgerId,
        fileName,
        errors,
        warnings,
        validationStatus: errors.length ? "ERROR" : warnings.length ? "WARNING" : "VALID",
      };
    });
};

const getAvailablePaymentAmount = (payment) => {
  return Math.max(
    0,
    Number(
      payment.unreconciledAmount ??
        payment.availableAmount ??
        payment.amount ??
        0,
    ),
  );
};

const getAvailableBankAmount = (bankTransaction) => {
  return Math.max(
    0,
    Number(bankTransaction.availableAmount ?? bankTransaction.amount ?? 0),
  );
};

const StatusPill = ({ value }) => (
  <span
    className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold ${statusStyles[value] || "bg-slate-100 text-slate-600 border-slate-200"}`}
  >
    {value.replace(/_/g, " ")}
  </span>
);

const operationToneStyles = {
  loading: {
    badge: "bg-blue-100 text-blue-700",
    panel: "border-blue-200 bg-blue-50",
  },
  success: {
    badge: "bg-emerald-100 text-emerald-700",
    panel: "border-emerald-200 bg-emerald-50",
  },
  info: {
    badge: "bg-amber-100 text-amber-700",
    panel: "border-amber-200 bg-amber-50",
  },
  error: {
    badge: "bg-rose-100 text-rose-700",
    panel: "border-rose-200 bg-rose-50",
  },
};

const OperationStatusModal = ({ state, onClose }) => {
  if (!state.open) return null;

  const tone = operationToneStyles[state.variant] || operationToneStyles.info;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/45 px-4">
      <div
        className={`w-full max-w-md rounded-3xl border p-6 shadow-2xl ${tone.panel}`}
      >
        <div className="flex items-start gap-4">
          <div
            className={`flex h-12 w-12 items-center justify-center rounded-2xl ${tone.badge}`}
          >
            {state.variant === "loading" ? (
              <RefreshCw size={22} className="animate-spin" />
            ) : state.variant === "success" ? (
              <CheckCircle2 size={22} />
            ) : state.variant === "error" ? (
              <AlertTriangle size={22} />
            ) : (
              <Landmark size={22} />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-black text-slate-900">{state.title}</p>
            <p className="mt-1 text-sm leading-6 text-slate-600">
              {state.message}
            </p>
            {state.details ? (
              <p className="mt-2 text-xs font-medium text-slate-500">
                {state.details}
              </p>
            ) : null}
          </div>
        </div>

        {state.variant !== "loading" ? (
          <div className="mt-5 flex justify-end">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white transition hover:bg-slate-800"
            >
              Close
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
};

export default function BankReconciliationPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const selectedCompany = JSON.parse(
    localStorage.getItem("selectedCompany") || "{}",
  );
  const companyId = selectedCompany?._id || user?.company?._id;
  const queryClient = useQueryClient();

  const [statusFilter, setStatusFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [selectedBankId, setSelectedBankId] = useState(null);
  const [allocationDrafts, setAllocationDrafts] = useState({});
  const [matchNote, setMatchNote] = useState("");
  const [activePanel, setActivePanel] = useState("bank");
  const [missingEntryMode, setMissingEntryMode] = useState("journal");
  const [entryForm, setEntryForm] = useState({
    offsetAccountId: "",
    amount: "",
    date: "",
    voucherType: "",
    reference: "",
    narration: "",
    partyName: "",
  });
  const [paymentForm, setPaymentForm] = useState({
    invoiceId: "",
    amountPaid: "",
    paymentDate: "",
    reference: "",
    notes: "",
  });
  const [selectedLedgerId, setSelectedLedgerId] = useState("");
  const [operationStatus, setOperationStatus] = useState({
    open: false,
    source: null,
    variant: "loading",
    title: "",
    message: "",
    details: "",
  });
  const [uploadPreview, setUploadPreview] = useState({
    open: false,
    fileName: "",
    rows: [],
    columns: [],
    mapping: {},
    parsedRows: [],
  });

  const queryKey = [
    "bank-reconciliation-v2",
    companyId,
    statusFilter,
    search,
    selectedLedgerId,
    startDate,
    endDate,
  ];
  const invalidate = () =>
    queryClient.invalidateQueries({
      queryKey: ["bank-reconciliation-v2", companyId],
    });

  const accountsQuery = useQuery({
    queryKey: ["accounts", companyId],
    queryFn: () => getAccountsApi(companyId),
    enabled: Boolean(companyId),
  });

  const allAccounts = accountsQuery.data?.data || [];
  const bankAccounts = allAccounts.filter(
    (acc) => acc.isActive !== false && isBankLikeLedger(acc),
  );
  const offsetAccounts = useMemo(
    () =>
      allAccounts.filter(
        (acc) => acc.isActive !== false && acc._id !== selectedLedgerId,
      ),
    [allAccounts, selectedLedgerId],
  );

  const overviewQuery = useQuery({
    queryKey,
    queryFn: () =>
      getReconciliationOverviewApi(companyId, {
        status: statusFilter,
        search,
        bankLedgerId: selectedLedgerId,
        ...(startDate ? { startDate } : {}),
        ...(endDate ? { endDate } : {}),
      }),
    enabled: Boolean(companyId && selectedLedgerId),
  });

  const uploadMutation = useMutation({
    mutationFn: uploadBankStatementApi,
    onMutate: () => {
      setOperationStatus({
        open: true,
        source: "upload",
        variant: "loading",
        title: "Uploading bank statement",
        message: "Your bank statement is being uploaded and validated.",
        details: "Please wait while bank rows are imported.",
      });
    },
    onSuccess: (response) => {
      invalidate();
      setActivePanel("bank");
      const importedCount =
        response?.data?.importedCount || response?.data?.count || 0;
      setOperationStatus({
        open: true,
        source: "upload",
        variant: "success",
        title: "Bank statement uploaded",
        message: response?.message || "Bank statement uploaded successfully.",
        details: importedCount
          ? `${importedCount} transaction row${importedCount === 1 ? "" : "s"} imported.`
          : "",
      });
      toast.success(
        response?.message || "Bank statement uploaded successfully",
      );
    },
    onError: (error) => {
      setOperationStatus({
        open: true,
        source: "upload",
        variant: "error",
        title: "Upload failed",
        message:
          error?.response?.data?.message ||
          error?.message ||
          "Bank statement upload failed.",
        details: "Check the file and try again.",
      });
    },
  });

  const autoMutation = useMutation({
    mutationFn: () => autoMatchBankTransactionsApi(companyId, selectedLedgerId),
    onSuccess: (response) => {
      invalidate();
      const exactCount =
        response?.data?.summary?.exactMatchCount ??
        response?.data?.exactMatches?.length ??
        0;
      const potentialCount =
        response?.data?.summary?.potentialMatchCount ??
        response?.data?.potentialMatches?.length ??
        0;
      const noMatches =
        response?.data?.noMatches ?? (exactCount === 0 && potentialCount === 0);

      setOperationStatus({
        open: true,
        source: "auto",
        variant: noMatches ? "info" : "success",
        title: noMatches ? "No matches found" : "Auto reconciliation completed",
        message: noMatches
          ? response?.message ||
            "No matching transactions were found for the selected account."
          : response?.message || "Auto reconciliation completed successfully.",
        details: noMatches
          ? "No exact or potential matches were identified. Review the imported bank rows and book entries, then reconcile manually if needed."
          : `Exact matches: ${exactCount} • Potential matches: ${potentialCount}`,
      });

      if (noMatches) {
        toast.info(response?.message || "No matching transactions found");
        return;
      }

      toast.success(
        `Auto reconciliation completed. Exact: ${exactCount}, Potential: ${potentialCount}`,
      );
    },
    onMutate: () => {
      setOperationStatus({
        open: true,
        source: "auto",
        variant: "loading",
        title: "Auto reconciliation in progress",
        message: "Matching bank statement rows with book entries.",
        details: "This may take a few seconds.",
      });
    },
    onError: (error) => {
      setOperationStatus({
        open: true,
        source: "auto",
        variant: "error",
        title: "Auto reconciliation failed",
        message:
          error?.response?.data?.message ||
          error?.message ||
          "Auto reconciliation could not be completed.",
        details:
          "Try again after reviewing the selected ledger and imported statement rows.",
      });
    },
  });

  const manualMutation = useMutation({
    mutationFn: manualMatchApi,
    onSuccess: () => {
      invalidate();
      setAllocationDrafts({});
      setMatchNote("");
      toast.success("Reconciliation saved");
    },
  });

  const unlinkMutation = useMutation({
    mutationFn: unmatchApi,
    onSuccess: () => {
      invalidate();
      toast.success("Link removed");
    },
  });

  const createPaymentMutation = useMutation({
    mutationFn: createPaymentFromBankTransactionApi,
    onSuccess: () => {
      invalidate();
      setPaymentForm({
        invoiceId: "",
        amountPaid: "",
        paymentDate: "",
        reference: "",
        notes: "",
      });
      toast.success("Payment created and linked");
    },
    onError: (error) => {
      toast.error(error?.response?.data?.message || error?.message || "Failed to create payment");
    },
  });

  const createEntryMutation = useMutation({
    mutationFn: createEntryFromBankTransactionApi,
    onSuccess: () => {
      invalidate();
      setEntryForm({
        offsetAccountId: "",
        amount: "",
        date: "",
        voucherType: "",
        reference: "",
        narration: "",
        partyName: "",
      });
      toast.success("Journal entry created and reconciled");
    },
    onError: (error) => {
      toast.error(error?.response?.data?.message || error?.message || "Failed to create entry");
    },
  });

  const deleteBankRowMutation = useMutation({
    mutationFn: (bankTxId) => deleteBankTransactionApi(companyId, bankTxId),
    onSuccess: (_, deletedId) => {
      invalidate();
      if (selectedBankId === deletedId) setSelectedBankId(null);
      toast.success("Bank statement row deleted");
    },
    onError: (error) => {
      toast.error(error?.response?.data?.message || error?.message || "Could not delete bank row");
    },
  });

  const rawData = overviewQuery.data?.data || {};
  const overviewError =
    overviewQuery.error?.response?.data?.message ||
    overviewQuery.error?.message ||
    "";
  const bankTransactions = useMemo(
    () => rawData.bankTransactions || [],
    [rawData.bankTransactions],
  );
  const payments = useMemo(() => rawData.payments || [], [rawData.payments]);
  const openInvoices = rawData.openInvoices || [];
  const brs = rawData.brs || {};
  const selectedLedger = useMemo(
    () => bankAccounts.find((item) => item._id === selectedLedgerId) || null,
    [bankAccounts, selectedLedgerId],
  );

  const selectedBank = useMemo(
    () => bankTransactions.find((item) => item._id === selectedBankId) || null,
    [bankTransactions, selectedBankId],
  );

  useEffect(() => {
    if (!selectedLedgerId) {
      setOperationStatus((current) =>
        current.source === "ledger"
          ? { ...current, open: false, source: null }
          : current,
      );
      return;
    }

    if (overviewQuery.isFetching) {
      setOperationStatus((current) => {
        if (current.open && current.source && current.source !== "ledger") {
          return current;
        }

        return {
          open: true,
          source: "ledger",
          variant: "loading",
          title: "Loading ledger data",
          message:
            "Fetching bank transactions and book entries for the selected ledger.",
          details: "Book Entries will appear once the ledger data is ready.",
        };
      });
      return;
    }

    setOperationStatus((current) =>
      current.source === "ledger"
        ? { ...current, open: false, source: null }
        : current,
    );
  }, [overviewQuery.isFetching, selectedLedgerId]);

  useEffect(() => {
    if (!operationStatus.open || operationStatus.variant === "loading")
      return undefined;

    const timer = window.setTimeout(() => {
      setOperationStatus((current) => ({
        ...current,
        open: false,
        source: null,
      }));
    }, 2600);

    return () => window.clearTimeout(timer);
  }, [operationStatus.open, operationStatus.variant]);

  useEffect(() => {
    setSelectedBankId(null);
    setAllocationDrafts({});
    setMatchNote("");
  }, [selectedLedgerId]);

  const filteredPayments = useMemo(() => {
    if (!selectedBank) return payments;
    const bankType = String(selectedBank.type || selectedBank.direction || "").toUpperCase();
    const expectedLedgerDir = bankType === "CREDIT" ? "DEBIT" : bankType === "DEBIT" ? "CREDIT" : null;
    return payments
      .filter(
        (payment) =>
          payment.reconciliationStatus !== "MATCHED" ||
          (payment.matchedBankTransactionIds || []).includes(selectedBank._id),
      )
      .sort((a, b) => {
        const aCompat = expectedLedgerDir && String(a.transactionType || "").toUpperCase() === expectedLedgerDir ? 1 : 0;
        const bCompat = expectedLedgerDir && String(b.transactionType || "").toUpperCase() === expectedLedgerDir ? 1 : 0;
        return bCompat - aCompat;
      });
  }, [payments, selectedBank]);

  const selectedAllocations = useMemo(
    () =>
      Object.entries(allocationDrafts).filter(
        ([, amount]) => Number(amount) > 0,
      ),
    [allocationDrafts],
  );

  const totalDraftAllocation = useMemo(
    () =>
      selectedAllocations.reduce(
        (sum, [, amount]) => sum + Number(amount || 0),
        0,
      ),
    [selectedAllocations],
  );

  const availableSelectedBankAmount = selectedBank
    ? getAvailableBankAmount(selectedBank)
    : 0;
  const balanceSummary = useMemo(() => {
    if (rawData.summaryStats) {
      return {
        matchedBalance: Number(rawData.summaryStats.matchedBalance || 0),
        unmatchedBalance: Number(rawData.summaryStats.unmatchedBalance || 0),
        unmatchedItems: Number(rawData.summaryStats.unmatchedItems || 0),
      };
    }

    const bankMatchedBalance = bankTransactions.reduce((sum, transaction) => {
      const amount = Number(transaction.amount || 0);
      const allocatedAmount = Number(transaction.allocatedAmount || 0);
      if (allocatedAmount > 0) return sum + Math.min(Math.abs(amount), Math.abs(allocatedAmount));
      return transaction.reconciliationStatus === "MATCHED" ? sum + Math.abs(amount) : sum;
    }, 0);

    const unmatchedBankBalance = bankTransactions.reduce(
      (sum, transaction) => sum + getAvailableBankAmount(transaction),
      0,
    );
    const unmatchedBookBalance = payments.reduce(
      (sum, payment) => sum + getAvailablePaymentAmount(payment),
      0,
    );

    return {
      matchedBalance: bankMatchedBalance,
      unmatchedBalance: unmatchedBankBalance + unmatchedBookBalance,
      unmatchedItems:
        (rawData.paymentSummary?.unmatched || 0) +
        (rawData.bankSummary?.unmatched || 0),
    };
  }, [
    rawData.summaryStats,
    bankTransactions,
    payments,
    rawData.bankSummary?.unmatched,
    rawData.paymentSummary?.unmatched,
  ]);
  const previewSummary = useMemo(() => {
    const rows = uploadPreview.parsedRows || [];
    const refs = new Map();
    rows.forEach((row) => {
      const ref = String(row.referenceNumber || "").trim().toUpperCase();
      if (ref) refs.set(ref, (refs.get(ref) || 0) + 1);
    });
    return {
      totalRows: rows.length,
      totalDebit: rows.reduce((sum, row) => sum + Number(row.debitAmount || 0), 0),
      totalCredit: rows.reduce((sum, row) => sum + Number(row.creditAmount || 0), 0),
      invalidRows: rows.filter((row) => row.errors.length).length,
      warningRows: rows.filter((row) => !row.errors.length && row.warnings.length).length,
      duplicateReferences: [...refs.values()].filter((count) => count > 1).length,
    };
  }, [uploadPreview.parsedRows]);

  const handleFileUpload = async (event) => {
    const file = event.target.files?.[0];
    if (!file || !companyId) return;
    if (!selectedLedgerId) {
      toast.error("Please select a bank account first");
      return;
    }

    try {
      const rows = await readWorkbookRows(file);
      if (!rows.length) {
        throw new Error(
          "The selected file does not contain any transaction rows",
        );
      }

      const columns = Object.keys(rows[0] || {});
      const mapping = detectColumnMapping(columns);
      setUploadPreview({
        open: true,
        fileName: file.name,
        rows,
        columns,
        mapping,
        parsedRows: parseStatementRows(rows, mapping, selectedLedgerId, file.name),
      });
    } catch (error) {
      setOperationStatus({
        open: true,
        source: "upload",
        variant: "error",
        title: "Upload failed",
        message:
          error?.response?.data?.message || error.message || "Upload failed",
        details: "Use a valid bank statement file and try again.",
      });
      toast.error(
        error?.response?.data?.message || error.message || "Upload failed",
      );
    } finally {
      event.target.value = "";
    }
  };

  const updatePreviewMapping = (fieldKey, columnName) => {
    setUploadPreview((current) => {
      const mapping = { ...current.mapping, [fieldKey]: columnName };
      return {
        ...current,
        mapping,
        parsedRows: parseStatementRows(current.rows, mapping, selectedLedgerId, current.fileName),
      };
    });
  };

  const closeUploadPreview = () => {
    setUploadPreview({
      open: false,
      fileName: "",
      rows: [],
      columns: [],
      mapping: {},
      parsedRows: [],
    });
  };

  const confirmUploadImport = async () => {
    const invalidCount = uploadPreview.parsedRows.filter((row) => row.errors.length).length;
    if (invalidCount > 0) {
      toast.error("Fix invalid rows or column mapping before import");
      return;
    }

    const transactions = uploadPreview.parsedRows.map((row) => ({
      transactionDate: row.transactionDate,
      valueDate: row.valueDate,
      postedAt: row.postedAt,
      statementOrder: row.statementOrder,
      description: row.description,
      referenceNumber: row.referenceNumber,
      chequeNo: row.chequeNo,
      reference: row.referenceNumber,
      debitAmount: row.debitAmount,
      creditAmount: row.creditAmount,
      amount: row.amount,
      direction: row.direction,
      type: row.direction,
      closingBalance: row.closingBalance,
      balance: row.closingBalance,
      originalRowData: row.originalRowData,
      fileName: row.fileName,
      bankLedgerId: selectedLedgerId,
    }));

    await uploadMutation.mutateAsync({ companyId, transactions });
    closeUploadPreview();
  };

  const handleDownloadTemplate = () => {
    const rows = [
      {
        Date: "06-05-2026",
        Particulars: "NEFT CR CYIENT LIMITED INV9297",
        "Instrument No": "UTR123456789",
        "Transaction Amount (INR)": 5900,
        "Cr/Dr": "CR",
        Balance: 125000.5,
      },
      {
        Date: "07-05-2026",
        Particulars: "BANK CHARGES",
        "Instrument No": "CHG998877",
        "Transaction Amount (INR)": 2500,
        "Cr/Dr": "DR",
        Balance: 122500.5,
      },
    ];
    const worksheet = XLSX.utils.json_to_sheet(rows, {
      header: [
        "Date",
        "Particulars",
        "Instrument No",
        "Transaction Amount (INR)",
        "Cr/Dr",
        "Balance",
      ],
    });
    worksheet["!cols"] = [
      { wch: 14 },
      { wch: 36 },
      { wch: 18 },
      { wch: 18 },
      { wch: 10 },
      { wch: 14 },
    ];
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Bank Statement");
    XLSX.writeFile(workbook, "bank-reconciliation-upload-template.xlsx");
  };

  const toggleDraft = (payment, value) => {
    setAllocationDrafts((current) => ({
      ...current,
      [payment._id]: value,
    }));
  };

  const addSuggestedAllocation = (payment) => {
    if (!selectedBank) return;
    const suggested = Math.min(
      getAvailablePaymentAmount(payment),
      getAvailableBankAmount(selectedBank) - totalDraftAllocation,
    );
    if (suggested <= 0) return;
    toggleDraft(payment, suggested.toFixed(2));
  };

  const submitManualMatch = () => {
    if (!selectedBank) {
      toast.error("Select a bank transaction first");
      return;
    }

    if (!selectedAllocations.length) {
      toast.error("Add at least one payment allocation");
      return;
    }

    if (totalDraftAllocation - availableSelectedBankAmount > 0.001) {
      toast.error("Allocation exceeds available bank amount");
      return;
    }

    manualMutation.mutate({
      companyId,
      bankTransactionId: selectedBank._id,
      note: matchNote,
      matches: selectedAllocations.map(([paymentId, amount]) => ({
        paymentId,
        allocatedAmount: Number(amount),
      })),
    });
  };

  const selectedSuggestions = selectedBank?.matchSuggestions || [];

  const createPaymentFromBank = () => {
    if (!selectedBank) {
      toast.error("Select a bank transaction first");
      return;
    }
    if (!paymentForm.invoiceId) {
      toast.error("Choose an invoice");
      return;
    }

    createPaymentMutation.mutate({
      companyId,
      bankTransactionId: selectedBank._id,
      invoiceId: paymentForm.invoiceId,
      bankLedgerId: selectedLedgerId,
      paymentData: {
        amountPaid: Number(
          paymentForm.amountPaid || availableSelectedBankAmount || 0,
        ),
        paymentDate: paymentForm.paymentDate || selectedBank.transactionDate,
        paymentMode: "BANK_TRANSFER",
        reference: paymentForm.reference || selectedBank.reference,
        notes: paymentForm.notes || selectedBank.description,
      },
    });
  };

  const createEntryFromBank = () => {
    if (!selectedBank) {
      toast.error("Select a bank transaction first");
      return;
    }
    if (!entryForm.offsetAccountId) {
      toast.error("Choose an expense, income, party, or contra account");
      return;
    }
    createEntryMutation.mutate({
      companyId,
      bankTransactionId: selectedBank._id,
      bankLedgerId: selectedLedgerId,
      offsetAccountId: entryForm.offsetAccountId,
      amount: Number(entryForm.amount || availableSelectedBankAmount || 0),
      date: entryForm.date || selectedBank.transactionDate,
      voucherType: entryForm.voucherType || undefined,
      reference: entryForm.reference || selectedBank.reference,
      narration: entryForm.narration || selectedBank.description,
      partyName: entryForm.partyName || "",
    });
  };

  return (
    <div className="mx-auto w-full max-w-[1900px] space-y-6 px-4 pb-6 xl:px-6 2xl:px-8">
      <OperationStatusModal
        state={operationStatus}
        onClose={() =>
          setOperationStatus((current) => ({
            ...current,
            open: false,
            source: null,
          }))
        }
      />

      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
          <div>
            <p className="text-[10px] font-black uppercase tracking-[0.3em] text-slate-400">
              Tally Style BRS
            </p>
            <h1 className="mt-1 text-3xl font-bold text-slate-900">
              Bank Reconciliation
            </h1>
            <div className="mt-4 w-full max-w-xl">
              <label className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Select Bank Account
              </label>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <div className="flex-1">
                  <AccountSearchDropdown
                    value={selectedLedgerId}
                    onChange={setSelectedLedgerId}
                    options={bankAccounts}
                    placeholder="Choose bank ledger..."
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedLedgerId("")}
                  disabled={!selectedLedgerId}
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 px-3 py-2.5 text-sm font-semibold text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <X size={14} />
                  Clear
                </button>
              </div>
            </div>
            <div className="mt-3 min-h-6">
              {selectedLedger ? (
                <div className="inline-flex items-center gap-2 rounded-full border border-blue-200 bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-700">
                  <span>{selectedLedger.name}</span>
                  <span className="text-blue-400">•</span>
                  <span>{selectedLedger.groupName || "BANK"}</span>
                </div>
              ) : (
                <p className="text-xs text-slate-400">
                  No bank ledger selected
                </p>
              )}
            </div>

            <p className="mt-4 max-w-3xl text-sm text-slate-500">
              Match bank statement lines with posted payments, suggest exact and
              timing matches, allow partial allocation, and create missing
              payments without changing journals during reconciliation.
            </p>
          </div>
          <div className="flex w-full flex-wrap gap-2 rounded-2xl border border-slate-200 bg-slate-50 p-2 shadow-inner xl:w-auto xl:max-w-[620px] xl:justify-end">
            <button
              onClick={() =>
                navigate("/accounting/bank-reconciliation/report", {
                  state: { selectedLedgerId },
                })
              }
              disabled={!selectedLedgerId}
              className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 shadow-sm transition hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
              title="View monthly reconciliation analysis report"
            >
              <BarChart3 size={15} />
              Monthly Report
            </button>

            <label
              className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold text-white shadow-sm transition ${
                selectedLedgerId
                  ? "cursor-pointer bg-slate-900 hover:bg-slate-800"
                  : "cursor-not-allowed bg-slate-400 opacity-70"
              }`}
            >
              <Upload size={15} /> Import Bank Statement
              <input
                type="file"
                accept=".csv,.xlsx,.xls"
                className="hidden"
                disabled={!selectedLedgerId}
                onChange={handleFileUpload}
              />
            </label>

            <button
              type="button"
              onClick={handleDownloadTemplate}
              className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 shadow-sm transition hover:border-emerald-200 hover:bg-emerald-50 hover:text-emerald-700"
            >
              <Download size={15} />
              Download Excel Format
            </button>

            <button
              onClick={() => autoMutation.mutate()}
              disabled={autoMutation.isPending || !selectedLedgerId}
              className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-blue-300 disabled:opacity-70"
            >
              {autoMutation.isPending ? (
                <RefreshCw size={15} className="animate-spin" />
              ) : (
                <Sparkles size={15} />
              )}
              <span>
                {autoMutation.isPending ? "Reconciling..." : "Auto Reconcile"}
              </span>
            </button>
          </div>
        </div>

        {overviewQuery.isError && (
          <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            Failed to load bank reconciliation data:{" "}
            {overviewError || "Unknown error"}
          </div>
        )}

        {!selectedLedgerId && (
          <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            Select a bank ledger first to load bank statement rows and book
            entries.
          </div>
        )}

        <div className="mt-4 flex flex-col gap-3 border-t border-slate-100 pt-4 xl:flex-row xl:items-center">
          <div className="relative flex-1">
            <Search
              size={14}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
            />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search by reference, UTR, employee, or narration..."
              className="w-full rounded-xl border border-slate-200 px-9 py-2.5 text-sm outline-none transition focus:border-blue-300"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs">
              <Calendar size={13} className="text-slate-400" />
              <span className="font-semibold text-slate-500">From</span>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="bg-transparent text-xs font-medium text-slate-800 outline-none"
              />
            </div>
            <div className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs">
              <Calendar size={13} className="text-slate-400" />
              <span className="font-semibold text-slate-500">To</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="bg-transparent text-xs font-medium text-slate-800 outline-none"
              />
            </div>
            {(startDate || endDate) && (
              <button
                type="button"
                onClick={() => {
                  setStartDate("");
                  setEndDate("");
                }}
                className="rounded-xl border border-slate-200 px-2.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100"
              >
                Clear Dates
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {["ALL", "UNMATCHED", "PARTIAL", "MATCHED"].map((item) => (
              <button
                key={item}
                onClick={() => setStatusFilter(item)}
                className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                  statusFilter === item
                    ? "border-blue-600 bg-blue-600 text-white"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                <Filter size={12} />
                {item.replace(/_/g, " ")}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <p className="text-xs font-semibold text-slate-500">
            {brs.statementClosingBalance != null ? "Statement Closing Balance" : "Reconciled Bank Balance"}
          </p>
          <p className="mt-2 text-2xl font-black text-slate-900">
            {fmtCurrency(brs.bankBalance || 0)}
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <p className="text-xs font-semibold text-slate-500">Book Balance</p>
          <p className="mt-2 text-2xl font-black text-slate-900">
            {fmtCurrency(brs.bookBalance || 0)}
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <p className="text-xs font-semibold text-slate-500">Unreconciled Variance</p>
          <p className={`mt-2 text-2xl font-black ${Math.abs(brs.unexplainedVariance || 0) < 0.01 ? "text-emerald-700" : "text-amber-700"}`}>
            {fmtCurrency(Math.abs(brs.statementClosingBalance != null ? (brs.unexplainedVariance || 0) : (brs.difference || 0)))}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            Timing diff: {fmtCurrency(brs.timingDifference || 0)}
          </p>
        </div>
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-6 shadow-sm">
          <p className="text-xs font-semibold text-emerald-700">
            Matched Balance
          </p>
          <p className="mt-2 text-2xl font-black text-emerald-900">
            {fmtCurrency(balanceSummary.matchedBalance)}
          </p>
        </div>
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 shadow-sm">
          <p className="text-xs font-semibold text-rose-700">
            Unmatched Balance
          </p>
          <p className="mt-2 text-2xl font-black text-rose-900">
            {fmtCurrency(balanceSummary.unmatchedBalance)}
          </p>
          <p className="mt-1 text-[11px] font-semibold text-rose-600">
            {balanceSummary.unmatchedItems} unmatched items
          </p>
        </div>
      </div>

      <div className="xl:hidden flex flex-wrap gap-2">
        {[
          { key: "bank", label: "Bank Transactions" },
          { key: "payments", label: "Book Payments" },
          { key: "actions", label: "Match Panel" },
        ].map((item) => (
          <button
            key={item.key}
            onClick={() => setActivePanel(item.key)}
            className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
              activePanel === item.key
                ? "border-blue-600 bg-blue-600 text-white"
                : "border-slate-200 bg-white text-slate-700"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1.55fr)_minmax(300px,0.72fr)]">
        <section
          className={`rounded-2xl border border-slate-200 bg-white shadow-sm max-w-full ${activePanel !== "bank" ? "hidden xl:block" : ""}`}
        >
          <div className="border-b border-slate-100 px-4 py-3">
            <h2 className="text-base font-bold text-slate-800">
              Bank Transactions
            </h2>
            <p className="text-xs text-slate-400">
              Uploaded bank statement rows for the selected ledger
            </p>
          </div>
          <div className="max-h-[760px] overflow-x-auto overflow-y-auto max-w-full">
            <table className="min-w-[640px] divide-y divide-slate-100 text-[12px]">
              <thead className="sticky top-0 bg-slate-50">
                <tr>
                  {["Date", "Amount", "Reference", "Type", "Status"].map(
                    (label) => (
                      <th
                        key={label}
                        className="px-3 py-2.5 text-left text-[11px] font-semibold text-slate-500"
                      >
                        {label}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50">
                {bankTransactions.map((bankTransaction) => {
                  const isCredit = String(bankTransaction.type || "").toUpperCase() === "CREDIT";
                  const avail = getAvailableBankAmount(bankTransaction);
                  return (
                    <tr
                      key={bankTransaction._id}
                      onClick={() => {
                        const nextSelected = bankTransaction._id === selectedBankId ? null : bankTransaction._id;
                        setSelectedBankId(nextSelected);
                        setAllocationDrafts({});
                        setMatchNote("");
                        const txDate = bankTransaction.transactionDate?.slice?.(0, 10) || "";
                        const txAvail = getAvailableBankAmount(bankTransaction);
                        setPaymentForm((current) => ({
                          ...current,
                          amountPaid: txAvail ? String(txAvail) : "",
                          paymentDate: txDate,
                          reference: bankTransaction.reference || "",
                          notes: bankTransaction.description || "",
                        }));
                        setEntryForm((current) => ({
                          ...current,
                          amount: txAvail ? String(txAvail) : "",
                          date: txDate,
                          reference: bankTransaction.reference || "",
                          narration: bankTransaction.description || "",
                        }));
                        if (String(bankTransaction.type || "").toUpperCase() === "DEBIT") {
                          setMissingEntryMode("journal");
                        }
                      }}
                      className={`cursor-pointer transition ${
                        selectedBankId === bankTransaction._id
                          ? "bg-blue-50"
                          : "hover:bg-slate-50"
                      }`}
                    >
                      <td className="px-3 py-2.5 text-slate-600 whitespace-nowrap">
                        {fmtDate(bankTransaction.transactionDate)}
                      </td>
                      <td className="px-3 py-2.5 font-black text-slate-900 whitespace-nowrap">
                        <div>{fmtCurrency(bankTransaction.amount)}</div>
                        {bankTransaction.reconciliationStatus === "PARTIAL" && (
                          <div className="text-[10px] font-semibold text-amber-700">
                            Free: {fmtCurrency(avail)}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-slate-600 max-w-[210px]">
                        <div className="truncate font-semibold text-slate-800">
                          {bankTransaction.reference || "—"}
                        </div>
                        {bankTransaction.description ? (
                          <div className="truncate text-[10px] text-slate-400" title={bankTransaction.description}>
                            {bankTransaction.description}
                          </div>
                        ) : null}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            isCredit
                              ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                              : "bg-rose-50 text-rose-700 border border-rose-200"
                          }`}
                        >
                          {isCredit ? "CR (In)" : "DR (Out)"}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1">
                          <StatusPill
                            value={bankTransaction.reconciliationStatus}
                          />
                          {(bankTransaction.matchSuggestions || []).some(
                            (item) => item.matchType === "POTENTIAL" || item.matchType === "PARTIAL",
                          ) && <StatusPill value="POTENTIAL" />}
                          {bankTransaction.reconciliationStatus === "UNMATCHED" && (
                            <button
                              type="button"
                              title="Delete unmatched bank row"
                              onClick={(e) => {
                                e.stopPropagation();
                                deleteBankRowMutation.mutate(bankTransaction._id);
                              }}
                              className="ml-1 rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                            >
                              <Trash2 size={12} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {!bankTransactions.length && (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-3 py-8 text-center text-slate-400"
                    >
                      No bank transactions found
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section
          className={`rounded-2xl border border-slate-200 bg-white shadow-sm max-w-full ${activePanel !== "payments" ? "hidden xl:block" : ""}`}
        >
          <div className="border-b border-slate-100 px-4 py-3">
            <h2 className="text-base font-bold text-slate-800">Book Entries</h2>
            <p className="text-xs text-slate-400">
              Selected bank ledger lines from posted journal entries
            </p>
          </div>
          <div className="max-h-[760px] overflow-x-auto overflow-y-auto max-w-full">
            <table className="min-w-[920px] divide-y divide-slate-100 text-[12px]">
              <thead className="sticky top-0 bg-slate-50">
                <tr>
                  {[
                    "Entry/Ref",
                    "Date",
                    "Bank Ledger Line",
                    "Unreconciled",
                    "Total",
                    "Status",
                    "Allocate",
                  ].map((label) => (
                    <th
                      key={label}
                      className="px-3 py-2.5 text-left text-[11px] font-semibold text-slate-500"
                    >
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50">
                {filteredPayments.map((payment) => {
                  const suggestion = selectedSuggestions.find(
                    (item) => item.paymentId === payment._id,
                  );
                  const allocatedValue = allocationDrafts[payment._id] || "";
                  const freeAmount = getAvailablePaymentAmount(payment);
                  const bookEntryDate = getBookEntryDate(payment);
                  const bookEntryReference = getBookEntryReference(payment);
                  const bookEntryDescription = getBookEntryDescription(payment);
                  const bookEntryTotalAmount = getBookEntryTotalAmount(payment);
                  const journalLines = getJournalLines(payment).filter(
                    (line) => line.isBankLedgerLine,
                  );

                  return (
                    <tr key={payment._id} className="hover:bg-slate-50">
                      <td className="px-3 py-2.5 min-w-[150px]">
                        <div className="font-bold text-slate-800">
                          {bookEntryReference}
                        </div>
                        <div className="text-[11px] text-slate-500 line-clamp-2">
                          {bookEntryDescription}
                        </div>
                        {payment.journalNumber && (
                          <div className="mt-1 text-[11px] font-medium text-slate-400">
                            {payment.journalNumber}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-slate-600 whitespace-nowrap">
                        {fmtDate(bookEntryDate)}
                      </td>
                      <td className="px-3 py-2.5 min-w-[260px]">
                        <div className="space-y-1.5">
                          {journalLines.length ? (
                            journalLines.map((line) => (
                              <div
                                key={line._id}
                                className="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-2"
                              >
                                <div className="flex items-start justify-between gap-3">
                                  <div>
                                    <div className="text-[11px] font-semibold text-slate-800">
                                      {line.accountName || selectedLedger?.name || "Bank Ledger"}
                                    </div>
                                    {line.description ? (
                                      <div className="mt-1 text-[10px] text-slate-500 line-clamp-2">
                                        {line.description}
                                      </div>
                                    ) : null}
                                  </div>
                                  <div className="text-right text-[10px] font-semibold text-slate-700 whitespace-nowrap">
                                    {Number(line.debitAmount || 0) > 0 ? (
                                      <div>
                                        Dr {fmtCurrency(line.debitAmount)}
                                      </div>
                                    ) : null}
                                    {Number(line.creditAmount || 0) > 0 ? (
                                      <div>
                                        Cr {fmtCurrency(line.creditAmount)}
                                      </div>
                                    ) : null}
                                  </div>
                                </div>
                              </div>
                            ))
                          ) : (
                            <span className="text-xs text-slate-400">
                              No bank ledger line found
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 font-black text-slate-900 whitespace-nowrap">
                        {fmtCurrency(
                          payment.unreconciledAmount ?? payment.amount,
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-slate-600 whitespace-nowrap">
                        {fmtCurrency(bookEntryTotalAmount)}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-col gap-1">
                          <StatusPill value={payment.reconciliationStatus} />
                          {suggestion && (
                            <StatusPill value={suggestion.matchType} />
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-2">
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={allocatedValue}
                            onChange={(event) =>
                              toggleDraft(payment, event.target.value)
                            }
                            className="w-20 rounded-lg border border-slate-200 px-2 py-1.5 text-[11px] outline-none focus:border-blue-300"
                          />
                          <button
                            onClick={() => addSuggestedAllocation(payment)}
                            disabled={!selectedBank || freeAmount <= 0}
                            className="rounded-lg border border-slate-200 px-2 py-1.5 text-[11px] font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                          >
                            Add
                          </button>
                          {(payment.reconciliationAllocations || []).map(
                            (allocation) => (
                              <button
                                key={`${payment._id}-${allocation.bankTransactionId}`}
                                onClick={() =>
                                  unlinkMutation.mutate({
                                    companyId,
                                    paymentId: payment._id,
                                    bankTransactionId:
                                      allocation.bankTransactionId,
                                  })
                                }
                                className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-600"
                              >
                                <Unlink size={12} />
                              </button>
                            ),
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {!filteredPayments.length && (
                  <tr>
                    <td
                      colSpan={8}
                      className="px-3 py-8 text-center text-slate-400"
                    >
                      {selectedLedgerId
                        ? "No book entries available for this bank ledger"
                        : "Select a bank ledger to view book entries"}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section
          className={`space-y-5 ${activePanel !== "actions" ? "hidden xl:block" : ""}`}
        >
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-800">
                Manual Reconcile
              </h2>
              <Link2 size={16} className="text-blue-600" />
            </div>

            {!selectedBank ? (
              <p className="mt-4 text-sm text-slate-500">
                Select a bank transaction to allocate payments.
              </p>
            ) : (
              <div className="mt-4 space-y-4">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-slate-500">
                      Selected Bank Row
                    </p>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        String(selectedBank.type || "").toUpperCase() === "CREDIT"
                          ? "bg-emerald-100 text-emerald-700"
                          : "bg-rose-100 text-rose-700"
                      }`}
                    >
                      {String(selectedBank.type || "").toUpperCase() === "CREDIT"
                        ? "Deposit (CR)"
                        : "Withdrawal (DR)"}
                    </span>
                  </div>
                  <p className="mt-1 font-bold text-slate-900">
                    {selectedBank.reference || "No reference"}
                  </p>
                  {selectedBank.description ? (
                    <p className="mt-1 text-[11px] leading-4 text-slate-600 break-words">
                      {selectedBank.description}
                    </p>
                  ) : null}
                  <p className="mt-1 text-xs text-slate-500">
                    {fmtDate(selectedBank.transactionDate)}
                  </p>
                  <p className="mt-2 text-base font-black text-slate-900">
                    {fmtCurrency(selectedBank.amount)}
                  </p>
                  <p className="text-xs text-slate-500">
                    Available: {fmtCurrency(availableSelectedBankAmount)}
                  </p>
                  {(selectedBank.reconciliationAllocations || []).length > 0 && (
                    <div className="mt-3 space-y-1.5 border-t border-slate-200 pt-2.5">
                      <p className="text-[11px] font-bold text-emerald-700">
                        Matched Book Entries ({selectedBank.reconciliationAllocations.length})
                      </p>
                      {selectedBank.reconciliationAllocations.map((alloc) => (
                        <div
                          key={alloc._id || `${alloc.bankTransactionId}-${alloc.bankLedgerTransactionId}`}
                          className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 text-[11px]"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-slate-800">
                              {alloc.bookEntry?.journalNumber || alloc.bookEntry?.reference || "Matched Journal"}
                            </p>
                            <p className="text-[10px] text-slate-500">
                              {fmtCurrency(alloc.allocatedAmount)} • {alloc.matchType}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              unlinkMutation.mutate({
                                companyId,
                                allocationId: alloc._id,
                                paymentId: alloc.bankLedgerTransactionId,
                                bankTransactionId: selectedBank._id,
                              })
                            }
                            disabled={unlinkMutation.isPending}
                            className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-1 text-[10px] font-semibold text-rose-700 hover:bg-rose-100"
                          >
                            <Unlink size={11} /> Unlink
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {selectedSuggestions.length > 0 && (
                  <div className="rounded-xl border border-blue-100 bg-blue-50 p-3">
                    <p className="text-xs font-semibold text-blue-700">
                      Suggested Matches And Diagnostics
                    </p>
                    <div className="mt-2 space-y-2">
                      {selectedSuggestions.slice(0, 5).map((suggestion) => (
                        <div
                          key={`${suggestion.paymentId}-${suggestion.matchType}`}
                          className="rounded-lg border border-blue-100 bg-white p-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <StatusPill value={suggestion.matchType} />
                            <span className="text-[11px] font-semibold text-blue-700">
                              Score {suggestion.score}
                            </span>
                          </div>
                          {suggestion.reference || suggestion.amount ? (
                            <div className="mt-1 text-[11px] text-slate-500">
                              {suggestion.reference || "No ref"} •{" "}
                              {fmtCurrency(suggestion.amount)} •{" "}
                              {fmtDate(suggestion.date)}
                            </div>
                          ) : null}
                          {(suggestion.reasons || []).length > 0 ? (
                            <div className="mt-2 rounded-lg border border-emerald-100 bg-emerald-50 p-2">
                              <p className="text-[11px] font-semibold text-emerald-700">
                                Why it matched
                              </p>
                              <p className="mt-1 text-[11px] text-slate-600">
                                {suggestion.reasons.join(", ")}
                              </p>
                            </div>
                          ) : null}
                          {(suggestion.failures || []).length > 0 ? (
                            <div className="mt-2 rounded-lg border border-amber-100 bg-amber-50 p-2">
                              <p className="text-[11px] font-semibold text-amber-700">
                                Why it did not become exact
                              </p>
                              <ul className="mt-1 list-disc pl-4 text-[11px] text-slate-600">
                                {suggestion.failures
                                  .slice(0, 4)
                                  .map((failure) => (
                                    <li key={failure}>{failure}</li>
                                  ))}
                              </ul>
                            </div>
                          ) : null}
                          {(suggestion.sharedTokens || []).length > 0 ? (
                            <p className="mt-2 text-[11px] text-blue-700">
                              Shared tokens:{" "}
                              {suggestion.sharedTokens.slice(0, 5).join(", ")}
                            </p>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-500">
                    Reconciliation Note
                  </label>
                  <textarea
                    value={matchNote}
                    onChange={(event) => setMatchNote(event.target.value)}
                    rows={3}
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-300"
                    placeholder="Optional audit note"
                  />
                </div>

                <div className="rounded-xl border border-slate-200 p-3">
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-semibold text-slate-600">
                      Draft Allocation
                    </span>
                    <span className="font-black text-slate-900">
                      {fmtCurrency(totalDraftAllocation)}
                    </span>
                  </div>
                  <div className="mt-2 text-xs text-slate-500">
                    Remaining after draft:{" "}
                    {fmtCurrency(
                      availableSelectedBankAmount - totalDraftAllocation,
                    )}
                  </div>
                </div>

                <button
                  onClick={submitManualMatch}
                  disabled={
                    !selectedAllocations.length || manualMutation.isPending
                  }
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-3 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:opacity-50"
                >
                  <Check size={14} /> Save Match
                </button>
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-800">
                Record Missing Entry
              </h2>
              <FilePlus2 size={16} className="text-emerald-600" />
            </div>
            <p className="mt-1.5 text-xs text-slate-500">
              When a bank transaction is not yet in books (e.g., bank charges,
              salary payout, direct receipt, contra transfer, or invoice receipt),
              create and link it in one step.
            </p>

            <div className="mt-3 grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setMissingEntryMode("journal")}
                className={`rounded-lg py-1.5 transition ${
                  missingEntryMode === "journal"
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                Expense / Transfer / Income
              </button>
              <button
                type="button"
                onClick={() => setMissingEntryMode("invoice")}
                className={`rounded-lg py-1.5 transition ${
                  missingEntryMode === "invoice"
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                Invoice Receipt
              </button>
            </div>

            {missingEntryMode === "journal" ? (
              <div className="mt-4 space-y-3">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-500">
                    Counterparty / Category Ledger
                  </label>
                  <AccountSearchDropdown
                    value={entryForm.offsetAccountId}
                    onChange={(val) =>
                      setEntryForm((current) => ({ ...current, offsetAccountId: val }))
                    }
                    options={offsetAccounts}
                    placeholder="Select Expense, Vendor, Income, Bank..."
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    step="0.01"
                    placeholder="Amount"
                    value={entryForm.amount}
                    onChange={(event) =>
                      setEntryForm((current) => ({
                        ...current,
                        amount: event.target.value,
                      }))
                    }
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-emerald-300"
                  />
                  <input
                    type="date"
                    value={entryForm.date ? entryForm.date.slice(0, 10) : ""}
                    onChange={(event) =>
                      setEntryForm((current) => ({
                        ...current,
                        date: event.target.value,
                      }))
                    }
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-emerald-300"
                  />
                </div>
                <input
                  placeholder="Reference / UTR"
                  value={entryForm.reference}
                  onChange={(event) =>
                    setEntryForm((current) => ({
                      ...current,
                      reference: event.target.value,
                    }))
                  }
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-emerald-300"
                />
                <textarea
                  rows={2}
                  placeholder="Narration"
                  value={entryForm.narration}
                  onChange={(event) =>
                    setEntryForm((current) => ({
                      ...current,
                      narration: event.target.value,
                    }))
                  }
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-emerald-300"
                />
                <button
                  type="button"
                  onClick={createEntryFromBank}
                  disabled={!selectedBank || availableSelectedBankAmount <= 0 || createEntryMutation.isPending}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-50"
                >
                  <CheckCircle2 size={14} /> Post &amp; Reconcile Entry
                </button>
              </div>
            ) : (
              <div className="mt-4 space-y-3">
                {selectedBank && String(selectedBank.type || "").toUpperCase() === "DEBIT" && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-800">
                    Selected row is a <strong>Debit (Withdrawal)</strong>. Invoice
                    receipts require a <strong>Credit (Deposit)</strong> row. Use{" "}
                    <em>Expense / Transfer / Income</em> instead.
                  </div>
                )}
                <select
                  value={paymentForm.invoiceId}
                  onChange={(event) =>
                    setPaymentForm((current) => ({
                      ...current,
                      invoiceId: event.target.value,
                    }))
                  }
                  className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-emerald-300"
                >
                  <option value="">Select open invoice</option>
                  {openInvoices.map((invoice) => (
                    <option key={invoice._id} value={invoice._id}>
                      {invoice.invoiceNo} | {invoice.billTo?.name} |{" "}
                      {fmtCurrency(invoice.remainingAmount)}
                    </option>
                  ))}
                </select>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    step="0.01"
                    placeholder="Amount"
                    value={paymentForm.amountPaid}
                    onChange={(event) =>
                      setPaymentForm((current) => ({
                        ...current,
                        amountPaid: event.target.value,
                      }))
                    }
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-emerald-300"
                  />
                  <input
                    type="date"
                    value={
                      paymentForm.paymentDate
                        ? paymentForm.paymentDate.slice(0, 10)
                        : ""
                    }
                    onChange={(event) =>
                      setPaymentForm((current) => ({
                        ...current,
                        paymentDate: event.target.value,
                      }))
                    }
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-emerald-300"
                  />
                </div>
                <input
                  placeholder="Reference"
                  value={paymentForm.reference}
                  onChange={(event) =>
                    setPaymentForm((current) => ({
                      ...current,
                      reference: event.target.value,
                    }))
                  }
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-emerald-300"
                />
                <textarea
                  rows={2}
                  placeholder="Notes"
                  value={paymentForm.notes}
                  onChange={(event) =>
                    setPaymentForm((current) => ({
                      ...current,
                      notes: event.target.value,
                    }))
                  }
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-emerald-300"
                />

                <button
                  type="button"
                  onClick={createPaymentFromBank}
                  disabled={
                    !selectedBank ||
                    String(selectedBank.type || "").toUpperCase() !== "CREDIT" ||
                    createPaymentMutation.isPending
                  }
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-50"
                >
                  <CheckCircle2 size={14} /> Create Payment And Link
                </button>
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-800">
                Bank Reconciliation Statement (BRS)
              </h2>
              <Landmark size={16} className="text-slate-600" />
            </div>
            <div className="mt-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2 text-sm">
                <span className="font-semibold text-slate-600">Balance as per Books</span>
                <span className="font-bold text-slate-900">
                  {fmtCurrency(brs.bookBalance || 0)}
                </span>
              </div>
              <div className="flex items-center justify-between text-emerald-700">
                <span>(+) Unpresented Payments ({brs.counts?.unpresentedPayments || 0})</span>
                <span className="font-semibold">{fmtCurrency(brs.unpresentedPayments || 0)}</span>
              </div>
              <div className="flex items-center justify-between text-rose-700">
                <span>(−) Uncredited Deposits ({brs.counts?.uncreditedDeposits || 0})</span>
                <span className="font-semibold">{fmtCurrency(brs.uncreditedDeposits || 0)}</span>
              </div>
              <div className="flex items-center justify-between text-emerald-700">
                <span>(+) Bank Credits not in Books ({brs.counts?.bankCreditsNotInBooks || 0})</span>
                <span className="font-semibold">{fmtCurrency(brs.bankCreditsNotInBooks || 0)}</span>
              </div>
              <div className="flex items-center justify-between text-rose-700 border-b border-slate-100 pb-2">
                <span>(−) Bank Debits / Charges not in Books ({brs.counts?.bankDebitsNotInBooks || 0})</span>
                <span className="font-semibold">{fmtCurrency(brs.bankDebitsNotInBooks || 0)}</span>
              </div>
              <div className="flex items-center justify-between text-sm pt-1">
                <span className="font-bold text-slate-800">Reconciled Bank Balance</span>
                <span className="font-black text-slate-900">
                  {fmtCurrency(brs.reconciledBankBalance ?? brs.bankBalance ?? 0)}
                </span>
              </div>
              {brs.statementClosingBalance != null && (
                <>
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-slate-600">Statement Closing Balance</span>
                    <span className="font-bold text-blue-700">
                      {fmtCurrency(brs.statementClosingBalance)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between border-t border-slate-100 pt-2 text-xs">
                    <span className="font-semibold text-slate-600">Unexplained Variance</span>
                    <span
                      className={`font-black ${
                        Math.abs(brs.unexplainedVariance || 0) < 0.01
                          ? "text-emerald-700"
                          : "text-amber-700"
                      }`}
                    >
                      {fmtCurrency(brs.unexplainedVariance || 0)}
                    </span>
                  </div>
                  {Math.abs(brs.openingBalanceGap || 0) >= 0.01 && (
                    <div className="rounded-xl border border-blue-100 bg-blue-50 p-2.5 text-[11px] text-blue-800">
                      Statement opening balance ({fmtCurrency(brs.impliedStatementOpeningBalance || 0)}) differs from Book ledger opening balance ({fmtCurrency(brs.openingBalance || 0)}) by{" "}
                      <strong>{fmtCurrency(brs.openingBalanceGap)}</strong>.
                    </div>
                  )}
                </>
              )}
              <div className="rounded-xl border border-amber-100 bg-amber-50 p-3 text-[11px] text-amber-800">
                Timing differences stay unmatched. Reconciliation only links
                entries; it does not rewrite journals.
              </div>
            </div>
          </div>
        </section>
      </div>

      <div className="rounded-xl border border-slate-100 bg-slate-50 px-5 py-3 text-[11px] text-slate-500">
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-semibold text-slate-700">Flow:</span>
          <span>1. Import bank statement.</span>
          <span>2. Auto reconcile exact matches.</span>
          <span>3. Review potential and partial candidates.</span>
          <span>4. Manually allocate, unlink, or create missing payment.</span>
        </div>
      </div>

      {uploadPreview.open && (
        <div className="fixed inset-0 z-[90] flex items-start justify-center overflow-y-auto bg-slate-950/50 px-4 py-6">
          <div className="w-full max-w-6xl rounded-3xl bg-white shadow-2xl">
            <div className="flex items-start justify-between border-b border-slate-100 px-6 py-5">
              <div>
                <h2 className="text-lg font-black text-slate-900">Preview Bank Statement Import</h2>
                <p className="mt-1 text-sm text-slate-500">
                  Map columns, review validation, then confirm import for {uploadPreview.fileName}.
                </p>
              </div>
              <button
                type="button"
                onClick={closeUploadPreview}
                className="rounded-xl p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X size={18} />
              </button>
            </div>

            <div className="grid gap-4 p-6 lg:grid-cols-[0.85fr_1.15fr]">
              <div className="space-y-4">
                <div className="rounded-2xl border border-slate-200 p-4">
                  <h3 className="text-sm font-bold text-slate-800">Column Mapping</h3>
                  <div className="mt-3 space-y-2">
                    {BANK_STATEMENT_FIELDS.map((field) => (
                      <label key={field.key} className="grid grid-cols-[130px_1fr] items-center gap-3 text-xs">
                        <span className="font-semibold text-slate-600">{field.label}</span>
                        <select
                          value={uploadPreview.mapping[field.key] || ""}
                          onChange={(event) => updatePreviewMapping(field.key, event.target.value)}
                          className="rounded-lg border border-slate-200 px-3 py-2 text-xs outline-none focus:border-blue-300"
                        >
                          <option value="">Not mapped</option>
                          {uploadPreview.columns.map((column) => (
                            <option key={column} value={column}>{column}</option>
                          ))}
                        </select>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  {[
                    ["Rows", previewSummary.totalRows],
                    ["Debit", fmtCurrency(previewSummary.totalDebit)],
                    ["Credit", fmtCurrency(previewSummary.totalCredit)],
                    ["Invalid", previewSummary.invalidRows],
                    ["Warnings", previewSummary.warningRows],
                    ["Duplicate Refs", previewSummary.duplicateReferences],
                  ].map(([label, value]) => (
                    <div key={label} className="rounded-xl border border-slate-100 bg-slate-50 p-3">
                      <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">{label}</p>
                      <p className="mt-1 text-sm font-black text-slate-900">{value}</p>
                    </div>
                  ))}
                </div>
              </div>

              <div className="overflow-hidden rounded-2xl border border-slate-200">
                <div className="max-h-[520px] overflow-auto">
                  <table className="min-w-[1050px] divide-y divide-slate-100 text-xs">
                    <thead className="sticky top-0 bg-slate-50">
                      <tr>
                        {["Date", "Particulars", "Instrument No", "Withdrawals", "Deposits", "Balance", "Parsed Direction", "Parsed Amount", "Validation Status"].map((label) => (
                          <th key={label} className="px-3 py-2 text-left text-[10px] font-black uppercase tracking-widest text-slate-500">
                            {label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {uploadPreview.parsedRows.map((row) => (
                        <tr
                          key={row.rowNumber}
                          className={
                            row.errors.length
                              ? "bg-rose-50"
                              : row.warnings.length
                                ? "bg-amber-50"
                                : "bg-white"
                          }
                        >
                          <td className="px-3 py-2 whitespace-nowrap">{row.transactionDate ? fmtDate(row.transactionDate) : "—"}</td>
                          <td className="px-3 py-2 max-w-[260px] truncate">{row.description || "—"}</td>
                          <td className="px-3 py-2">{row.referenceNumber || "—"}</td>
                          <td className="px-3 py-2 text-right">{row.debitAmount ? fmtCurrency(row.debitAmount) : "—"}</td>
                          <td className="px-3 py-2 text-right">{row.creditAmount ? fmtCurrency(row.creditAmount) : "—"}</td>
                          <td className="px-3 py-2 text-right">{row.closingBalance != null ? fmtCurrency(row.closingBalance) : "—"}</td>
                          <td className="px-3 py-2 font-bold">{row.direction || "—"}</td>
                          <td className="px-3 py-2 text-right font-bold">{row.amount ? fmtCurrency(row.amount) : "—"}</td>
                          <td className="px-3 py-2">
                            <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                              row.errors.length
                                ? "border-rose-200 bg-rose-100 text-rose-700"
                                : row.warnings.length
                                  ? "border-amber-200 bg-amber-100 text-amber-700"
                                  : "border-emerald-200 bg-emerald-100 text-emerald-700"
                            }`}>
                              {row.errors[0] || row.warnings[0] || "Valid"}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 px-6 py-4">
              <button
                type="button"
                onClick={closeUploadPreview}
                className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <label className="cursor-pointer rounded-xl border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-100">
                Re-upload
                <input type="file" accept=".csv,.xlsx,.xls" className="hidden" onChange={handleFileUpload} />
              </label>
              <button
                type="button"
                onClick={confirmUploadImport}
                disabled={uploadMutation.isPending || previewSummary.invalidRows > 0}
                className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Confirm Import
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
