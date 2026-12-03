/**
 * 电商金额转换工具（全链路以整数「分」存储传输，严防 IEEE 754 浮点数精度资损）
 *
 * 典型反例：`Math.floor(19.99 * 100) === 1998`（因 `19.99 * 100 === 1998.9999999999998` 导致少算 1 分钱）
 */

/**
 * 将「元」（数字或字符串，如 `19.99` / `"19.99"`）安全转换为整数「分」（`1999`）
 */
export function yuanToCents(yuan: number | string): number {
  const num = typeof yuan === 'string' ? Number(yuan.trim()) : yuan;
  if (!Number.isFinite(num)) {
    throw new TypeError(`Invalid yuan amount: ${String(yuan)}`);
  }
  return Math.round(num * 100);
}

/**
 * 将整数「分」格式化为展示用「元」字符串（如 `1990` -> `"19.90"`，`5000` -> `"50"` 当 trimZero=true）
 */
export function centsToYuan(cents: number, options?: { trimTrailingZeros?: boolean }): string {
  const fixed = (cents / 100).toFixed(2);
  if (options?.trimTrailingZeros) {
    return fixed.replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
  }
  return fixed;
}
