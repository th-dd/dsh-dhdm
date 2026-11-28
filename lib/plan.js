/**
 * 清理计划（纯函数）：把「勾选了哪几项」变成「要删哪些路径、哪些因为路径太长要降级」。
 *
 * 为什么不直接删：.dsh 整棵树在移除守卫名单里，原生删除也无法用 restore 恢复，
 * 所以必须先出预览清单，确认后再交给回收站。
 */

/** 回收站路径上限约 260 字符（Win32 MAX_PATH），留 20 字符给回收站内部后缀。 */
export const MAX_RECYCLE_PATH = 240;

/**
 * @typedef {{ key: string, path: string, bytes: number, files: number }} Candidate
 */

/**
 * @param {Candidate[]} candidates 已统计过体积的候选（非 cleanable 的会被跳过）
 * @param {string[]} selected 用户勾选的 key
 * @returns {{ delete: Candidate[], longPath: Candidate[], unknown: string[], bytes: number, files: number }}
 */
export function buildPlan(candidates, selected) {
  const wanted = new Set(Array.isArray(selected) ? selected : []);
  /** @type {Candidate[]} */
  const del = [];
  /** @type {Candidate[]} */
  const longPath = [];
  const unknown = [];
  const seen = new Set();

  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    if (!candidate || typeof candidate.key !== 'string') continue;
    if (seen.has(candidate.key)) continue;
    seen.add(candidate.key);
    if (!wanted.has(candidate.key)) continue;
    // sessions 只统计：即便被勾上也跳过。
    if (!isCleanable(candidate.key)) continue;
    if (typeof candidate.path !== 'string' || candidate.path === '') {
      unknown.push(candidate.key);
      continue;
    }
    if (candidate.path.length > MAX_RECYCLE_PATH) longPath.push(candidate);
    else del.push(candidate);
  }

  for (const key of wanted) if (!seen.has(key) && isCleanable(key)) unknown.push(key);

  return {
    delete: del,
    longPath,
    unknown,
    bytes: del.reduce((sum, item) => sum + (Number(item.bytes) || 0), 0),
    files: del.reduce((sum, item) => sum + (Number(item.files) || 0), 0),
  };
}

/** 只有这三种是允许删的；sessions 只统计。 */
export const CLEANABLE = Object.freeze(['cache', 'attachments']);
export const TRACKED = Object.freeze(['cache', 'attachments', 'sessions']);

/**
 * @param {string} key
 * @returns {boolean}
 */
export function isCleanable(key) {
  return CLEANABLE.includes(key);
}
