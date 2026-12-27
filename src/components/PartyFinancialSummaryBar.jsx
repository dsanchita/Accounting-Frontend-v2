import { Link } from "react-router-dom";
import { AlertCircle, ArrowUpRight, Banknote, Clock, FileText, TrendingUp } from "lucide-react";

export const formatPartyMoney = (amount = 0, symbol = "₹") => {
  const numeric = Number(amount || 0);
  const formatted = Math.abs(numeric).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${numeric < 0 ? "-" : ""}${symbol || "₹"}${formatted}`;
};

/**
 * Compact financial summary strip rendered inside Client and Vendor master cards.
 */
export function PartyFinancialSummaryBar({ mode = "client", summary, symbol = "₹" }) {
  const isClient = mode === "client";
  const primaryValue = isClient ? summary?.totalEarnings : summary?.totalExpense;
  const totalPayment = summary?.totalPayment || 0;
  const pendingPayment = summary?.pendingPayment || 0;
  const overdueAmount = summary?.overdueAmount || 0;
  const poRemainingValue = summary?.poRemainingValue || 0;
  const poCount = summary?.poCount || 0;

  return (
    <div className="mt-3 pt-2.5 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-2">
      <div className="rounded-xl bg-slate-50 border border-slate-100 px-2.5 py-1.5">
        <p className="text-[9px] font-black text-slate-400 uppercase tracking-wider">
          {isClient ? "Total Earnings" : "Total Expense"}
        </p>
        <p className={`text-xs font-extrabold mt-0.5 ${isClient ? "text-emerald-700" : "text-slate-800"}`}>
          {formatPartyMoney(primaryValue, symbol)}
        </p>
      </div>

      <div className="rounded-xl bg-blue-50/60 border border-blue-100 px-2.5 py-1.5">
        <p className="text-[9px] font-black text-blue-500 uppercase tracking-wider">
          Total Payment
        </p>
        <p className="text-xs font-extrabold text-blue-700 mt-0.5">
          {formatPartyMoney(totalPayment, symbol)}
        </p>
      </div>

      <div className={`rounded-xl px-2.5 py-1.5 border ${pendingPayment > 0 ? "bg-amber-50/80 border-amber-200" : "bg-emerald-50/60 border-emerald-100"}`}>
        <div className="flex items-center justify-between gap-1">
          <p className={`text-[9px] font-black uppercase tracking-wider ${pendingPayment > 0 ? "text-amber-700" : "text-emerald-600"}`}>
            Pending Payment
          </p>
          {overdueAmount > 0 && (
            <span className="text-[9px] font-bold text-rose-600">Overdue</span>
          )}
        </div>
        <p className={`text-xs font-extrabold mt-0.5 ${pendingPayment > 0 ? "text-amber-800" : "text-emerald-700"}`}>
          {formatPartyMoney(pendingPayment, symbol)}
        </p>
      </div>

      <div className="rounded-xl bg-indigo-50/60 border border-indigo-100 px-2.5 py-1.5">
        <p className="text-[9px] font-black text-indigo-500 uppercase tracking-wider">
          Open PO Value
        </p>
        <p className="text-xs font-extrabold text-indigo-700 mt-0.5">
          {formatPartyMoney(poRemainingValue, symbol)}
          {poCount > 0 && (
            <span className="ml-1 text-[9px] font-semibold text-indigo-400">
              ({poCount} PO{poCount === 1 ? "" : "s"})
            </span>
          )}
        </p>
      </div>
    </div>
  );
}

/**
 * Full accounting & PO breakdown section for ClientDetailsModal and VendorDetails.
 */
export function PartyFinancialDetailsSection({
  mode = "client",
  partyId,
  summary,
  symbol = "₹",
  loading = false,
}) {
  const isClient = mode === "client";
  const poRoute = isClient
    ? `/purchaseorder-data/client/${partyId}`
    : `/purchaseorder-data/vendor/${partyId}`;

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
      <div className="flex items-center justify-between gap-2.5 px-4 py-3 border-b border-slate-100 bg-slate-50">
        <div className="flex items-center gap-2">
          <TrendingUp size={14} className="text-slate-500" />
          <p className="text-[10px] font-black text-slate-700 uppercase tracking-widest">
            {isClient ? "Earnings, Payments & PO Summary" : "Expense, Payments & PO Summary"}
          </p>
        </div>
        {partyId && (
          <Link
            to={poRoute}
            className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-600 hover:text-blue-800"
          >
            View POs <ArrowUpRight size={12} />
          </Link>
        )}
      </div>

      <div className="p-4">
        {loading ? (
          <p className="text-xs text-slate-400 py-3">Calculating accounting &amp; PO totals...</p>
        ) : !summary ? (
          <p className="text-xs text-slate-400 py-3">No financial transactions recorded for this company yet.</p>
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
              <p className="text-[10px] font-black text-slate-400 uppercase tracking-wider">
                {isClient ? "Total Earnings (Billed)" : "Total Expense"}
              </p>
              <p className="mt-1 text-base font-black text-slate-900">
                {formatPartyMoney(isClient ? summary.totalEarnings : summary.totalExpense, symbol)}
              </p>
              {isClient && (
                <p className="text-[10px] text-slate-500 mt-0.5">
                  Excl. Tax: {formatPartyMoney(summary.netRevenueExclTax, symbol)}
                </p>
              )}
            </div>

            <div className="rounded-xl border border-blue-200 bg-blue-50/50 px-3.5 py-2.5">
              <p className="text-[10px] font-black text-blue-600 uppercase tracking-wider flex items-center gap-1">
                <Banknote size={11} /> Total Payment
              </p>
              <p className="mt-1 text-base font-black text-blue-800">
                {formatPartyMoney(summary.totalPayment, symbol)}
              </p>
              <p className="text-[10px] text-blue-600/80 mt-0.5">
                {summary.invoiceCount || 0} invoice{(summary.invoiceCount || 0) === 1 ? "" : "s"}
                {summary.tdsAmount > 0 ? ` · TDS ${formatPartyMoney(summary.tdsAmount, symbol)}` : ""}
              </p>
            </div>

            <div className={`rounded-xl border px-3.5 py-2.5 ${summary.pendingPayment > 0 ? "border-amber-200 bg-amber-50/70" : "border-emerald-200 bg-emerald-50/60"}`}>
              <p className={`text-[10px] font-black uppercase tracking-wider flex items-center gap-1 ${summary.pendingPayment > 0 ? "text-amber-700" : "text-emerald-700"}`}>
                <Clock size={11} /> Pending Payment
              </p>
              <p className={`mt-1 text-base font-black ${summary.pendingPayment > 0 ? "text-amber-900" : "text-emerald-800"}`}>
                {formatPartyMoney(summary.pendingPayment, symbol)}
              </p>
              {summary.overdueAmount > 0 ? (
                <p className="text-[10px] text-rose-600 font-semibold mt-0.5 flex items-center gap-1">
                  <AlertCircle size={10} /> Overdue: {formatPartyMoney(summary.overdueAmount, symbol)}
                </p>
              ) : (
                <p className="text-[10px] text-slate-500 mt-0.5">No overdue balance</p>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5">
              <p className="text-[10px] font-black text-slate-400 uppercase tracking-wider flex items-center gap-1">
                <FileText size={11} /> Total PO Value
              </p>
              <p className="mt-1 text-sm font-black text-slate-800">
                {formatPartyMoney(summary.poTotalValue, symbol)}
              </p>
              <p className="text-[10px] text-slate-400 mt-0.5">
                {summary.poCount || 0} PO{(summary.poCount || 0) === 1 ? "" : "s"}
              </p>
            </div>

            <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 px-3.5 py-2.5">
              <p className="text-[10px] font-black text-indigo-600 uppercase tracking-wider">
                Remaining PO Value
              </p>
              <p className="mt-1 text-sm font-black text-indigo-800">
                {formatPartyMoney(summary.poRemainingValue, symbol)}
              </p>
              <p className="text-[10px] text-indigo-500 mt-0.5">
                {summary.openPoCount || 0} open PO{(summary.openPoCount || 0) === 1 ? "" : "s"}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5">
              <p className="text-[10px] font-black text-slate-400 uppercase tracking-wider">
                Accounting Ledger Balance
              </p>
              <p className="mt-1 text-sm font-black text-slate-800">
                {formatPartyMoney(summary.ledgerBalance, symbol)}
              </p>
              <p className="text-[10px] text-slate-400 mt-0.5">
                {isClient ? "Receivable subledger" : "Payable subledger"}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
