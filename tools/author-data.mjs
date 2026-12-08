/**
 * P1-1 作者与发布方实体 —— 单一事实来源。
 *
 * 只放**可验证**的事实。schema.org 的 Person/Organization 是 E-E-A-T 的核心信号，
 * 但指向不存在的档案比不写更糟（Google 明确把无法验证的 sameAs 当负面信号）。
 *
 * 可验证依据：
 *   - /about 页写明运营者姓名与所在地
 *   - https://github.com/eyetoolkit 是真实存在的 GitHub 组织（仓库公开）
 *   - 每个子站的 /about 页都是该站运营者说明
 */

export const PERSON = {
  name: 'Jim',
  // 不写 jobTitle / alumniOf —— 无可验证来源，不编造
  sameAs: ['https://github.com/eyetoolkit'],
};

export const SITES = [
  { pkg: 'site-main',      origin: 'https://mquickcalc.com',         name: 'mQuickCalc' },
  { pkg: 'site-finance',   origin: 'https://finance.mquickcalc.com', name: 'mQuickCalc Finance' },
  { pkg: 'site-health',    origin: 'https://health.mquickcalc.com',  name: 'mQuickCalc Health' },
  { pkg: 'site-insurance', origin: 'https://cover.mquickcalc.com',   name: 'mQuickCalc Cover' },
];

/** 某站点的 Organization 实体（publisher） */
export function organizationFor(site) {
  return {
    '@type': 'Organization',
    '@id': site.origin + '/#organization',
    name: site.name,
    url: site.origin + '/',
    logo: {
      '@type': 'ImageObject',
      url: site.origin + '/favicon.svg',
    },
    sameAs: ['https://github.com/eyetoolkit'],
  };
}

/** 某站点的 Person 实体（author）。url 指向该站 /about —— 该页确实存在且写明运营者。 */
export function personFor(site) {
  return {
    '@type': 'Person',
    '@id': site.origin + '/#person',
    name: PERSON.name,
    url: site.origin + '/about',
    sameAs: PERSON.sameAs,
  };
}
