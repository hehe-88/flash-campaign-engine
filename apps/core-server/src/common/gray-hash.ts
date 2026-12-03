/**
 * MurmurHash3 (32-bit) 一致性哈希实现与 UID 灰度分桶算法（核心壁垒模块 4）
 *
 * 为什么不能用 Math.random() 做灰度？
 * 随机分流会导致同一个用户刷新页面时在新老版本间反复横跳，体验割裂且污染 A/B 转化漏斗归因。
 *
 * 为什么要把 `slug` 作为盐值拼入 `${slug}:${uid}`？
 * 实现「正交实验层」：防止尾号固定的同一批用户在全平台所有活动中永远落在前 10% 实验桶。
 */
export function murmurHash3_32(key: string, seed = 0x9747b28c): number {
  let h1 = seed >>> 0;
  const remainder = key.length & 3;
  const bytes = key.length - remainder;
  const c1 = 0xcc9e2d51;
  const c2 = 0x1b873593;

  let i = 0;
  while (i < bytes) {
    let k1 =
      (key.charCodeAt(i) & 0xff) |
      ((key.charCodeAt(i + 1) & 0xff) << 8) |
      ((key.charCodeAt(i + 2) & 0xff) << 16) |
      ((key.charCodeAt(i + 3) & 0xff) << 24);
    i += 4;

    k1 = Math.imul(k1, c1);
    k1 = (k1 << 15) | (k1 >>> 17);
    k1 = Math.imul(k1, c2);

    h1 ^= k1;
    h1 = (h1 << 13) | (h1 >>> 19);
    h1 = (Math.imul(h1, 5) + 0xe6546b64) >>> 0;
  }

  let k1 = 0;
  if (remainder === 3) k1 ^= (key.charCodeAt(i + 2) & 0xff) << 16;
  if (remainder >= 2) k1 ^= (key.charCodeAt(i + 1) & 0xff) << 8;
  if (remainder >= 1) {
    k1 ^= key.charCodeAt(i) & 0xff;
    k1 = Math.imul(k1, c1);
    k1 = (k1 << 15) | (k1 >>> 17);
    k1 = Math.imul(k1, c2);
    h1 ^= k1;
  }

  h1 ^= key.length;
  h1 ^= h1 >>> 16;
  h1 = Math.imul(h1, 0x85ebca6b);
  h1 ^= h1 >>> 13;
  h1 = Math.imul(h1, 0xc2b2ae35);
  h1 ^= h1 >>> 16;

  return h1 >>> 0;
}

/**
 * 计算用户在指定活动页的稳定灰度桶号（返回值范围严格为整数 0 ~ 99）
 */
export function computeGrayBucket(slug: string, uid: string): number {
  return murmurHash3_32(`${slug}:${uid}`) % 100;
}

/**
 * 判断该用户是否命中灰度版本（当 grayRatio = 30 时，桶号 0 ~ 29 稳定命中灰度）
 */
export function shouldHitGrayRelease(
  slug: string,
  uid: string,
  grayReleaseId: string | null | undefined,
  grayRatio: number,
): boolean {
  if (!grayReleaseId || grayRatio <= 0) return false;
  if (grayRatio >= 100) return true;
  return computeGrayBucket(slug, uid) < grayRatio;
}
