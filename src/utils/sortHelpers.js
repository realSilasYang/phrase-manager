import { getLocale } from '../locales'

const collatorCache = new Map()

function getTitleCollator(locale) {
    const key = locale || getLocale() || 'zh-CN'
    let collator = collatorCache.get(key)
    if (!collator) {
        collator = new Intl.Collator(key, { numeric: true, sensitivity: 'base' })
        collatorCache.set(key, collator)
    }
    return collator
}

/**
 * 常用语排序辅助函数
 * @param {Object} a - 第一个常用语对象
 * @param {Object} b - 第二个常用语对象
 * @param {string} sortType - 排序类型
 * @param {string} [locale] - 当前语言代码
 * @returns {number} 排序比较结果
 */
export function sortPhrases(a, b, sortType, locale) {
    const fallbackOrder = () => (Number(a.排序) || 0) - (Number(b.排序) || 0)
    switch (sortType) {
        case 'usage-desc':
            return ((Number(b.使用次数) || 0) - (Number(a.使用次数) || 0)) || fallbackOrder()
        case 'usage-asc':
            return ((Number(a.使用次数) || 0) - (Number(b.使用次数) || 0)) || fallbackOrder()
        case 'created-desc':
            return ((Number(b.创建时间) || 0) - (Number(a.创建时间) || 0)) || fallbackOrder()
        case 'created-asc':
            return ((Number(a.创建时间) || 0) - (Number(b.创建时间) || 0)) || fallbackOrder()
        case 'updated-desc':
            return ((Number(b.更新时间) || 0) - (Number(a.更新时间) || 0)) || fallbackOrder()
        case 'updated-asc':
            return ((Number(a.更新时间) || 0) - (Number(b.更新时间) || 0)) || fallbackOrder()
        case 'title-asc':
            return getTitleCollator(locale).compare(String(a.标题 || ''), String(b.标题 || '')) || fallbackOrder()
        case 'title-desc':
            return getTitleCollator(locale).compare(String(b.标题 || ''), String(a.标题 || '')) || fallbackOrder()
        default: // 未知类型按自定义顺序处理。
            return fallbackOrder()
    }
}
