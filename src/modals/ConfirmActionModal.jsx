import React, { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Loader2, RotateCcw, X } from "lucide-react";

/**
 * Compact confirmation popup modal for PO/Invoice creation and reversal requests.
 */
const ConfirmActionModal = ({
  open,
  onClose,
  onConfirm,
  title = "Confirm Action",
  message = "Are you sure you want to proceed?",
  details = [],
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  tone = "primary", // "primary" | "danger" | "amber"
  loading = false,
  requireReason = false,
  reasonLabel = "Reason",
  reasonPlaceholder = "Enter reason...",
}) => {
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState("");

  useEffect(() => {
    if (open) {
      setReason("");
      setReasonError("");
    }
  }, [open]);

  if (!open) return null;

  const toneConfig = {
    primary: {
      iconBg: "bg-blue-50 border-blue-200 text-blue-600",
      Icon: CheckCircle2,
      btnCls: "bg-blue-600 hover:bg-blue-700 text-white",
    },
    amber: {
      iconBg: "bg-amber-50 border-amber-200 text-amber-600",
      Icon: AlertCircle,
      btnCls: "bg-amber-600 hover:bg-amber-700 text-white",
    },
    danger: {
      iconBg: "bg-red-50 border-red-200 text-red-600",
      Icon: RotateCcw,
      btnCls: "bg-red-600 hover:bg-red-700 text-white",
    },
  };

  const activeTone = toneConfig[tone] || toneConfig.primary;
  const IconComp = activeTone.Icon;

  const handleConfirmClick = () => {
    if (requireReason && !reason.trim()) {
      setReasonError("Please provide a reason before submitting.");
      return;
    }
    onConfirm?.(reason.trim());
  };

  return (
    <div
      className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-900/55 backdrop-blur-xs p-4"
      onClick={() => !loading && onClose?.()}
    >
      <div
        className="w-full max-w-md rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden animate-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between px-5 pt-5 pb-3">
          <div className="flex items-center gap-3">
            <div className={`p-2.5 rounded-xl border ${activeTone.iconBg} shrink-0`}>
              <IconComp className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-slate-900">{title}</h3>
              <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">{message}</p>
            </div>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {Array.isArray(details) && details.length > 0 && (
          <div className="mx-5 my-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 space-y-1.5">
            {details.map((row, idx) => (
              <div key={idx} className="flex items-center justify-between text-xs gap-3">
                <span className="text-slate-500 font-medium">{row.label}</span>
                <span className="text-slate-800 font-bold text-right truncate max-w-[230px]">{row.value}</span>
              </div>
            ))}
          </div>
        )}

        {requireReason && (
          <div className="px-5 pt-2 pb-1">
            <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
              {reasonLabel} <span className="text-red-500">*</span>
            </label>
            <textarea
              rows={2}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (reasonError) setReasonError("");
              }}
              placeholder={reasonPlaceholder}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/25 focus:border-blue-500"
            />
            {reasonError && (
              <p className="text-[11px] text-red-600 mt-1 font-medium">{reasonError}</p>
            )}
          </div>
        )}

        <div className="flex items-center justify-end gap-2.5 px-5 py-4 bg-slate-50/70 border-t border-slate-100 mt-3">
          <button
            type="button"
            disabled={loading}
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-600 hover:bg-slate-100 disabled:opacity-50 transition"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={handleConfirmClick}
            className={`px-4 py-2 rounded-xl text-xs font-bold shadow-sm inline-flex items-center gap-1.5 disabled:opacity-60 transition ${activeTone.btnCls}`}
          >
            {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

export default ConfirmActionModal;
