/**
 * Region probe for the hardened image (replaces dshmarket's
 * lib/region-probe.js). There is only one region, so nothing is probed and
 * no network request is made.
 */
export async function probeRegion(_timeoutMs, _env) {
    return 'global';
}
export async function resolveRegion(_stored, _timeoutMs, _env) {
    return { region: 'global', probed: false };
}
