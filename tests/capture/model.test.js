import {
    createProducts,
    createCaptureRow,
    detail,
    friend,
    withCaptureDictionary
} from '../helpers/capture-fixtures.js';

export async function runModelTests({ ok }) {
    return withCaptureDictionary(async () => {
        const M = GameCaptureModel;
        // Component compatibility and raw field parsing.
        {
            const version = M.VERSION;
            try {
                M.VERSION = 'old';
                const stale = GameCapture.createSession();
                ok(
                    stale.supportError().includes('版本不一致'),
                    'mixed cached capture components are rejected with a clear reload message'
                );
                await stale.dispose();
            } finally {
                M.VERSION = version;
            }
        }
        ok(
            M.friendName(' 绘梦逐空＃3847\n') === '绘梦逐空#3847',
            'friend suffix and valid punctuation preserved'
        );
        for (const v of ['', '0', '-1', '4O57', '4657.2', '4657 4591']) {
            ok(M.parsePrice(v) === null, 'reject ambiguous/zero price ' + v);
        }
        ok(M.parsePrice('４６５７') === 4657, 'integer parsing');
        ok(
            M.parsePercent('7.2%', 1) === 7.2 &&
                M.parsePercent('7.2%', -1) === -7.2 &&
                M.parsePercent('7.2%') === null,
            'percent needs sign or color'
        );

        // Quote persistence, duplicate imports and conflicting candidates.
        const products = createProducts(100);
        const friends = [{ name: '游戏采集', discounts: {} }];
        const row = createCaptureRow();
        M.importRows([row], products, friends);
        const capture = friends[1];
        ok(
            friends.length === 2 &&
                capture.source === 'game-capture' &&
                friends[0].source === undefined,
            'ordinary same-name friend retained'
        );
        ok(M.friendPrice(products[0], capture) === 4657, 'exact integer quote saved');
        products[0].discount = 50;
        ok(
            M.friendPrice(products[0], capture) === 4657 &&
                M.friendPrice(products[1], capture) === null,
            'absolute quote independent of local discount; missing quote null'
        );
        ok(
            M.friendPrice(products[1], friends[0]) === 2000,
            'ordinary empty discount retains zero percent'
        );
        M.importRows([{ ...row, price: 4601 }], products, friends);
        ok(
            friends.length === 2 && capture.quotes['商品A'].price === 4601,
            'recapture updates one source'
        );
        ok(
            Object.keys(M.rowErrors([{ ...row }, { ...row, id: 'two' }], products)).length === 2,
            'duplicate selected product blocked'
        );
        const clone = JSON.parse(JSON.stringify(friends));
        ok(clone[1].quotes['商品A'].price === 4601, 'quotes survive JSON roundtrip');
        ok(
            M.normalizeFriends([
                capture,
                { source: 'game-capture', quotes: { 商品B: { price: 2300 } } }
            ]).length === 1 && capture.quotes['商品B'].price === 2300,
            'duplicate source normalized'
        );
        const rows = [];
        M.addCandidate(rows, { ...row, reasons: [] });
        M.addCandidate(rows, { ...row, id: 'same', reasons: [] });
        ok(rows.length === 1, 'same name/price merged');
        M.addCandidate(rows, { ...row, id: 'two', price: 4000, reasons: [] });
        M.addCandidate(rows, { ...row, id: 'three', price: 9000, reasons: [] });
        ok(
            rows.length === 2 && rows.every((r) => !r.checked),
            'conflicts bounded to two; higher price not preferred'
        );

        // Stable frames must confirm a product before associating its friend quote.
        const results = [];
        const states = [];
        let engine = new M.Engine({
            products: () => products,
            onCandidate: (r) => results.push(r),
            onState: (s) => states.push(s)
        });
        let shade = 10;
        function sample(read) {
            if (engine.observe([shade, shade, shade])) {
                engine.accept(read, engine.begin(), 'crop');
            }
        }
        function confirm(read) {
            for (let i = 0; i < 5; i++) {
                sample(read);
            }
        }
        confirm(detail('商品A'));
        shade = 50;
        confirm(friend());
        ok(
            results[0].productName === '商品A' && results[0].checked,
            'detail A -> friend A confirmed from two independent stable frames'
        );
        shade = 90;
        confirm({ ...detail('商品B'), local: 2000 });
        shade = 130;
        confirm({ ...friend(2200) });
        ok(
            results[1].productName === '商品B' && results[1].checked,
            'detail B -> friend B never uses A context'
        );
        engine.reset();
        shade = 160;
        confirm(friend());
        ok(
            results.at(-1).productName === '' && !results.at(-1).checked,
            'starting on friend page requires product selection'
        );
        engine.reset();
        shade = 20;
        confirm(detail('商品AA'));
        shade = 60;
        confirm(friend());
        ok(!results.at(-1).checked, 'similar product never auto-associated');

        // Dictionary corrections preserve OCR evidence and require an existing product.
        {
            const seen = [];
            const library = [{ name: '龙泡泡浮空艇货组', basePrice: 2000, discount: 50 }];
            const dictionaryEngine = new M.Engine({
                products: () => library,
                onCandidate: (r) => seen.push(r)
            });
            const feed = (read, gray) => {
                for (let i = 0; i < 5; i++) {
                    if (dictionaryEngine.observe([gray, gray, gray])) {
                        dictionaryEngine.accept(read, dictionaryEngine.begin());
                    }
                }
            };
            feed(detail('龙泡泡浮空廷货组'), 10);
            feed(friend(), 50);
            ok(
                seen.length === 1 &&
                    seen[0].checked &&
                    seen[0].productName === '龙泡泡浮空艇货组' &&
                    seen[0].detectedName === '龙泡泡浮空廷货组',
                'dictionary corrects detail association while retaining original OCR evidence'
            );
            ok(
                seen[0].friendName === '好友#1234' && seen[0].price === 3300,
                'dictionary does not alter friend names or prices'
            );
            library.length = 0;
            dictionaryEngine.reset();
            feed(detail('龙泡泡浮空廷货组'), 90);
            feed(friend(), 130);
            ok(
                seen.length === 2 && !seen[1].productName && !seen[1].checked,
                'a dictionary entry does not create or associate a missing product'
            );
            library.push({ name: '竹笋', basePrice: 2000, discount: 50 });
            dictionaryEngine.reset();
            feed(detail('竹荀'), 170);
            feed(friend(), 210);
            ok(
                seen.length === 3 && !seen[2].checked,
                'short dictionary suggestions do not auto-associate capture quotes'
            );
            library.splice(0, 1, { name: '龙泡泡浮空艇货组', basePrice: 2000, discount: 50 });
            dictionaryEngine.reset();
            for (let i = 0; i < 7; i++) {
                if (dictionaryEngine.observe([10, 10, 10])) {
                    dictionaryEngine.accept(
                        detail(
                            i === 2
                                ? '龙泡泡浮空廷货组'
                                : i === 4
                                  ? '龙泡泡浮空舴货组'
                                  : '龙泡泡浮空艇货组'
                        ),
                        dictionaryEngine.begin()
                    );
                }
            }
            ok(
                !dictionaryEngine.context,
                'different raw OCR reads cannot collapse into ' +
                    'repeated evidence after dictionary correction'
            );
        }

        // Scrolling, page changes and loading states invalidate uncertain associations.
        engine.reset();
        shade = 100;
        confirm(detail('商品A'));
        shade = 140;
        confirm({ ...friend(), top: false });
        ok(
            !results.at(-1).checked && results.at(-1).reasons.some((r) => r.includes('顶部')),
            'scrolled list pending review'
        );
        engine.reset();
        shade = 10;
        confirm(detail('商品A'));
        shade = 50;
        confirm({ ...friend(), percent: 25 });
        ok(!results.at(-1).checked, 'percent mismatch pending review');
        engine.reset();
        shade = 90;
        confirm(detail('商品A'));
        shade = 130;
        confirm({ ...friend(), percent: null });
        ok(results.at(-1).checked, 'missing optional percent allowed');
        engine.reset();
        shade = 10;
        confirm(detail('商品A'));
        shade = 50;
        for (let i = 0; i < 3; i++) {
            engine.observe([shade, shade, shade]);
        }
        const token = engine.begin();
        engine.observe([200, 200, 200]);
        const count = results.length;
        ok(
            !engine.accept(friend(), token) && results.length === count,
            'late OCR after page change discarded'
        );
        engine.reset();
        ok(!engine.accept(friend(), token), 'old session/context token discarded');
        engine.reset();
        shade = 10;
        confirm(detail('商品A'));
        shade = 50;
        engine.observe([shade, shade, shade]);
        shade = 90;
        confirm(friend());
        ok(
            results.at(-1).productName === '商品A' && results.at(-1).checked,
            'short multi-frame page animation preserves the confirmed product'
        );
        engine.reset();
        shade = 10;
        confirm(detail('商品A'));
        shade = 50;
        engine.observe([shade, shade, shade]);
        confirm({ page: 'unknown' });
        shade = 90;
        confirm(friend());
        ok(
            !results.at(-1).checked,
            'stable unknown page clears the product before a later friend page'
        );
        engine.reset();
        shade = 10;
        confirm(detail('商品A'));
        shade = 50;
        for (let i = 0; i < 3; i++) {
            engine.observe([shade, shade, shade]);
        }
        engine.accept(detail('商品B'), engine.begin());
        shade = 90;
        confirm(friend());
        ok(
            !results.at(-1).checked,
            'one unconfirmed read of a different detail cannot retain the old product'
        );
        {
            const seen = [];
            const timed = new M.Engine({
                products: () => products,
                onCandidate: (r) => seen.push(r)
            });
            const feed = (read, gray, now) => {
                for (let i = 0; i < 5; i++) {
                    if (timed.observe([gray, gray, gray], now + i * 250)) {
                        timed.accept(read, timed.begin());
                    }
                }
            };
            feed(detail('商品A'), 10, 0);
            timed.observe([50, 50, 50], 1500);
            feed(friend(), 90, 4000);
            ok(
                seen.length === 1 && !seen[0].checked,
                'prolonged transition cannot reuse the old product'
            );
        }
        {
            const seen = [];
            const loading = new M.Engine({
                products: () => [{ name: '武陵冻梨货组', basePrice: 3146, discount: 0 }],
                onCandidate: (r) => seen.push(r)
            });
            const feed = (read, gray, now) => {
                for (let i = 0; i < 5; i++) {
                    if (loading.observe([gray, gray, gray], now + i * 260)) {
                        loading.accept(read, loading.begin());
                    }
                }
            };
            feed({ page: 'detail', name: '武陵冻梨货组', local: 3146 }, 10, 0);
            feed(
                { page: 'friend', friendName: '', price: null, percent: null, top: false },
                50,
                1500
            );
            ok(
                seen.length === 0,
                'diagnostic replay: an empty loading list ' +
                    'does not consume the product or create a quote'
            );
            feed(
                { page: 'friend', friendName: '故渊#7741', price: 3552, percent: 12.9, top: true },
                90,
                3000
            );
            ok(
                seen.length === 1 &&
                    seen[0].productName === '武陵冻梨货组' &&
                    seen[0].observedLocalPrice === 3146 &&
                    seen[0].checked,
                'diagnostic replay: loaded 3552 quote ' +
                    'retains the recognized product and local price'
            );
            feed(
                { page: 'friend', friendName: '其他好友#1', price: 3400, percent: null, top: true },
                130,
                4500
            );
            ok(
                seen.length === 2 && !seen[1].productName && !seen[1].checked,
                'a later populated friend screen cannot reuse the consumed product'
            );
            seen.length = 0;
            loading.reset();
            feed({ page: 'detail', name: '武陵冻梨货组', local: 3146 }, 10, 0);
            feed(
                { page: 'friend', friendName: '', price: null, percent: null, top: false },
                50,
                1500
            );
            feed(
                { page: 'friend', friendName: '故渊#7741', price: 3552, percent: 12.9, top: true },
                90,
                13000
            );
            ok(
                seen.length === 1 && !seen[0].productName && !seen[0].checked,
                'a list loading longer than the limit cannot reuse the product'
            );
            seen.length = 0;
            loading.reset();
            feed({ page: 'detail', name: '武陵冻梨货组', local: 3146 }, 10, 0);
            feed(
                { page: 'friend', friendName: '', price: null, percent: null, top: false },
                50,
                1500
            );
            feed({ page: 'unknown' }, 70, 3000);
            feed(
                { page: 'friend', friendName: '故渊#7741', price: 3552, percent: 12.9, top: true },
                90,
                4500
            );
            ok(
                seen.length === 1 && !seen[0].productName,
                'unknown pages still clear the product while the friend list is loading'
            );
            seen.length = 0;
            loading.reset();
            feed({ page: 'detail', name: '武陵冻梨货组', local: 3146 }, 10, 0);
            feed(
                { page: 'friend', friendName: '', price: null, percent: null, top: false },
                50,
                1500
            );
            const beforeTimeout = loading.begin();
            loading.observe([50, 50, 50], 13000);
            ok(
                !loading.accept(
                    {
                        page: 'friend',
                        friendName: '故渊#7741',
                        price: 3552,
                        percent: 12.9,
                        top: true
                    },
                    beforeTimeout
                ) && seen.length === 0,
                'loading timeout invalidates in-flight OCR carrying the old product'
            );
        }
        engine.reset();
        shade = 10;
        confirm(detail('商品A'));
        shade = 50;
        confirm({ ...friend(), friendName: '' });
        ok(!results.at(-1).checked, 'missing required friend name never auto passes');
        for (const reason of ['pause', 'gap', 'layout', 'ended']) {
            shade = 10;
            confirm(detail('商品A'));
            engine.reset(reason);
            shade = 80;
            confirm(friend());
            ok(!results.at(-1).checked, reason + ' clears association');
            engine.reset();
        }
        engine.reset();
        shade = 20;
        for (let i = 0; i < 7; i++) {
            sample({ ...friend(), price: 3300 + i });
        }
        ok(
            !results.at(-1).checked && results.at(-1).reasons.includes('三轮识别不一致'),
            'three inconsistent rounds become pending'
        );

        // Engine edges not reached through the scheduler.
        {
            const lp = [{ name: '商品B', basePrice: 2000, discount: 0 }];
            const seen = [];
            const bare = new M.Engine({ products: () => lp });
            ok(
                !bare.accept({ page: 'unknown' }, bare.begin()) &&
                    bare.page === null &&
                    bare.rounds === 0,
                'unknown page resets the engine'
            );
            let last = false;
            for (let i = 0; i < M.TUNING.MAX_ROUNDS; i++) {
                last = bare.accept(friend(), bare.begin());
            }
            ok(last && bare.done, 'last round accepted even without a repeat');
            const local = new M.Engine({ products: () => lp, onCandidate: (c) => seen.push(c) });
            local.context = { name: '商品B', local: 3000, image: '' };
            for (let i = 0; i < M.TUNING.MAX_ROUNDS; i++) {
                local.accept(friend(), local.begin());
            }
            ok(
                seen.length === 1 &&
                    seen[0].reasons.some((s) => s.includes('游戏本地价与计算器相差')),
                'game local price far from calculator price flagged'
            );
        }
    });
}
