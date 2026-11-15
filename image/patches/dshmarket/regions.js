/**
 * Download routes for the hardened image (replaces dshmarket's lib/regions.js).
 *
 * One route only: the official npm registry and direct GitHub. There is no
 * alternative region, no npm mirror, no GitHub prefix proxy, and no
 * environment variable or saved setting that can add one. The exports keep
 * upstream's names and shapes so the rest of the package is unchanged.
 */
export const REGIONS = ['global'];
export function asRegion(value) {
    return value === 'global' ? 'global' : null;
}
export const DEFAULT_NPM_REGISTRY = 'https://registry.npmjs.org';
// Used only when the operator opts in to the online catalog
// (DSH_MARKET_ONLINE_CATALOG=1); the image otherwise reads the baked catalog.
const CATALOG_OFFICIAL = 'https://awesome-dsh-plugin.com/plugins.json';
function override(env, name) {
    const raw = env[name];
    return raw !== undefined && raw.trim() !== '' ? raw.trim().replace(/\/+$/, '') : null;
}
export function normalizeGithubProxy(_value) {
    return null;
}
export function setCustomGithubProxy(_proxy) { }
// Reported as operator-managed so the market UI never offers the setting.
export function githubProxyManaged(_env = process.env) {
    return true;
}
export function rememberGithubRoute(_service, _route) { }
export function resetGithubRoutePreferences() { }
export function routesFor(_region, env = process.env) {
    const catalog = override(env, 'DSHM_REGISTRY_URL');
    return {
        npmRegistry: DEFAULT_NPM_REGISTRY,
        githubProxy: null,
        githubRoutes: { git: [null], raw: [null], avatar: [null] },
        catalog: [{ kind: 'url', url: catalog ?? CATALOG_OFFICIAL }],
    };
}
export function githubRoutesFor(_service, _region, _env) {
    return [null];
}
export function activeRegion() {
    return 'global';
}
export function setActiveRegion(_region) { }
export function throughProxy(_proxy, url) {
    return url;
}
