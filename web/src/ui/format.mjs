/**
 * 观微（Guanwei）展示格式化纯函数。
 * 所有数字输出保持确定性，不依赖地区设置。
 */

export const USD_RATE = 7.2;

function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function fmtNum(value) {
  const n = finiteOrNull(value);
  if (n === null) return '0';
  return Math.round(n).toLocaleString('en-US');
}

export function fmtMs(ms) {
  const n = finiteOrNull(ms);
  if (n === null) return '—';
  if (n >= 60000) return `${(n / 60000).toFixed(1)}m`;
  if (n >= 1000) return `${(n / 1000).toFixed(2)}s`;
  return `${Math.round(n)}ms`;
}

export function fmtTokens(tokens) {
  const n = finiteOrNull(tokens);
  if (n === null) return '0';
  if (n >= 1000000) return `${(n / 1000000).toFixed(2)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.round(n));
}

export function fmtBytes(bytes) {
  const n = finiteOrNull(bytes);
  if (n === null) return '—';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${Math.round(n)} B`;
}

export function convertFromCny(amountCny, currency = 'CNY') {
  const n = finiteOrNull(amountCny);
  if (n === null) return null;
  return currency === 'USD' ? n / USD_RATE : n;
}

export function fmtMoney(amountCny, currency = 'CNY') {
  const converted = convertFromCny(amountCny, currency);
  if (converted === null) return '未定价';
  const symbol = currency === 'USD' ? '$' : '¥';
  if (converted >= 100) return `${symbol}${converted.toFixed(0)}`;
  if (converted >= 10) return `${symbol}${converted.toFixed(1)}`;
  return `${symbol}${converted.toFixed(2)}`;
}

export function fmtSignedPct(delta) {
  const n = finiteOrNull(delta);
  if (n === null) return '—';
  const rounded = Math.round(n);
  return `${rounded > 0 ? '+' : ''}${rounded}%`;
}

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function formatClock(ms) {
  const n = finiteOrNull(ms);
  if (n === null) return '—';
  const d = new Date(n);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function formatDayClock(ms) {
  const n = finiteOrNull(ms);
  if (n === null) return '—';
  const d = new Date(n);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
