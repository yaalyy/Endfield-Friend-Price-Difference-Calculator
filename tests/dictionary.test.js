import { withFreshDictionary } from './helpers/dictionary-fixture.js';

export async function runDictionaryTests({ test, asyncTest, expect }) {
    return withFreshDictionary(async (D) => {
        const P = OcrParse;
        const M = OcrMerge;
        test('dictionary: UTF-8 BOM, CRLF, comments, blank lines and normalized duplicates', () =>
            expect(
                D.parse('\uFEFF# 说明\r\n 竹笋 \r\n\r\n竹笋\n　竹笋　\n商品Ａ\n商品A\n𬌗晶货组'),
                ['竹笋', '商品Ａ', '𬌗晶货组']
            ));
        test('name: preserves supplementary Han characters and counts code points', () =>
            expect(
                [P.cleanName(' 𬌗 晶货组。'), P.cjkCount('𬌗晶'), P.cleanName('𬌗')],
                ['𬌗晶货组', 2, null]
            ));
        const vocabulary = D.create(
            '竹笋\n冬虫夏笋货组\n龙泡泡浮空艇货组\n𬌗晶精制货组\n工业零件1货组'
        );
        test('dictionary: exact names preserved', () =>
            expect(vocabulary.resolve('冬虫夏笋货组').status, 'exact'));
        test('dictionary: unique long-name typo corrected', () =>
            expect(vocabulary.resolve('龙泡泡浮空廷货组'), {
                rawName: '龙泡泡浮空廷货组',
                name: '龙泡泡浮空艇货组',
                status: 'corrected',
                candidates: ['龙泡泡浮空艇货组']
            }));
        test('dictionary: rare Han typo corrected without breaking surrogate pairs', () =>
            expect(vocabulary.resolve('牙晶精制货组').name, '𬌗晶精制货组'));
        test('dictionary: short names require review even with the common suffix', () =>
            expect(D.create('竹笋货组').resolve('竹荀货组').status, 'suggested'));
        test('dictionary: an unrelated core sharing only the common suffix has no candidate', () =>
            expect(D.create('竹笋货组').resolve('苹果货组').candidates, []));
        test('dictionary: tied and close candidates are not automatically corrected', () => {
            expect(
                D.create('冬虫夏笋货组\n冬虫夏茶货组').resolve('冬虫夏荀货组').status,
                'suggested'
            );
            expect(
                D.create('龙泡泡浮空艇货组\n龙泡泡浮空大艇货组').resolve('龙泡泡浮空廷货组').status,
                'suggested'
            );
        });
        test('dictionary: omissions and numeric variants require review', () =>
            expect(
                [
                    vocabulary.resolve('龙泡泡浮艇货组').status,
                    vocabulary.resolve('工业零件2货组').status
                ],
                ['suggested', 'suggested']
            ));
        test('dictionary: unknown names and existing custom products are preserved', () =>
            expect(
                [
                    vocabulary.resolve('全新未知物品').name,
                    vocabulary.resolve('龙泡泡浮空廷货组', [{ name: '龙泡泡浮空廷货组' }]).status
                ],
                ['全新未知物品', 'exact']
            ));

        // Exercise the real asset URL from /tests/, as well as failure/retry and shared loading.
        const nativeFetch = window.fetch;
        const fixtureFetch = async () => new Response('竹笋\n龙泡泡浮空艇货组\n');
        await asyncTest(
            'dictionary: actual repository file loads relative to the script',
            async () => {
                const dict = D.create();
                const names = await dict.load();
                const response = await nativeFetch('../docs/data/product-names.txt', {
                    cache: 'no-cache'
                });
                expect(response.ok, true);
                expect(names, D.parse(await response.text()));
            }
        );
        await asyncTest(
            'dictionary: single-file additions, concurrent loads and successful caching',
            async () => {
                let requests = 0;
                try {
                    window.fetch = async (url, options) => {
                        requests++;
                        expect(new URL(url).pathname, '/docs/data/product-names.txt');
                        expect(options.cache, 'no-cache');
                        return new Response('𬌗晶精制货组\n新增珍稀商品货组\n');
                    };
                    const dict = D.create();
                    const first = dict.load();
                    const second = dict.load();
                    expect(first === second, true);
                    await Promise.all([first, second]);
                    await dict.load();
                    expect(requests, 1);
                    expect(dict.resolve('新增珍希商品货组').name, '新增珍稀商品货组');
                } finally {
                    window.fetch = nativeFetch;
                }
            }
        );
        await asyncTest(
            'dictionary: failed load preserves OCR and retries on the next session',
            async () => {
                const nativeWarn = console.warn;
                const warnings = [];
                try {
                    console.warn = (...args) => warnings.push(args);
                    window.fetch = async () => ({ ok: false, status: 503 });
                    const dict = D.create();
                    expect(await dict.load(), []);
                    expect(dict.resolve('龙泡泡浮空廷货组').name, '龙泡泡浮空廷货组');
                    expect(warnings.length, 1);
                    window.fetch = fixtureFetch;
                    await dict.load();
                    expect(dict.resolve('龙泡泡浮空廷货组').name, '龙泡泡浮空艇货组');
                } finally {
                    window.fetch = nativeFetch;
                    console.warn = nativeWarn;
                }
            }
        );
        await asyncTest('dictionary: aborted request settles and can be retried', async () => {
            const nativeTimer = window.setTimeout;
            const nativeWarn = console.warn;
            try {
                console.warn = () => {};
                window.setTimeout = (fn, ms) => nativeTimer(fn, ms === 5000 ? 0 : ms);
                window.fetch = (url, { signal }) =>
                    new Promise((resolve, reject) => {
                        signal.addEventListener(
                            'abort',
                            () => reject(new DOMException('timeout', 'AbortError')),
                            { once: true }
                        );
                    });
                const dict = D.create();
                expect(await dict.load(), []);
                window.fetch = fixtureFetch;
                window.setTimeout = nativeTimer;
                expect((await dict.load()).includes('竹笋'), true);
            } finally {
                window.fetch = nativeFetch;
                window.setTimeout = nativeTimer;
                console.warn = nativeWarn;
            }
        });
        await asyncTest(
            'rows: dictionary correction preserves raw text and prices; ambiguous names unchecked',
            async () => {
                try {
                    window.fetch = fixtureFetch;
                    await D.load();
                } finally {
                    window.fetch = nativeFetch;
                }
                const rows = M.buildRows(
                    [
                        { name: '龙泡泡浮空廷货组', price: 4346, discount: 117.3 },
                        { name: '竹荀', price: 1800, discount: -10 },
                        { name: '全新未知物品', price: 2000, discount: 0 }
                    ],
                    []
                );
                expect(
                    rows.map((r) => [r.name, r.checked]),
                    [
                        ['龙泡泡浮空艇货组', true],
                        ['竹荀', false],
                        ['全新未知物品', true]
                    ]
                );
                expect(
                    [rows[0].rawName, rows[0].price, rows[0].discount],
                    ['龙泡泡浮空廷货组', 4346, 117.3]
                );
                expect(rows[1].candidates.includes('竹笋'), true);
                expect(M.planImport(rows, [], 2000).additions.length, 2);
            }
        );
    });
}
