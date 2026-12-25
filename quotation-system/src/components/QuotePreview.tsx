import { useMemo } from 'react';
import type { Quote, Settings } from '../types';
import { buildQuoteHtml } from '../quoteDoc';

export function QuotePreview({
  quote,
  settings,
  logoDataUrl,
  exporting,
  onClose,
  onExport,
}: {
  quote: Quote;
  settings: Settings;
  logoDataUrl: string;
  exporting: boolean;
  onClose: () => void;
  onExport: (q: Quote, kind: 'xlsx' | 'pdf') => void;
}) {
  const html = useMemo(() => buildQuoteHtml(quote, settings, logoDataUrl), [quote, settings, logoDataUrl]);

  return (
    <div className="modal-overlay preview-overlay" onMouseDown={onClose}>
      <div className="preview-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="preview-head">
          <div className="preview-title">
            <b>{quote.quoteNo}</b>
            <span>{quote.customerName || '未选择客户'}</span>
            <em>{quote.version}</em>
          </div>
          <div className="preview-actions">
            <button className="btn-secondary sm" disabled={exporting} onClick={() => onExport(quote, 'xlsx')}>
              导出 Excel
            </button>
            <button className="btn-primary sm" disabled={exporting} onClick={() => onExport(quote, 'pdf')}>
              导出 PDF
            </button>
            <button className="icon-btn" onClick={onClose} aria-label="关闭">
              ×
            </button>
          </div>
        </div>
        <iframe className="preview-frame" title="报价单预览" srcDoc={html} />
      </div>
    </div>
  );
}
