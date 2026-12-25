/**
 * 页面骨架（界面显示完整性规范）
 *
 * 每个页面只允许一个纵向滚动所有者，避免「内容超出但无处可滚」：
 *   mode="scroll"（A 型）：工具条与吸底操作区固定，正文放进唯一的 .page-scroll 滚动区。
 *     适用于表单、设置、导入、报告录入等纵向内容页。
 *   mode="split"（B 型）：正文是一个分栏容器，左右栏各自 overflow:auto。
 *     适用于检索、列表、数据库等需要左右对照的页面。
 *
 * 规则：
 *   1. 页面根节点必须使用本组件（或显式加上 page-a / page-b 类）；
 *   2. 禁止再用 `.content:has(...) { overflow:hidden }` 猜测页面是否需要滚动；
 *   3. 禁止给页面容器写死大于 320px 的 min-height，高度由 flex + min-height:0 分配。
 */
import type { ReactNode } from 'react';

interface PageShellProps {
  /** scroll = 整页滚动（A 型，默认）；split = 分栏各自滚动（B 型） */
  mode?: 'scroll' | 'split';
  /** 固定在滚动区外的工具条 / 筛选条 */
  toolbar?: ReactNode;
  /** 吸底操作区（主按钮常驻可见），仅 A 型生效 */
  footer?: ReactNode;
  /** 追加类名（沿用页面既有根节点类，避免破坏既有样式选择器） */
  className?: string;
  children: ReactNode;
}

export function PageShell({ mode = 'scroll', toolbar, footer, className, children }: PageShellProps) {
  const rootClass = `page-${mode === 'split' ? 'b' : 'a'}${className ? ` ${className}` : ''}`;
  if (mode === 'split') {
    return (
      <section className={rootClass}>
        {toolbar ? <div className="page-toolbar">{toolbar}</div> : null}
        <div className="page-body">{children}</div>
        {footer ? <div className="page-footer">{footer}</div> : null}
      </section>
    );
  }
  return (
    <section className={rootClass}>
      {toolbar ? <div className="page-toolbar">{toolbar}</div> : null}
      <div className="page-scroll">{children}</div>
      {footer ? <div className="page-footer">{footer}</div> : null}
    </section>
  );
}

/** 宽表横向滚动容器：列多时横向滚动，避免压缩列宽或截断内容 */
export function TableScroll({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={`table-scroll${className ? ` ${className}` : ''}`}>{children}</div>;
}
