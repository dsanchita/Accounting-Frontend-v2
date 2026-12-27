import React, { useEffect, useState } from "react";
import { Download, Eye, FileText, Image as ImageIcon, Loader2, X } from "lucide-react";
import { toast } from "react-toastify";
import { getPaymentProofBlobApi } from "../apis/invoice.api";

const isImageDoc = (doc) => {
  const mime = String(doc?.mimetype || "").toLowerCase();
  const name = String(doc?.originalName || doc?.filename || "").toLowerCase();
  return mime.startsWith("image/") || /\.(jpg|jpeg|png|webp|gif)$/i.test(name);
};

const isPdfDoc = (doc) => {
  const mime = String(doc?.mimetype || "").toLowerCase();
  const name = String(doc?.originalName || doc?.filename || "").toLowerCase();
  return mime === "application/pdf" || /\.pdf$/i.test(name);
};

/**
 * Displays clickable chips for payment proof attachments and previews/downloads them securely.
 */
const PaymentProofList = ({ companyId, paymentId, proofDocuments = [], compact = false }) => {
  const [loadingFilename, setLoadingFilename] = useState(null);
  const [previewState, setPreviewState] = useState(null);

  useEffect(() => {
    return () => {
      if (previewState?.url) {
        window.URL.revokeObjectURL(previewState.url);
      }
    };
  }, [previewState]);

  const docs = Array.isArray(proofDocuments) ? proofDocuments : [];
  if (docs.length === 0) {
    return (
      <span className="text-[10px] text-slate-400 italic">
        No proof attached
      </span>
    );
  }

  const closePreview = () => {
    if (previewState?.url) {
      window.URL.revokeObjectURL(previewState.url);
    }
    setPreviewState(null);
  };

  const handleOpenProof = async (doc, e) => {
    if (e) e.stopPropagation();
    if (!companyId || !paymentId || !doc?.filename) {
      toast.error("Proof metadata missing");
      return;
    }

    setLoadingFilename(doc.filename);
    try {
      const blob = await getPaymentProofBlobApi({
        companyId,
        paymentId,
        filename: doc.filename,
      });
      const blobUrl = window.URL.createObjectURL(blob);

      if (isImageDoc(doc) || isPdfDoc(doc)) {
        if (previewState?.url) {
          window.URL.revokeObjectURL(previewState.url);
        }
        setPreviewState({
          url: blobUrl,
          doc,
          isImage: isImageDoc(doc),
          isPdf: isPdfDoc(doc),
        });
      } else {
        const link = document.createElement("a");
        link.href = blobUrl;
        link.download = doc.originalName || doc.filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => window.URL.revokeObjectURL(blobUrl), 5000);
      }
    } catch (error) {
      console.error("Failed to open payment proof:", error);
      toast.error("Failed to load payment proof file");
    } finally {
      setLoadingFilename(null);
    }
  };

  return (
    <>
      <div className={`flex flex-wrap gap-1.5 ${compact ? "" : "mt-1"}`}>
        {docs.map((doc, idx) => {
          const isBusy = loadingFilename === doc.filename;
          const isImg = isImageDoc(doc);
          const label = doc.originalName || doc.filename || `Proof ${idx + 1}`;
          return (
            <button
              key={doc.filename || idx}
              type="button"
              onClick={(e) => handleOpenProof(doc, e)}
              disabled={isBusy}
              title={`View ${label}`}
              className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 hover:bg-indigo-100 transition disabled:opacity-50"
            >
              {isBusy ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : isImg ? (
                <ImageIcon className="h-3 w-3" />
              ) : (
                <FileText className="h-3 w-3" />
              )}
              <span className="max-w-[140px] truncate">{label}</span>
              <Eye className="h-2.5 w-2.5 opacity-75" />
            </button>
          );
        })}
      </div>

      {previewState && (
        <div
          className="fixed inset-0 z-[120] flex items-center justify-center bg-black/70 p-4"
          onClick={closePreview}
        >
          <div
            className="w-full max-w-3xl rounded-xl bg-white shadow-2xl overflow-hidden border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 bg-slate-50">
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-800 truncate">
                  {previewState.doc.originalName || previewState.doc.filename}
                </p>
                <p className="text-[11px] text-slate-500">
                  Payment Proof Document
                </p>
              </div>
              <div className="flex items-center gap-2">
                <a
                  href={previewState.url}
                  download={previewState.doc.originalName || previewState.doc.filename}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download
                </a>
                <button
                  type="button"
                  onClick={closePreview}
                  className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="max-h-[78vh] overflow-auto bg-slate-900/5 p-4 flex items-center justify-center">
              {previewState.isImage ? (
                <img
                  src={previewState.url}
                  alt={previewState.doc.originalName || "Payment Proof"}
                  className="max-h-[70vh] max-w-full rounded-lg object-contain shadow"
                />
              ) : (
                <iframe
                  src={previewState.url}
                  title={previewState.doc.originalName || "Payment Proof PDF"}
                  className="w-full h-[70vh] rounded-lg border bg-white"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default PaymentProofList;
