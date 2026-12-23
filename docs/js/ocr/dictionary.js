// Shared, read-only OCR vocabulary. Maintain names in data/product-names.txt.
(function (root) {
    'use strict';
    const P = root.OcrParse || (typeof require !== 'undefined' ? require('./parse.js') : null);
    // Resolve against this script, including when the site is hosted under a repository subpath.
    const script = typeof document !== 'undefined' && document.currentScript;
    const url = script ? new URL('../../data/product-names.txt', script.src).href : null;
    const normalize = value => P.toHalfWidth(value).replace(/\s/g, '');

    function parse(text) {
        const names = new Map();
        for (const line of String(text || '').replace(/^\uFEFF/, '').split(/\r\n?|\n/)) {
            const name = line.trim(), key = normalize(name);
            if (key && !name.startsWith('#') && !names.has(key)) names.set(key, name);
        }
        return [...names.values()];
    }

    function distance(a, b) {
        a = Array.from(a); b = Array.from(b);
        const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
        for (let i = 1; i <= a.length; i++) {
            let diag = prev[0];
            prev[0] = i;
            for (let j = 1; j <= b.length; j++) {
                const old = prev[j];
                prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
                diag = old;
            }
        }
        return prev[b.length];
    }

    function compare(a, b) {
        // A shared generic suffix must not make unrelated short names look reliable.
        if (a.endsWith('货组') && b.endsWith('货组')) {
            a = a.slice(0, -2); b = b.slice(0, -2);
        }
        const length = Math.max(Array.from(a).length, Array.from(b).length);
        return { score: length ? 1 - distance(a, b) / length : 0, a, b };
    }

    function create(text = '') {
        let names = parse(text), loading = null;

        function resolve(value, products = []) {
            const rawName = String(value || '').trim(), key = normalize(rawName);
            const result = (name, status, candidates = []) => ({ rawName, name, status, candidates });
            if (!key) return result(rawName, 'unknown');
            // A user's existing exact name always wins, including custom names outside the file.
            const existing = products.find(p => normalize(p.name) === key);
            if (existing) return result(existing.name, 'exact');
            const exact = names.find(name => normalize(name) === key);
            if (exact) return result(exact, rawName === exact ? 'exact' : 'corrected');

            const pool = new Map(names.map(name => [normalize(name), { name, dictionary: true }]));
            for (const product of products) {
                const productKey = normalize(product.name);
                if (productKey && !pool.has(productKey)) pool.set(productKey, { name: product.name, dictionary: false });
            }
            const ranked = [...pool.entries()].map(([normalized, entry]) => ({
                ...entry, ...compare(key, normalized), distance: distance(key, normalized)
            })).filter(entry => entry.score >= 0.5).sort((a, b) => b.score - a.score || a.distance - b.distance);
            if (!ranked.length) return result(rawName, 'unknown');
            const best = ranked[0], next = ranked[1];
            // Only one Han substitution in a sufficiently long name, with a clear lead, is automatic.
            // Insertions, omissions, short names, model numbers and ties remain suggestions.
            const reliable = best.dictionary && best.distance === 1 &&
                Array.from(best.a).length >= 4 && Array.from(best.a).length === Array.from(best.b).length &&
                /^\p{Script=Han}+$/u.test(best.a) && /^\p{Script=Han}+$/u.test(best.b) &&
                (!next || best.score - next.score >= 0.15 - Number.EPSILON);
            return result(reliable ? best.name : rawName, reliable ? 'corrected' : 'suggested', ranked.slice(0, 3).map(entry => entry.name));
        }

        function load() {
            if (!loading) {
                const abort = new AbortController();
                const timer = setTimeout(() => abort.abort(), 5000);
                loading = Promise.resolve().then(async () => {
                    try {
                        const response = await root.fetch(url, { cache: 'no-cache', signal: abort.signal });
                        if (!response.ok) throw new Error('HTTP ' + response.status);
                        names = parse(await response.text());
                        return names.slice();
                    } catch (error) {
                        loading = null; // A later OCR session may retry after a transient failure.
                        console.warn('商品词典加载失败，本次继续使用原始识别文字和已有商品候选。', error);
                        return names.slice();
                    } finally {
                        clearTimeout(timer);
                    }
                });
            }
            return loading;
        }
        return { resolve, load };
    }

    const api = { parse, create, ...create() };
    root.OcrDictionary = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
