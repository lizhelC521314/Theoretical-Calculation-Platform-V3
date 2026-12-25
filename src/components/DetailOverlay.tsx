/**
 * 长文本详情浮层：报错、解析/校验明细等「过程输出」类内容，
 * 内联展示会撑破版面，这里统一收进居中浮层（独立滚动，点空白或「关闭」收起）。
 * 与 CAE_AI 执行日志浮层共用 .exec-log-* 样式。
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react';

interface DetailOverlayProps {
  open: boolean;
  title: string;
  text: string;
  onClose: () => void;
}

export function DetailOverlay({ open, title, text, onClose }: DetailOverlayProps) {
  const bodyRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    if (open && bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [open]);

  if (!open) return null;
  return (
    <div className="exec-log-overlay" onClick={onClose}>
      <div className="exec-log-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="exec-log-head">
          <b>{title}</b>
          <div className="exec-bar-actions">
            <button className="btn-ghost sm" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>
        <pre className="exec-log detail-log" ref={bodyRef}>
          {text}
        </pre>
      </div>
    </div>
  );
}

/**
 * 报错/校验提示：短文本仍然内联；超过一行或较长时只保留首行摘要，
 * 通过「查看详情」在浮层里看完整内容。
 */
export function ErrorNotice({ message, style }: { message: string; style?: CSSProperties }) {
  const [open, setOpen] = useState(false);
  if (!message) return null;
  const needDetail = message.length > 80 || message.includes('\n');
  if (!needDetail) {
    return (
      <div className="login-error" style={style}>
        {message}
      </div>
    );
  }
  const firstLine = message.split('\n')[0];
  return (
    <>
      <div className="login-error error-notice" style={style}>
        <span className="error-notice-text" title={message}>
          {firstLine}
        </span>
        <button type="button" className="btn-link" onClick={() => setOpen(true)}>
          查看详情
        </button>
      </div>
      <DetailOverlay open={open} title="详情" text={message} onClose={() => setOpen(false)} />
    </>
  );
}
