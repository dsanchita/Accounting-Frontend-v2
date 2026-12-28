import React, { useState, useEffect, useMemo } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../contexts/AuthContext";
import { getClientsApi } from "../apis/clientApi";
import {
  getPurchaseOrdersApi,
  deletePurchaseOrderApi,
  downloadPdfPurchaseOrderApi,
  downloadWordPurchaseOrderApi,
  advancedSearchPurchaseOrdersApi,
} from "../apis/purchaseOrderApi";
import dayjs from "dayjs";
import PurchaseOrderAdvancedSearch from "../components/PurchaseOrderAdvancedSearch";
import PurchaseOrderDetailModal from "../modals/PurchaseOrderDetailModal";

// Icons
import {
  ArrowLeft,
  Edit,
  Lock,
  Search,
  Trash2,
  Download,
  Plus,
  User,
  CreditCard,
  Banknote,
  Mail,
  ChevronDown,
  ChevronUp,
  Clock,
  CheckCircle,
  ShoppingCart,
  AlertCircle,
  Filter,
  RefreshCw,
  Loader2,
  Eye,
} from "lucide-react";
import { Upload } from "lucide-react";
import { History } from "lucide-react";
import { checkAuthorization } from "../utils/checkAuthorization";
import PurchaseOrderAuditLogModal from "../modals/PurchaseOrderAuditLogModal";
import {
  buildPoInvoicesUrl,
  buildSingleInvoiceUrl,
  getPoInvoiceCounts,
  getPoInvoicedAmount,
  getPoPendingPayment,
  getPoReceivedAmount,
  getPoRemainingToInvoice,
  hasActivePoInvoices,
  isPoClosed,
  isPoOpen,
} from "../utils/poStatusUtil";

const STAT_CARD_STYLES = {
  indigo: { text: "text-indigo-600", badge: "bg-indigo-100" },
  amber: { text: "text-amber-600", badge: "bg-amber-100" },
  green: { text: "text-emerald-600", badge: "bg-emerald-100" },
  rose: { text: "text-rose-600", badge: "bg-rose-100" },
  emerald: { text: "text-emerald-600", badge: "bg-emerald-100" },
};

// ---------- Reuse StatCard ----------
const StatCard = ({ label, value, subtext, icon: Icon, color = "indigo" }) => {
  const palette = STAT_CARD_STYLES[color] || STAT_CARD_STYLES.indigo;
  return (
    <div className="bg-white border rounded-md p-2.5 flex items-center justify-between shadow-sm">
      <div className="min-w-0">
        <p className="text-[10px] text-gray-500 font-medium">{label}</p>
        <p className={`text-sm font-bold ${palette.text} truncate`}>{value}</p>
        {subtext && <p className="text-[10px] text-gray-400 truncate">{subtext}</p>}
      </div>
      <div className={`${palette.badge} p-1.5 rounded-md shrink-0`}>
        <Icon className={`h-4 w-4 ${palette.text}`} />
      </div>
    </div>
  );
};

const ClientPurchaseOrders = () => {
  const { user } = useAuth();
  const canCreatePO = checkAuthorization(user, "PURCHASE ORDER", "CREATE");
  const canEditPO = checkAuthorization(user, "PURCHASE ORDER", "EDIT");
  const canDeletePO = checkAuthorization(user, "PURCHASE ORDER", "DELETE");
  const navigate = useNavigate();
  const { clientId } = useParams(); // client ID from URL

  // ---------- State ----------
  const [client, setClient] = useState(null);
  const [purchaseOrders, setPurchaseOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeFilters, setActiveFilters] = useState({});
  const [showAdvancedSearch, setShowAdvancedSearch] = useState(false);
  const [loadingAdvanced, setLoadingAdvanced] = useState(false);
  const [expandedRows, setExpandedRows] = useState({}); // per PO expand/collapse
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [selectedPOForDetail, setSelectedPOForDetail] = useState(null);
  const [auditModalOpen, setAuditModalOpen] = useState(false);
  const [selectedPOForAudit, setSelectedPOForAudit] = useState(null);
  const [page, setPage] = useState(1);
  const [rowsPerPage, setRowsPerPage] = useState(10);
  const [showRejectedPOs, setShowRejectedPOs] = useState(false);
  const [poStatusFilter, setPoStatusFilter] = useState("all"); // "all" | "open" | "closed"

  const handleViewAuditLog = (po, e) => {
    e.stopPropagation();
    setSelectedPOForAudit(po);
    setAuditModalOpen(true);
  };
  // ---------- Helper: calculate total tax ----------
  const calculateTotalTax = (po) => {
    return (
      (po.totalCGSTAmount || 0) +
      (po.totalSGSTAmount || 0) +
      (po.totalIGSTAmount || 0)
    ).toFixed(2);
  };

  // ---------- Format date ----------
  const formatDate = (date) => dayjs(date).format("DD-MMM-YYYY");
  const getOpenAmount = (po) => getPoRemainingToInvoice(po);
  const shouldShowClosedPaidAmount = (po, openAmount) =>
    isPoClosed(po) && openAmount === 0 && getPoPendingPayment(po) <= 0.01;

  const getDerivedStatus = (po) => {
    if (po.status === "CLOSED") return "CLOSED";
    const invoiced = po.totalInvoicedAmount || 0;
    const total = po.totalAmount || 0;
    if (invoiced >= total && total > 0) return "FULLY_INVOICED";
    if (invoiced > 0) return "PARTIALLY_INVOICED";
    return "OPEN";
  };

  // ---------- Helper: resolve client ID from PO (fallback by name) ----------
  const resolveClientId = (po, clientsList) => {
    if (!po.client) return null;
    // 1. Try direct _id
    let clientId = po.client._id;
    let clientObj = null;
    if (clientId) {
      clientObj = clientsList.find((c) => c._id === clientId);
    }
    // 2. Fallback: match by name (case‑insensitive)
    if (!clientObj && po.client.name) {
      clientObj = clientsList.find(
        (c) => c.clientName?.toLowerCase() === po.client.name.toLowerCase(),
      );
      if (clientObj) clientId = clientObj._id;
    }
    return clientId || null;
  };
  // ---------- Fetch client details and POs for this client ----------
  const fetchClientAndPOs = async () => {
    setLoading(true);
    setError(null);
    try {
      // Fetch all clients (global master data) - no companyId filter
      const clientRes = await getClientsApi();
      const foundClient = clientRes.data?.find((c) => c._id === clientId);
      setClient(foundClient);

      const selectedCompany = JSON.parse(localStorage.getItem("selectedCompany") || "{}");
      const companyId = localStorage.getItem("selectedCompanyId") ||
        user?.company?._id ||
        selectedCompany?._id;
      if (!companyId) throw new Error("Company ID missing");

      const { paymentTerms, ...filtersWithoutPaymentTerms } = activeFilters;
      void paymentTerms;
      const filters = {
        ...filtersWithoutPaymentTerms,
        clientId,           // may or may not be respected by backend
        companyId,
        ...(showRejectedPOs ? { approvalStatus: "Rejected" } : {}),
        limit: 1000,
      };
      const res = await advancedSearchPurchaseOrdersApi(filters);
      let allPOs = res.data || [];

      // Keep a frontend guard for old backend deployments and legacy PO data.
      const clientPOs = allPOs.filter(po => {
        const matchesApprovalView = showRejectedPOs
          ? po.approvalStatus === "Rejected"
          : po.approvalStatus !== "Pending" && po.approvalStatus !== "Rejected";
        return matchesApprovalView && (po.vendor?._id === clientId || po.client?._id === clientId ||
          po.vendor?.name === foundClient?.clientName ||
          po.client?.name === foundClient?.clientName);
      });

      // ✅ SORT: newest first (by createdAt)
      const sortedPOs = clientPOs.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

      setPurchaseOrders(sortedPOs);
    } catch (err) {
      console.error(err);
      setError("Failed to fetch client purchase orders");
    } finally {
      setLoading(false);
      setLoadingAdvanced(false);
    }
  };
  useEffect(() => {
    if (user?.company?._id && clientId) {
      fetchClientAndPOs();
    }
  }, [user, clientId, activeFilters, showRejectedPOs]);

  const baseFilteredPurchaseOrders = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return purchaseOrders;

    return purchaseOrders.filter((po) => {
      const searchableText = [
        po.poNumber,
        po.poreferencevalue,
        po.notes,
        po.vendor?.name,
        po.client?.name,
        ...(po.items || []).flatMap((item) => [
          item.description,
          item.hsnSac,
        ]),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

      return searchableText.includes(query);
    });
  }, [purchaseOrders, searchQuery]);

  const filteredPurchaseOrders = useMemo(() => {
    if (poStatusFilter === "open") return baseFilteredPurchaseOrders.filter(isPoOpen);
    if (poStatusFilter === "closed") return baseFilteredPurchaseOrders.filter(isPoClosed);
    return baseFilteredPurchaseOrders;
  }, [baseFilteredPurchaseOrders, poStatusFilter]);

  // ---------- Stats for this client (PO stays open till full payment is received) ----------
  const totalPOs = filteredPurchaseOrders.length;
  const totalValue = filteredPurchaseOrders.reduce(
    (sum, po) => sum + (po.totalAmount || 0),
    0,
  );
  const invoicedValue = filteredPurchaseOrders.reduce(
    (sum, po) => sum + getPoInvoicedAmount(po),
    0,
  );
  const receivedValue = filteredPurchaseOrders.reduce(
    (sum, po) => sum + getPoReceivedAmount(po),
    0,
  );
  const remainingValue = filteredPurchaseOrders.reduce(
    (sum, po) => sum + getOpenAmount(po),
    0,
  );
  const pendingPaymentValue = filteredPurchaseOrders.reduce(
    (sum, po) => sum + getPoPendingPayment(po),
    0,
  );
  const openPOsTotal = baseFilteredPurchaseOrders.filter(isPoOpen).length;
  const closedPOsTotal = baseFilteredPurchaseOrders.filter(isPoClosed).length;
  const pendingPOs = filteredPurchaseOrders.filter(isPoOpen).length;
  const completedPOs = filteredPurchaseOrders.filter(isPoClosed).length;
  const formatPoMoney = (amount) =>
    `₹${Number(amount || 0).toLocaleString("en-IN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;

  // ---------- Handlers (unchanged) ----------
  const handleAdvancedSearch = (filters) => {
    const { paymentTerms, ...filtersWithoutPaymentTerms } = filters || {};
    void paymentTerms;
    setLoadingAdvanced(true);
    setActiveFilters(filtersWithoutPaymentTerms);
    setSearchQuery("");
    setPage(1);
  };

  const handleClearSearch = () => {
    setActiveFilters({});
    setSearchQuery("");
    setPage(1);
  };

  const handleDelete = async (poId, e) => {
    e.stopPropagation();
    if (!window.confirm("Are you sure you want to delete this purchase order?"))
      return;
    try {
      await deletePurchaseOrderApi(poId);
      fetchClientAndPOs();
    } catch (err) {
      console.error(err);
      setError("Failed to delete purchase order");
    }
  };

  const handleDownloadPdf = async (poId, poNumber, e) => {
    e.stopPropagation();
    const po = purchaseOrders.find((entry) => entry._id === poId);
    if (po?.approvalStatus !== "Approved") {
      setError("Only approved purchase orders can be downloaded");
      return;
    }
    try {
      const response = await downloadPdfPurchaseOrderApi(poId);
      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement("a");
      link.href = url;
      link.download = `PurchaseOrder_${poNumber}.pdf`;
      link.click();
    } catch (err) {
      console.error(err);
      setError("Failed to download PDF");
    }
  };

  const handleDownloadWord = async (poId, poNumber, e) => {
    e.stopPropagation();
    const po = purchaseOrders.find((entry) => entry._id === poId);
    if (po?.approvalStatus !== "Approved") {
      setError("Only approved purchase orders can be downloaded");
      return;
    }
    try {
      const response = await downloadWordPurchaseOrderApi(poId);
      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement("a");
      link.href = url;
      link.download = `PurchaseOrder_${poNumber}.docx`;
      link.click();
    } catch (err) {
      console.error(err);
      setError("Failed to download Word document");
    }
  };

  const handleViewDetails = (po) => {
    setSelectedPOForDetail(po);
    setDetailModalOpen(true);
  };

  const toggleRowExpand = (poId) => {
    setExpandedRows((prev) => ({ ...prev, [poId]: !prev[poId] }));
  };

  const activeFilterEntries = Object.entries(activeFilters).filter(
    ([key, value]) => value && key !== "clientId" && key !== "paymentTerms",
  );
  const totalPages = Math.max(1, Math.ceil(filteredPurchaseOrders.length / rowsPerPage));
  const safePage = Math.min(page, totalPages);
  const pagedPurchaseOrders = useMemo(
    () => filteredPurchaseOrders.slice((safePage - 1) * rowsPerPage, safePage * rowsPerPage),
    [filteredPurchaseOrders, rowsPerPage, safePage],
  );

  const getStatusColor = (status) => {
    const colors = {
      draft: "bg-gray-100 text-gray-800",
      issued: "bg-blue-100 text-blue-800",
      acknowledged: "bg-purple-100 text-purple-800",
      partially_received: "bg-yellow-100 text-yellow-800",
      fully_received: "bg-green-100 text-green-800",
      cancelled: "bg-red-100 text-red-800",
      closed: "bg-gray-100 text-gray-800",
      OPEN: "bg-red-100 text-red-800",
      PARTIALLY_INVOICED: "bg-amber-100 text-amber-800",
      FULLY_INVOICED: "bg-blue-100 text-blue-800",
      CLOSED: "bg-slate-100 text-slate-800",
    };
    return colors[status] || "bg-gray-100 text-gray-800";
  };

  // ---------- Loading ----------
  if (loading && !loadingAdvanced) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-neutral-600" />
      </div>
    );
  }
  const getFirstTaxId = (client) => {
    const taxFields = [
      client.gstNumber,
      client.panNumber,
      client.vatNumber,
      client.einNumber,
      client.ssnNumber,
      client.companyNumber,
      client.nationalIdNumber,
      client.taxIdentificationNumber,
    ];
    return taxFields.find(Boolean) || "N/A";
  };
  // ---------- Render (unchanged, except the Eye icon is already correct) ----------
  return (
    <div className="min-h-screen text-xs">
      {/* Header with Back button and Client name */}
      <div className="sticky top-0 z-40 bg-gradient-to-br from-blue-100 via-slate-100 to-slate-100 border-b shadow-sm">
        {/* Main Container */}
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          {/* ===================== TOP HEADER ===================== */}
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 py-7">
            {/* Left Section */}
            <div className="flex items-start sm:items-center gap-4">
              <button
                onClick={() => navigate("/purchaseorder-data")}
                className="p-2 rounded-md hover:bg-gray-100 transition"
              >
                <ArrowLeft className="h-5 w-5 text-gray-600" />
              </button>

              <div className="min-w-0 flex-1">
                <h2 className="flex flex-wrap items-center gap-2 text-sm sm:text-base">
                  <span className="text-gray-600">
                    Purchase Order Management For
                  </span>

                  <span className="font-semibold text-gray-900">
                    {client.clientName || "Unnamed Client"}
                  </span>

                  <span className="px-2 py-0.5 bg-gray-100 text-gray-600 text-xs rounded-md">
                    {client.clientCode}
                  </span>
                </h2>

                <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-gray-500">
                  <span className="font-mono">
                    Tax: {getFirstTaxId(client)}
                  </span>
                  {client.email && (
                    <>
                      <span className="text-gray-300">|</span>
                      <span className="truncate">{client.email}</span>
                    </>
                  )}
                  {client.clientCountry && (
                    <>
                      <span className="text-gray-300">|</span>
                      <span>{client.clientCountry}</span>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Right Section */}
            <div className="flex gap-2">
              {canCreatePO && (
                <Link
                  to={`/purchase-order/bulk-po-upload?clientId=${clientId}`}
                  className="inline-flex items-center justify-center px-4 py-2 bg-indigo-600 text-white text-sm font-medium rounded-md hover:bg-indigo-700 transition ml-2"
                >
                  <Upload className="h-4 w-4 mr-2" />
                  Bulk Upload for {client?.clientName || "Client"}
                </Link>
              )}
              {canCreatePO && (
                <Link
                  to={`/purchase-order?clientId=${clientId}`}
                  className="inline-flex items-center justify-center px-4 py-2 bg-indigo-600 text-white text-sm font-medium rounded-md hover:bg-indigo-700 transition"
                >
                  <Plus className="h-4 w-4 mr-2" />
                  New PO of {client?.clientName || "Client"}
                </Link>
              )}
            </div>
          </div>

          {/* ===================== SEARCH + ACTIONS ===================== */}
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 pb-4">
            {/* Search Input */}
            <div className="relative w-full md:max-w-md">
              <input
                type="text"
                placeholder="Search POs by number, description..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPage(1);
                }}
                className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
            </div>

            {/* Buttons */}
            <div className="flex flex-wrap items-center gap-2">
              {/* Advanced */}
              <button
                onClick={() => setShowAdvancedSearch(true)}
                className="relative inline-flex items-center px-3 py-2 border border-gray-300 text-sm rounded-md hover:bg-gray-50 transition"
              >
                <Filter className="h-4 w-4 mr-2" />
                Advanced
                {activeFilterEntries.length > 0 && (
                  <span className="absolute -top-2 -right-2 bg-red-500 text-white text-[10px] rounded-full h-5 w-5 flex items-center justify-center">
                    {activeFilterEntries.length}
                  </span>
                )}
              </button>

              {/* Open / Closed Quick Filter Buttons */}
              <div className="inline-flex rounded-md border border-gray-300 bg-white overflow-hidden">
                {[
                  { key: "all", label: `All (${baseFilteredPurchaseOrders.length})`, activeCls: "bg-slate-800 text-white" },
                  { key: "open", label: `Open (${openPOsTotal})`, activeCls: "bg-amber-600 text-white" },
                  { key: "closed", label: `Closed (${closedPOsTotal})`, activeCls: "bg-emerald-600 text-white" },
                ].map((btn) => (
                  <button
                    key={btn.key}
                    type="button"
                    onClick={() => { setPoStatusFilter(btn.key); setPage(1); }}
                    className={`px-3 py-2 text-xs font-semibold transition ${
                      poStatusFilter === btn.key ? btn.activeCls : "text-gray-600 hover:bg-gray-50"
                    }`}
                  >
                    {btn.label}
                  </button>
                ))}
              </div>

              {/* Refresh */}
              <button
                onClick={() => {
                  setShowRejectedPOs((prev) => !prev);
                  setPage(1);
                }}
                className={`inline-flex items-center px-3 py-2 border text-sm rounded-md transition ${
                  showRejectedPOs
                    ? "border-red-200 bg-red-50 text-red-700 hover:bg-red-100"
                    : "border-gray-300 hover:bg-gray-50"
                }`}
              >
                {showRejectedPOs ? "Show Normal" : "Show Rejected"}
              </button>

              {/* Refresh */}
              <button
                onClick={fetchClientAndPOs}
                className="inline-flex items-center px-3 py-2 border border-gray-300 text-sm rounded-md hover:bg-gray-50 transition"
              >
                <RefreshCw
                  className={`h-4 w-4 mr-2 ${loading ? "animate-spin" : ""}`}
                />
                Refresh
              </button>

              {/* Clear */}
              {(searchQuery || activeFilterEntries.length > 0) && (
                <button
                  onClick={handleClearSearch}
                  className="px-3 py-2 border border-gray-300 text-sm rounded-md hover:bg-gray-50 transition"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
        </div>

        {/* ===================== STATS SECTION ===================== */}
        <div className="bg-gray-50 border-t">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
            <StatCard
              label="Total POs"
              value={totalPOs}
              icon={ShoppingCart}
              color="indigo"
            />
            <StatCard
              label="Open POs"
              value={pendingPOs}
              subtext="Pending full payment"
              icon={Clock}
              color="amber"
            />
            <StatCard
              label="Total Value"
              value={formatPoMoney(totalValue)}
              subtext={`Inv: ${formatPoMoney(invoicedValue)} · Recv: ${formatPoMoney(receivedValue)}`}
              icon={Banknote}
              color="green"
            />
            <StatCard
              label="Remaining Value"
              value={formatPoMoney(remainingValue)}
              subtext={`Unpaid: ${formatPoMoney(pendingPaymentValue)}`}
              icon={AlertCircle}
              color="rose"
            />
            <StatCard
              label="Completed"
              value={completedPOs}
              icon={CheckCircle}
              color="emerald"
            />
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-2 sm:px-4 lg:px-6 py-4">
        {/* Advanced Search Modal – clientId is passed but we filter locally anyway */}
        <PurchaseOrderAdvancedSearch
          isOpen={showAdvancedSearch}
          onClose={() => setShowAdvancedSearch(false)}
          onSearch={handleAdvancedSearch}
          onClear={handleClearSearch}
          companyId={user?.company?._id}
          isLoading={loadingAdvanced}
          initialFilters={{ ...activeFilters, clientId }}
          clientId={clientId}
          hidePaymentTerms={true}
        />

        {/* Error display */}
        {error && (
          <div className="bg-red-50 border border-red-200 rounded-md p-4 text-center mb-4">
            <AlertCircle className="h-8 w-8 text-red-400 mx-auto mb-2" />
            <p className="text-red-600 mb-3 text-xs">{error}</p>
            <button
              onClick={fetchClientAndPOs}
              className="px-3 py-1.5 bg-red-100 text-red-700 rounded-md hover:bg-red-200 text-xs"
            >
              Try Again
            </button>
          </div>
        )}

        {/* PO List – now only shows POs that truly belong to this client */}
        {filteredPurchaseOrders.length === 0 ? (
          <div className="bg-white rounded-lg shadow-xs border border-gray-200 p-6 text-center">
            <ShoppingCart className="h-12 w-12 text-gray-300 mx-auto mb-3" />
            <h3 className="font-semibold text-gray-700 mb-1">
              No {showRejectedPOs ? "rejected " : ""}purchase orders for this client
            </h3>
            <p className="text-gray-500 mb-4 text-xs">
              {searchQuery || activeFilterEntries.length > 0
                ? "No POs match your criteria."
                : "Create the first purchase order for this client."}
            </p>
            {canCreatePO && (
              <Link
                to={`/purchase-order?clientId=${clientId}`}
                className="px-4 py-2 bg-gradient-to-r from-neutral-600 to-neutral-700 text-white rounded-md inline-flex items-center text-xs"
              >
                <Plus className="h-4 w-4 mr-1.5" />
                Create New PO
              </Link>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {pagedPurchaseOrders.map((po) => {
              const openAmount = getOpenAmount(po);
              const showClosedPaidAmount = shouldShowClosedPaidAmount(
                po,
                openAmount,
              );
              return (
                <div
                  key={po._id}
                  className="bg-white border border-gray-200 rounded-md overflow-hidden"
                >
                  {/* PO Header – click to expand/collapse */}
                  <div
                    className="flex items-center justify-between p-3 cursor-pointer hover:bg-gray-50"
                    onClick={() => toggleRowExpand(po._id)}
                  >
                    <div className="flex items-center space-x-3">
                      <div className="bg-neutral-50 p-1.5 rounded-md">
                        <ShoppingCart className="h-4 w-4 text-neutral-700" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-gray-900">
                            {po.poNumber}
                          </span>
                          {po.approvalStatus === "Pending" ? (
                            <span className="px-1.5 py-0.5 text-[10px] font-bold rounded-full bg-orange-100 text-orange-800 border border-orange-200 uppercase tracking-wider">
                              Pending Approval
                            </span>
                          ) : (
                            <span
                              className={`px-1.5 py-0.5 text-[10px] font-medium rounded-full ${getStatusColor(getDerivedStatus(po))}`}
                            >
                              {getDerivedStatus(po)}
                            </span>
                          )}
                          <Eye
                            className="h-3 w-3 text-blue-500 inline mr-1 cursor-pointer"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleViewDetails(po);
                            }}
                          />
                        </div>
                        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-gray-600 items-center mt-0.5">
                          <span>PO Date: {formatDate(po.poDate)}</span>
                          <span>Due: {formatDate(po.deliveryDate)}</span>
                          <span>{po.items?.length || 0} item(s)</span>
                          <span>
                            Invoiced: <strong className="text-slate-800">{po.currency} {getPoInvoicedAmount(po).toFixed(2)}</strong>
                          </span>
                          <span>
                            Received: <strong className="text-emerald-700">{po.currency} {getPoReceivedAmount(po).toFixed(2)}</strong>
                          </span>
                          {(() => {
                            const invCounts = getPoInvoiceCounts(po);
                            return (
                              <Link
                                to={buildPoInvoicesUrl(po)}
                                onClick={(e) => e.stopPropagation()}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 font-semibold hover:bg-blue-100 transition"
                              >
                                Invoices: {invCounts.total} raised · {invCounts.pending} pending →
                              </Link>
                            );
                          })()}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center space-x-3">
                      <div className="text-right">
                        <div className="text-sm font-bold text-gray-900">
                          {po.currency} {(po.totalAmount || 0).toFixed(2)}
                        </div>
                        {showClosedPaidAmount ? (
                          <span className="text-[11px] font-semibold text-emerald-700">
                            Closed &amp; Fully Paid
                          </span>
                        ) : (
                          <div className="text-[11px] font-semibold text-red-600">
                            To Invoice: {po.currency} {openAmount.toFixed(2)} · Unpaid: {po.currency} {getPoPendingPayment(po).toFixed(2)}
                          </div>
                        )}
                      </div>
                      {expandedRows[po._id] ? (
                        <ChevronUp className="h-5 w-5 text-gray-500" />
                      ) : (
                        <ChevronDown className="h-5 w-5 text-gray-500" />
                      )}
                    </div>
                  </div>

                  {/* Expanded Details – unchanged */}
                  {expandedRows[po._id] && (
                    <div className="border-t border-gray-200 px-4 py-1.5">
                      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                        {/* Vendor Details */}
                        <div className="space-y-2">
                          <h4 className="font-semibold text-gray-700 flex items-center text-xs">
                            <User className="h-3 w-3 mr-1.5" />
                            Client Details
                          </h4>
                          <div className="space-y-1.5">
                            <div>
                              <p className="text-[10px] text-gray-500">Client</p>
                              <p className="font-medium text-xs truncate">
                                {po.client?.name || "-"}
                              </p>
                              <p className="text-[10px] text-gray-600 truncate">
                                {po.client?.address || "-"}
                              </p>
                              <p className="text-[10px] text-gray-600">
                                GSTIN: {po.client?.GSTIN || "N/A"} | State:{" "}
                                {po.client?.stateCode || "N/A"}
                              </p>
                            </div>
                            <div>
                              <p className="text-[10px] text-gray-500">
                                Deliver To
                              </p>
                              <p className="font-medium text-xs truncate">
                                {po.deliverTo?.name || "-"}
                              </p>
                              <p className="text-[10px] text-gray-600 truncate">
                                {po.deliverTo?.address || "-"}
                              </p>
                            </div>
                            {po.createdBy && (
                              <p className="text-[10px] text-gray-600">
                                Created by :{" "}
                                <span className="font-medium text-gray-800">
                                  {po.createdBy?.name}
                                </span>
                              </p>
                            )}

                            {po.updatedBy && (
                              <p className="text-[10px] text-gray-600">
                                Updated by :{" "}
                                <span className="font-medium text-gray-800">
                                  {po.updatedBy?.name}
                                </span>
                              </p>
                            )}
                          </div>
                        </div>

                        {/* Financial Details */}
                        <div className="space-y-2">
                          <h4 className="font-semibold text-gray-700 flex items-center text-xs">
                            <CreditCard className="h-3 w-3 mr-1.5" />
                            Financial Details
                          </h4>
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <p className="text-[10px] text-gray-500">
                                Taxable Value
                              </p>
                              <p className="font-medium text-xs">
                                {(po.totalTaxableValue || 0).toFixed(2)}
                              </p>
                            </div>
                            <div>
                              <p className="text-[10px] text-gray-500">
                                Total Tax
                              </p>
                              <p className="font-medium text-xs">
                                {calculateTotalTax(po)}
                              </p>
                            </div>
                            <div>
                              <p className="text-[10px] text-gray-500">
                                Invoiced Amount
                              </p>
                              <p className="font-semibold text-xs text-blue-700">
                                {po.currency} {getPoInvoicedAmount(po).toFixed(2)}
                              </p>
                            </div>
                            <div>
                              <p className="text-[10px] text-gray-500">
                                Received Amount
                              </p>
                              <p className="font-semibold text-xs text-emerald-700">
                                {po.currency} {getPoReceivedAmount(po).toFixed(2)}
                              </p>
                            </div>
                            <div>
                              <p className="text-[10px] text-gray-500">
                                Open to Invoice
                              </p>
                              <p className="font-medium text-xs truncate text-red-600">
                                {po.currency} {openAmount.toFixed(2)} / {(po.totalAmount || 0).toFixed(2)}
                              </p>
                            </div>
                            <div>
                              <p className="text-[10px] text-gray-500">
                                Pending Payment
                              </p>
                              <p className="font-semibold text-xs text-amber-700">
                                {po.currency} {getPoPendingPayment(po).toFixed(2)}
                              </p>
                            </div>
                            <div>
                              <p className="text-[10px] text-gray-500">
                                Delivery Date
                              </p>
                              <p className="font-medium text-xs">
                                {formatDate(po.deliveryDate)}
                              </p>
                            </div>
                          </div>
                        </div>

                        {/* Tax Breakdown & Notes */}
                        <div className="space-y-2">
                          <div className="flex justify-between">
                            <h4 className="font-semibold text-gray-700 flex items-center text-xs">
                              <Banknote className="h-3 w-3 mr-1.5" />
                              Tax Breakdown
                            </h4>
                            {po.auditLogCount > 0 && (
                              <button
                                onClick={(e) => handleViewAuditLog(po, e)}
                                className="px-2.5 py-1 bg-gray-50 text-gray-700 rounded-md hover:bg-gray-100 flex items-center text-xs"
                              >
                                <History className="h-3 w-3 mr-1.5" />
                                Audit Trail ({po.auditLogCount})
                              </button>
                            )}
                          </div>

                          <div className="space-y-1.5">
                            <div className="flex justify-between">
                              <span className="text-[10px] text-gray-600">
                                CGST
                              </span>
                              <span className="font-medium text-xs">
                                {(po.totalCGSTAmount || 0).toFixed(2)}
                              </span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-[10px] text-gray-600">
                                SGST
                              </span>
                              <span className="font-medium text-xs">
                                {(po.totalSGSTAmount || 0).toFixed(2)}
                              </span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-[10px] text-gray-600">
                                IGST
                              </span>
                              <span className="font-medium text-xs">
                                {(po.totalIGSTAmount || 0).toFixed(2)}
                              </span>
                            </div>
                            <div className="border-t pt-1.5">
                              <div className="flex justify-between font-semibold text-xs">
                                <span>Total Amount</span>
                                <span className="text-natural-700">
                                  {po.currency} {(po.totalAmount || 0).toFixed(2)}
                                </span>
                              </div>
                            </div>
                          </div>
                          {po.notes && (
                            <div className="mt-2">
                              <p className="text-[10px] text-gray-500 mb-1">
                                Notes
                              </p>
                              <p className="text-[10px] text-gray-700 bg-gray-50 p-1.5 rounded">
                                {po.notes}
                              </p>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Linked Invoices Quick List */}
                      {(() => {
                        const linkedInvs = Array.isArray(po.linkedInvoices) ? po.linkedInvoices : [];
                        const invCounts = getPoInvoiceCounts(po);
                        return (
                          <div className="mt-3 pt-3 border-t border-gray-100">
                            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                              <span className="text-[11px] font-semibold text-gray-700">
                                Linked Invoices: {invCounts.total} raised ({invCounts.pending} pending payment)
                              </span>
                              <Link
                                to={buildPoInvoicesUrl(po)}
                                className="text-[11px] font-semibold text-blue-600 hover:text-blue-800 underline"
                              >
                                View all invoices for this PO →
                              </Link>
                            </div>
                            {linkedInvs.length > 0 && (
                              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                                {linkedInvs.map((inv) => {
                                  const invRemaining = Number(inv.remainingAmount ?? Math.max(0, Number(inv.invoiceAmount || 0) - Number(inv.paidAmount || 0) - Number(inv.tdsAmount || 0)));
                                  return (
                                    <Link
                                      key={inv._id}
                                      to={buildSingleInvoiceUrl(inv._id)}
                                      className="flex items-center justify-between rounded border border-gray-200 bg-gray-50 px-2.5 py-1.5 hover:border-blue-300 hover:bg-blue-50/40 transition"
                                    >
                                      <div>
                                        <p className="font-mono text-[11px] font-bold text-blue-700">{inv.invoiceNo}</p>
                                        <p className="text-[10px] text-gray-500">
                                          Total: {po.currency} {Number(inv.invoiceAmount || 0).toFixed(2)} · Recv: {po.currency} {Number(inv.paidAmount || 0).toFixed(2)}
                                        </p>
                                      </div>
                                      <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${invRemaining <= 0.01 ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-800"}`}>
                                        {invRemaining <= 0.01 ? "PAID" : `Due ${invRemaining.toFixed(0)}`}
                                      </span>
                                    </Link>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      {/* Action Buttons */}
                      <div className="flex flex-wrap gap-1 mt-4 pt-4 border-t border-gray-200">
                        {po.approvalStatus === "Pending" ? (
                          <span className="text-[10px] text-gray-400 font-medium italic">
                            No actions allowed while pending approval
                          </span>
                        ) : (
                          <>
                            {canEditPO && (
                              hasActivePoInvoices(po) ? (
                                <span
                                  title="This PO cannot be edited because an active invoice exists. Reverse the invoice and get the reversal approved to unlock editing."
                                  className="px-2.5 py-1 bg-slate-100 text-slate-500 border border-slate-200 rounded-md inline-flex items-center text-xs cursor-not-allowed"
                                >
                                  <Lock className="h-3 w-3 mr-1.5" />
                                  Edit Locked (Invoice Exists)
                                </span>
                              ) : (
                                <Link
                                  to={`/purchase-order?edit=${po._id}`}
                                  className="px-2.5 py-1 bg-blue-50 text-blue-600 rounded-md hover:bg-blue-100 flex items-center text-xs"
                                >
                                  <Edit className="h-3 w-3 mr-1.5" />
                                  Edit
                                </Link>
                              )
                            )}
                            {po.approvalStatus === "Approved" && (
                              <>
                            <button
                              onClick={(e) =>
                                handleDownloadPdf(po._id, po.poNumber, e)
                              }
                              className="px-2.5 py-1 bg-gray-50 text-gray-700 rounded-md hover:bg-gray-100 flex items-center text-xs"
                            >
                              <Download className="h-3 w-3 mr-1.5" />
                              PDF
                            </button>
                            <button
                              onClick={(e) =>
                                handleDownloadWord(po._id, po.poNumber, e)
                              }
                              className="px-2.5 py-1 bg-gray-50 text-gray-700 rounded-md hover:bg-gray-100 flex items-center text-xs"
                            >
                              <Download className="h-3 w-3 mr-1.5" />
                              Word
                            </button>
                            {canDeletePO && (
                              <button
                                onClick={(e) => handleDelete(po._id, e)}
                                className="px-2.5 py-1 bg-red-50 text-red-600 rounded-md hover:bg-red-100 flex items-center text-xs"
                              >
                                <Trash2 className="h-3 w-3 mr-1.5" />
                                Delete
                              </button>
                            )}
                            <button className="px-2.5 py-1 bg-gray-50 text-gray-700 rounded-md hover:bg-gray-100 flex items-center text-xs">
                              <Mail className="h-3 w-3 mr-1.5" />
                              Email
                            </button>
                              </>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
            {filteredPurchaseOrders.length > 0 && (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 rounded-md border border-gray-200 bg-white px-4 py-3">
                <p className="text-[11px] text-gray-500">
                  Showing{" "}
                  <span className="font-semibold text-gray-700">{(safePage - 1) * rowsPerPage + 1}</span>
                  {" "}–{" "}
                  <span className="font-semibold text-gray-700">{Math.min(safePage * rowsPerPage, filteredPurchaseOrders.length)}</span>
                  {" "}of{" "}
                  <span className="font-semibold text-gray-700">{filteredPurchaseOrders.length}</span> purchase orders
                </p>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setPage((prev) => Math.max(1, prev - 1))}
                    disabled={safePage === 1}
                    className="px-3 py-1.5 rounded-md border border-gray-300 text-xs disabled:opacity-40 disabled:cursor-not-allowed hover:bg-gray-50"
                  >
                    Prev
                  </button>
                  <span className="text-xs text-gray-600">
                    Page {safePage} of {totalPages}
                  </span>
                  <button
                    onClick={() => setPage((prev) => Math.min(totalPages, prev + 1))}
                    disabled={safePage === totalPages}
                    className="px-3 py-1.5 rounded-md border border-gray-300 text-xs disabled:opacity-40 disabled:cursor-not-allowed hover:bg-gray-50"
                  >
                    Next
                  </button>
                  <select
                    value={rowsPerPage}
                    onChange={(e) => {
                      setRowsPerPage(Number(e.target.value));
                      setPage(1);
                    }}
                    className="px-2 py-1.5 rounded-md border border-gray-300 text-xs"
                  >
                    {[10, 20, 50, 100].map((value) => (
                      <option key={value} value={value}>{value}</option>
                    ))}
                  </select>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Detail Modal */}
      <PurchaseOrderDetailModal
        isOpen={detailModalOpen}
        onClose={() => setDetailModalOpen(false)}
        purchaseOrderId={selectedPOForDetail?._id}
      />
      <PurchaseOrderAuditLogModal
        open={auditModalOpen}
        onClose={() => setAuditModalOpen(false)}
        poId={selectedPOForAudit?._id}
        poNumber={selectedPOForAudit?.poNumber}
        companyId={user?.company?._id}
      />
    </div>
  );
};

export default ClientPurchaseOrders;
