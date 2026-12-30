/**
 * 观微（Guanwei）受控 DOM 构建与转义工具（ADR-005）。
 * 全部动态文本经转义或 textContent 写入，杜绝 HTML 拼接注入。
 */

const ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ESCAPE_MAP[ch]);
}

export const escAttr = esc;

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  const attrEntries = attrs && typeof attrs === 'object' ? Object.entries(attrs) : [];
  for (const [key, value] of attrEntries) {
    if (value === false || value === null || value === undefined) continue;
    if (key === 'class') {
      node.className = String(value);
    } else if (key === 'text') {
      node.textContent = String(value);
    } else if (key === 'dataset' && value && typeof value === 'object') {
      for (const [dataKey, dataValue] of Object.entries(value)) {
        if (dataValue !== undefined && dataValue !== null) node.dataset[dataKey] = String(dataValue);
      }
    } else if (key === 'on' && value && typeof value === 'object') {
      for (const [eventName, handler] of Object.entries(value)) {
        if (typeof handler === 'function') node.addEventListener(eventName, handler);
      }
    } else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'required' || key === 'readOnly') {
      node[key] = Boolean(value);
    } else if (value === true) {
      node.setAttribute(key, '');
    } else {
      node.setAttribute(key, String(value));
    }
  }
  const childList = Array.isArray(children) ? children : [children];
  for (const child of childList) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else {
      node.appendChild(child);
    }
  }
  return node;
}

export function clear(node) {
  while (node && node.firstChild) node.removeChild(node.firstChild);
}

export function safeBodyText(text) {
  return String(text ?? '').replace(/\r/g, '');
}
