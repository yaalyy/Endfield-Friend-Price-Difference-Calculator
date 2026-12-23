import { runSuites } from './helpers/test-runner.js';
import { withFreshDictionary } from './helpers/dictionary-fixture.js';
import { runDictionaryTests } from './dictionary.test.js';

function runParsingTests({ test, expect }, parse) {
    test('price: plain', () => expect(parse.parsePrice('1367'), 1367));
    test('price: thousands comma & full width', () => expect(parse.parsePrice('１,３６７'), 1367));
    test('price: OCR confusions', () => expect(parse.parsePrice('l3O7'), 1307));
    test('price: currency icon noise', () => expect(parse.parsePrice('¥1367'), 1367));
    test('price: rejects text', () => expect(parse.parsePrice('竹笋'), null));
    test('price: rejects single digit', () => expect(parse.parsePrice('7'), null));
    test('price: rejects empty', () => expect(parse.parsePrice(''), null));
    test('discount: negative with minus', () => expect(parse.parseDiscount('-31.6%'), -31.6));
    test('discount: unicode minus', () => expect(parse.parseDiscount('−31.6%'), -31.6));
    test('discount: plus', () => expect(parse.parseDiscount('+12.5%'), 12.5));
    test('discount: arrows', () =>
        expect([parse.parseDiscount('▲8%'), parse.parseDiscount('▼8%')], [8, -8]));
    test('discount: color sign only', () =>
        expect([parse.parseDiscount('31.6%', -1), parse.parseDiscount('31.6%', 1)], [-31.6, 31.6]));
    test('discount: no sign info -> null', () => expect(parse.parseDiscount('31.6%'), null));
    test('discount: text/color conflict -> null', () =>
        expect(parse.parseDiscount('+31.6%', -1), null));
    test('discount: zero needs no sign', () => expect(parse.parseDiscount('0%'), 0));
    test('discount: requires percent', () => expect(parse.parseDiscount('-31.6'), null));
    test('discount: positive increases can reach and exceed 100 percent', () =>
        expect(
            ['+100%', '+153%', '▲157.8%', '+1234.5%'].map((text) => parse.parseDiscount(text)),
            [100, 153, 157.8, 1234.5]
        ));
    test('discount: large increases from color and pill fallback', () =>
        expect(
            [
                parse.parseDiscount('153%', 1),
                parse.parseDiscount('157.8', 1, { requirePercent: false }),
                parse.parseDiscount('＋１５３．０％')
            ],
            [153, 157.8, 153]
        ));
    test('discount: rejects decreases of 100 percent or more', () =>
        expect(
            [
                parse.parseDiscount('-99.9%'),
                parse.parseDiscount('-100%'),
                parse.parseDiscount('-153%'),
                parse.parseDiscount('153%', -1)
            ],
            [-99.9, null, null, null]
        ));
    test('discount: large increases still require an unambiguous sign', () =>
        expect([parse.parseDiscount('153%'), parse.parseDiscount('+153%', -1)], [null, null]));
    test('discount: rejects overflow', () =>
        expect(parse.parseDiscount('+' + '9'.repeat(400) + '%'), null));
    test('discount: rejects two decimals', () => expect(parse.parseDiscount('-3.16%'), null));
    test('discount: full width', () => expect(parse.parseDiscount('－３１．６％'), -31.6));
    test('discount: misread arrow prefix uses color', () =>
        expect(
            [
                parse.parseDiscount('V31.6%', -1),
                parse.parseDiscount('A12%', 1),
                parse.parseDiscount('了10%', -1),
                parse.parseDiscount('A12%')
            ],
            [-31.6, 12, -10, null]
        ));
    test('discount: O as zero', () => expect(parse.parseDiscount('-1O.5%'), -10.5));
    test('name: cleans spaces/punct', () =>
        expect(parse.cleanName(' 冬虫 夏笋 货组。'), '冬虫夏笋货组'));
    test('name: too short -> null', () => expect(parse.cleanName('冬'), null));
}

function runPairingTests({ test, expect }, parse, pair) {
    const word = (text, x0, y0, x1, y1, confidence = 90) => ({
        text,
        bbox: { x0, y0, x1, y1 },
        confidence
    });
    // 两行三列卡片：名称条在下方，价格与折扣在名称上方
    const grid = [];
    const cards = [
        ['冬虫夏笋货组', '1367', '-31.6%'],
        ['锚点矿石', '2240', '+12%'],
        ['竹笋', '1800', '-10%'],
        ['工业零件', '2100', '+5%'],
        ['精炼铁锭', '1950', '-2.5%'],
        ['荧光苔藓', '2400', '+20%']
    ];
    cards.forEach(([name, price, disc], i) => {
        const col = i % 3;
        const row = Math.floor(i / 3);
        const x = 100 + col * 400;
        const y = 100 + row * 500;
        grid.push({
            words: [
                word(price, x + 40, y + 300, x + 160, y + 340),
                word(disc, x + 200, y + 300, x + 320, y + 340)
            ]
        });
        grid.push({ words: [word(name, x + 20, y + 380, x + 340, y + 420)] });
    });
    test('pair: grid matches each card', () => {
        const items = pair.pairFields(grid).map(({ name, price, discount }) => ({
            name,
            price,
            discount
        }));
        expect(
            items,
            cards.map(([name, price, disc]) => ({
                name,
                price: Number(price),
                discount: parse.parseDiscount(disc)
            }))
        );
    });
    test('pair: no cross-card price when one card misses price', () => {
        const lines = grid.map((l) => ({ words: l.words.filter((w) => w.text !== '2240') }));
        const items = pair.pairFields(lines);
        expect(items[1].price, null);
        expect(items[0].price, 1367);
        expect(items[2].price, 1800);
    });
    test('pair: tokenize merges split name words', () => {
        const tokens = pair.tokenize([
            { words: [word('冬虫', 0, 0, 60, 30), word('夏笋货组', 64, 0, 180, 30)] }
        ]);
        expect(
            tokens.map((t) => [t.type, t.text]),
            [['name', '冬虫夏笋货组']]
        );
    });
    test('pair: sign word joins following discount', () => {
        const tokens = pair.tokenize([
            { words: [word('-', 0, 0, 10, 30), word('31.6%', 14, 0, 90, 30)] }
        ]);
        expect(
            tokens.map((t) => [t.type, t.text]),
            [['discount', '-31.6%']]
        );
    });
    test('pair: color sign used when text has none', () => {
        const lines = [
            { words: [word('1367', 40, 300, 160, 340), word('31.6%', 200, 300, 320, 340)] },
            { words: [word('冬虫夏笋货组', 20, 380, 340, 420)] }
        ];
        const items = pair.pairFields(lines, () => -1);
        expect(items[0].discount, -31.6);
    });
    test('pair: large increase keeps its matching price', () => {
        const lines = [
            { words: [word('5060', 40, 300, 160, 340), word('153%', 200, 300, 320, 340)] },
            { words: [word('选剑铸炉货组', 20, 380, 340, 420)] }
        ];
        const items = pair.pairFields(lines, () => 1).map(({ name, price, discount }) => ({
            name,
            price,
            discount
        }));
        expect(items, [{ name: '选剑铸炉货组', price: 5060, discount: 153 }]);
    });
    test('pair: placeholder name still pairs values', () => {
        const lines = [
            { words: [word('2400', 40, 300, 160, 340), word('+20%', 200, 300, 320, 340)] },
            {
                words: [
                    {
                        text: '',
                        bbox: { x0: 20, y0: 380, x1: 340, y1: 420 },
                        confidence: 0,
                        placeholder: true
                    }
                ]
            }
        ];
        const items = pair.pairFields(lines).map(({ name, price, discount }) => ({
            name,
            price,
            discount
        }));
        expect(items, [{ name: null, price: 2400, discount: 20 }]);
    });
    test('pair: split digit words merge (385 + 3 -> 3853)', () => {
        const lines = [
            { words: [word('385', 176, 263, 224, 283)] },
            { words: [word('3', 227, 263, 241, 283)] },
            { words: [word('龙泡泡浮空艇货组', 60, 316, 240, 336)] }
        ];
        expect(pair.pairFields(lines)[0].price, 3853);
    });
    test('pair: digits of neighbouring cards stay separate', () => {
        const lines = [
            { words: [word('1865', 180, 565, 240, 586), word('1094', 396, 565, 458, 585)] }
        ];
        const merged = pair.mergeDigitWords(lines)
            .flatMap((l) => l.words)
            .map((wd) => wd.text)
            .sort();
        expect(merged, ['1094', '1865']);
    });
    test('pair: empty input', () => expect(pair.pairFields([]), []));
    test('colorSign: red/green/gray', () => {
        const fill = (r, g, b, n = 100) => {
            const a = [];
            for (let i = 0; i < n; i++) {
                a.push(r, g, b, 255);
            }
            return a;
        };
        expect(
            [
                pair.colorSign(fill(220, 40, 50)),
                pair.colorSign(fill(30, 180, 90)),
                pair.colorSign(fill(128, 128, 128))
            ],
            [1, -1, 0]
        );
    });
}

function runMergingTests({ test, expect }, parse, merge) {
    const products = [
        { name: '冬虫夏笋货组', basePrice: 2000, discount: 0 },
        { name: '竹笋', basePrice: 1500, discount: 3 }
    ];
    test('discount validation: positive upper limit removed, invalid values rejected', () =>
        expect(
            [
                -100,
                -99.9,
                0,
                100,
                153,
                157.8,
                1234.5,
                '',
                '153',
                null,
                undefined,
                NaN,
                Infinity,
                -Infinity
            ].map(merge.isValidDiscount),
            [
                false,
                true,
                true,
                true,
                true,
                true,
                true,
                false,
                false,
                false,
                false,
                false,
                false,
                false
            ]
        ));
    test('match: exact', () => expect(merge.matchProduct('竹笋', products).exactIndex, 1));
    test('match: near candidates, no silent replace', () => {
        const m = merge.matchProduct('冬虫夏笋货组。', products);
        expect([m.exactIndex, m.candidates], [-1, ['冬虫夏笋货组']]);
    });
    test('match: empty library', () =>
        expect(merge.matchProduct('竹笋', []), { exactIndex: -1, candidates: [] }));
    test('rows: checked only when name and discount valid', () => {
        const rows = merge.buildRows(
            [
                { name: '竹笋', price: null, discount: -5 },
                { name: '竹笋2', price: 1000, discount: null },
                { name: null, price: 1000, discount: 2 }
            ],
            products
        );
        expect(
            rows.map((r) => r.checked),
            [true, false, false]
        );
        expect(rows[1].discount, '');
    });
    test(
        'rows: recognized and manually filled large ' +
            'increases can be imported without a price',
        () => {
            const rows = merge.buildRows(
                [
                    { name: '冬虫夏笋货组', price: 5060, discount: parse.parseDiscount('+153%') },
                    { name: '新商品', price: null, discount: null }
                ],
                products
            );
            expect(
                rows.map((r) => r.checked),
                [true, false]
            );
            rows[1].discount = 153;
            rows[1].checked = true;
            expect(merge.rowErrors(rows), {});
            expect(merge.planImport(rows, products, 2000), {
                updates: [{ index: 0, discount: 153 }],
                additions: [{ name: '新商品', basePrice: 2000, discount: 153 }]
            });
            expect(merge.priceMismatch(rows[0], products, 2000), false);
            expect(merge.priceMismatch({ ...rows[0], price: 2000 }, products, 2000), true);
        }
    );
    test('errors: duplicate names among checked rows', () => {
        const rows = [
            { id: 0, checked: true, name: 'A', discount: 1 },
            { id: 1, checked: true, name: 'A ', discount: 2 },
            { id: 2, checked: false, name: 'A', discount: 2 }
        ];
        expect(merge.rowErrors(rows), { 0: '名称重复', 1: '名称重复' });
    });
    test('errors: invalid discount & empty name', () => {
        const rows = [
            { id: 0, checked: true, name: 'A', discount: '' },
            { id: 1, checked: true, name: ' ', discount: 1 }
        ];
        expect(merge.rowErrors(rows), { 0: '折扣无效', 1: '请填写名称' });
    });
    test('plan: update keeps basePrice, add uses default, unchecked ignored', () => {
        const rows = [
            { id: 0, checked: true, name: '竹笋', price: 1400, discount: -6.5 },
            { id: 1, checked: true, name: ' 新商品 ', price: null, discount: 4 },
            { id: 2, checked: false, name: '冬虫夏笋货组', price: 1367, discount: -31.6 }
        ];
        expect(merge.planImport(rows, products, 2000), {
            updates: [{ index: 1, discount: -6.5 }],
            additions: [{ name: '新商品', basePrice: 2000, discount: 4 }]
        });
    });
    test('plan: saved formula example 1367 / -31.6% -> 1368', () => {
        const { additions } = merge.planImport(
            [{ id: 0, checked: true, name: 'X', price: 1367, discount: -31.6 }],
            [],
            2000
        );
        const p = additions[0];
        expect(Object.keys(p), ['name', 'basePrice', 'discount']);
        expect(Math.round(p.basePrice * (1 + p.discount / 100)), 1368);
    });
    test('priceMismatch: tolerance 2', () => {
        expect(merge.priceMismatch({ name: 'X', price: 1367, discount: -31.6 }, [], 2000), false);
        expect(merge.priceMismatch({ name: 'X', price: 1500, discount: -31.6 }, [], 2000), true);
        expect(merge.priceMismatch({ name: 'X', price: null, discount: -31.6 }, [], 2000), false);
    });
}

function runNameBarTests({ test, expect }, pair) {
    test('dedupeBars: overlapping light/dark bar keeps larger', () =>
        expect(
            pair.dedupeBars([
                { x0: 139, y0: 1192, x1: 380, y1: 1222 },
                { x0: 98, y0: 1185, x1: 419, y1: 1230 }
            ]),
            [{ x0: 98, y0: 1185, x1: 419, y1: 1230 }]
        ));
    test('dedupeBars: drops strip spanning several bars', () =>
        expect(
            pair.dedupeBars([
                { x0: 98, y0: 1185, x1: 419, y1: 1230 },
                { x0: 446, y0: 1185, x1: 772, y1: 1230 },
                { x0: 176, y0: 1224, x1: 2600, y1: 1266 }
            ]),
            [
                { x0: 98, y0: 1185, x1: 419, y1: 1230 },
                { x0: 446, y0: 1185, x1: 772, y1: 1230 }
            ]
        ));
    test('dedupeBars: separate bars untouched', () =>
        expect(
            pair.dedupeBars([
                { x0: 446, y0: 10, x1: 772, y1: 50 },
                { x0: 98, y0: 10, x1: 419, y1: 50 }
            ]),
            [
                { x0: 98, y0: 10, x1: 419, y1: 50 },
                { x0: 446, y0: 10, x1: 772, y1: 50 }
            ]
        ));
}

function runSkewTests({ test, expect }, pair) {
    // 白底上画几条按 deg 倾斜的黑色横条
    function tiltedBars(deg, W = 900, H = 600) {
        const data = new Uint8ClampedArray(W * H * 4).fill(255);
        const t = Math.tan((deg * Math.PI) / 180);
        [150, 300, 450].forEach((y0) => {
            for (let x = 50; x < W - 50; x++) {
                for (let k = 0; k < 20; k++) {
                    const y = Math.round(y0 + x * t) + k;
                    if (y >= 0 && y < H) {
                        const i = (y * W + x) * 4;
                        data[i] = data[i + 1] = data[i + 2] = 0;
                    }
                }
            }
        });
        return { data, width: W, height: H };
    }
    test('estimateSkew: level image is 0', () => expect(pair.estimateSkew(tiltedBars(0)), 0));
    test('estimateSkew: detects +1.5 deg', () => {
        const d = pair.estimateSkew(tiltedBars(1.5));
        if (Math.abs(d - 1.5) > 0.15) {
            throw new Error('got ' + d);
        }
    });
    test('estimateSkew: detects -2 deg', () => {
        const d = pair.estimateSkew(tiltedBars(-2));
        if (Math.abs(d + 2) > 0.15) {
            throw new Error('got ' + d);
        }
    });
    test('estimateSkew: blank image is 0', () =>
        expect(
            pair.estimateSkew({
                data: new Uint8ClampedArray(400 * 300 * 4).fill(255),
                width: 400,
                height: 300
            }),
            0
        ));
}

async function runOcrTests(reporter) {
    return withFreshDictionary(async () => {
        const parse = OcrParse;
        const merge = OcrMerge;
        const pair = OcrPair;
        runParsingTests(reporter, parse);
        runPairingTests(reporter, parse, pair);
        runMergingTests(reporter, parse, merge);
        runNameBarTests(reporter, pair);
        runSkewTests(reporter, pair);
    });
}

await runSuites({ ocr: runOcrTests, dictionary: runDictionaryTests });
