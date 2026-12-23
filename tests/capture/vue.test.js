import { runScenarios, wait } from '../helpers/test-runner.js';
import { createProducts, createCaptureRow, createFrame } from '../helpers/capture-fixtures.js';

async function createVuePage() {
    const context = {
        products: createProducts(),
        row: createCaptureRow(),
        testFrame: createFrame(),
        frame: document.getElementById('app'),
        callbacks: null,
        savedLayout: null,
        uiDisposed: 0
    };
    localStorage.clear();
    localStorage.setItem('products', JSON.stringify(context.products));
    localStorage.setItem('friends', JSON.stringify([{ name: '游戏采集', discounts: {} }]));
    await new Promise((resolve) => {
        context.frame.onload = resolve;
        context.frame.src = 'index.html';
    });
    for (let i = 0; i < 200 && !context.frame.contentDocument.getElementById('app').__vue_app__; i++) {
        await wait(100);
    }
    const root = context.frame.contentDocument.getElementById('app');
    if (!root.__vue_app__) throw new Error('Vue app did not mount');
    context.win = context.frame.contentWindow;
    context.vm = root.__vue_app__._instance.proxy;
    context.installSession = (over = {}) => {
        context.win.GameCapture.createSession = (opts) => {
            context.callbacks = opts;
            return {
                supportError: () => '',
                prepare: async () => {},
                start: async () => {},
                setDiagnosticsOnly: () => {},
                pause: () => {},
                resume: () => {},
                freeze: () => context.testFrame,
                setLayout: (layout) => { context.savedLayout = layout; },
                stop: async () => { opts.onStopped(); },
                dispose: async () => { context.uiDisposed++; },
                ...over
            };
        };
    };
    context.installSession();
    return context;
}

async function disposeVuePage(context) {
    const ownedFrame = context?.frame || document.getElementById('app');
    for (const page of document.querySelectorAll('iframe')) {
        const app = page.contentDocument?.getElementById('app')?.__vue_app__;
        if (app) {
            await app._instance.proxy.releaseCapture();
            app.unmount();
        }
        page.onload = null;
        if (page === ownedFrame) page.src = 'about:blank';
        else page.remove();
    }
    if (context?.testFrame) {
        context.testFrame.width = context.testFrame.height = 0;
    }
    localStorage.clear();
}

function createScriptedSessions(context) {
    const state = { starts: 0, modes: [], callbacks: null };
    state.fake = (over = {}) => {
        context.win.GameCapture.createSession = (opts) => {
            state.callbacks = context.callbacks = opts;
            return {
                supportError: () => '',
                prepare: async () => {},
                start: async () => { state.starts++; },
                setDiagnosticsOnly: (value) => state.modes.push(value),
                pause() {},
                resume() {},
                freeze: () => {
                    const canvas = document.createElement('canvas');
                    canvas.width = 1367;
                    canvas.height = 706;
                    canvas.getContext('2d').fillRect(0, 0, 300, 200);
                    return canvas;
                },
                setLayout() {},
                stop: async () => { opts.onStopped(); },
                dispose: async () => {},
                ...over
            };
        };
    };
    return state;
}

const pointerEvent = (x, y) => ({
    preventDefault() {},
    currentTarget: { setPointerCapture() {} },
    clientX: x,
    clientY: y,
    pointerId: 1
});

async function versionLoading({ frame, win }, { ok }) {
    ok(
        win.GameCaptureModel.VERSION === win.GameCapture.VERSION &&
            ['model', 'controller', 'vue'].every((name) => {
                const script = frame.contentDocument.querySelector(
                    'script[src*="/capture/' + name + '.js"]'
                );
                return (
                    script &&
                    new URL(script.src).searchParams.get('v') === win.GameCapture.VERSION
                );
            }),
        'application loads all capture components with the same cache-busting version'
    );
}

async function importAndManage(context, { ok }) {
    const { frame, win, vm, products, row } = context;
    await vm.openCaptureDialog();
    await vm.$nextTick();
    ok(!!frame.contentDocument.querySelector('.capture-dialog'), 'capture panel renders');
    vm.capture.running = true;
    vm.beginCalibration();
    await vm.$nextTick();
    ok(
        vm.capture.calibrating && vm.capture.snapshot && vm.capture.paused,
        'calibration freezes preview and pauses recognition'
    );
    vm.saveCalibration();
    ok(
        context.savedLayout.aspect === 1367 / 706 &&
            JSON.parse(localStorage.getItem('gameCaptureLayout:v1')).version === 1 &&
            !vm.capture.snapshot,
        'calibration saves separate layout and frees full-frame preview'
    );
    await vm.stopCapture();
    context.callbacks.onCandidate({ ...row, image: '', reasons: [], checked: true });
    context.callbacks.onCandidate({
        ...row,
        id: 'b',
        productName: '商品B',
        checked: false,
        image: '',
        reasons: ['待核对']
    });
    ok(vm.friends.length === 1 && vm.canImportCapture, 'review leaves formal data unchanged');
    vm.capture.rows[0].price = 4701;
    vm.editCaptureRow(vm.capture.rows[0]);
    vm.confirmCapture();
    await vm.$nextTick();
    const stored = JSON.parse(localStorage.getItem('friends'));
    ok(
        stored.length === 2 &&
            stored[1].quotes['商品A'].price === 4701 &&
            !stored[1].quotes['商品B'],
        'partial edited import only updates checked existing products'
    );
    const restored = document.createElement('iframe');
    document.body.appendChild(restored);
    await new Promise((r) => {
        restored.onload = r;
        restored.src = 'index.html?restore';
    });
    const restoredVm =
        restored.contentDocument.getElementById('app').__vue_app__._instance.proxy;
    ok(
        restoredVm.friends[1].quotes['商品A'].price === 4701 &&
            restoredVm.bestPrice(restoredVm.products[0]) === 4701,
        'fresh page restores and ranks saved capture quotation'
    );
    restoredVm.$.appContext.app.unmount();
    restored.remove();
    ok(
        stored[1].quotes['商品A'].manuallyModified && context.uiDisposed === 1,
        'manual review marked; close disposes session'
    );
    ok(
        vm.bestPrice(products[0]) === 4701 && vm.bestFriendIndex(products[0]) === 1,
        'manual and capture quotes rank together'
    );
    vm.products[0].discount = 200;
    ok(
        vm.friendPrice(vm.products[0], vm.friends[1]) === 4701,
        'discount change never mutates absolute quotation'
    );
    const capturedAt = vm.friends[1].quotes['商品A'].capturedAt;
    vm.editCaptureQuote(vm.friends[1], vm.products[0], 'price', '4801');
    ok(
        vm.friends[1].quotes['商品A'].capturedAt === capturedAt &&
            vm.friends[1].quotes['商品A'].manuallyModified,
        'management edit preserves original capture time'
    );
    vm.openProductDialog(0);
    vm.newProduct.name = '改名A';
    vm.submitProduct();
    ok(
        vm.friends[1].quotes['改名A'].price === 4801 && !vm.friends[1].quotes['商品A'],
        'rename migrates quote'
    );
    vm.removeProduct(0);
    ok(!vm.friends[1].quotes['改名A'], 'deleting product deletes quote');
    vm.friends = [{ source: 'game-capture', name: '游戏采集', quotes: {}, discounts: {} }];
    ok(
        vm.bestPrice(vm.products[0]) === null &&
            vm.bestFriendIndex(vm.products[0]) === -1 &&
            vm.globalMaxDiff.productName === '',
        'only missing capture quotes shows no available quotation'
    );
}

async function refreshCachedResults(context, { ok }) {
    const { frame, vm, row } = context;
    // Warm the computed values before changing an existing capture source.
    // Reading only bestPrice() misses stale computed summaries and sorted/filtered lists.
    {
        const previousProducts = vm.products;
        const previousFriends = vm.friends;
        const doc = frame.contentDocument;
        vm.products = [
            { name: '商品A', basePrice: 2000, discount: 0 },
            { name: '商品B', basePrice: 2000, discount: 0 }
        ];
        vm.friends = [
            {
                source: 'game-capture',
                name: '游戏采集',
                discounts: {},
                quotes: { 商品A: { price: 2300 }, 商品B: { price: 2200 } }
            }
        ];
        vm.sortOrder = 'desc';
        vm.profitFilter = 'positive';
        await vm.$nextTick();
        ok(
            vm.globalMaxDiff.productName === '商品A' &&
                vm.visibleProducts[0].product.name === '商品A',
            'existing capture source primes summary and sorted list'
        );
        const importQuote = async (price) => {
            vm.currentView = 'friends';
            await vm.openCaptureDialog();
            context.callbacks.onCandidate({
                ...row,
                id: 'refresh',
                productName: '商品B',
                price,
                image: '',
                reasons: []
            });
            vm.confirmCapture();
            await vm.$nextTick();
            vm.currentView = 'calculator';
            await vm.$nextTick();
        };
        await importQuote(2600);
        ok(
            vm.globalMaxDiff.productName === '商品B' &&
                vm.globalMaxDiff.diff === 600 &&
                doc.querySelector('.summary-pair').textContent.includes('商品B') &&
                doc.querySelector('.summary-value').textContent === '600.00',
            'recapture immediately updates cached global ' +
                'winner and rendered summary without reload'
        );
        ok(
            vm.visibleProducts[0].product.name === '商品B',
            'recapture immediately reorders the cached profit list'
        );
        await importQuote(1900);
        ok(
            vm.globalMaxDiff.productName === '商品A' &&
                vm.globalMaxDiff.diff === 300 &&
                doc.querySelector('.summary-pair').textContent.includes('商品A'),
            'lower recaptured quote restores the correct global winner'
        );
        ok(
            vm.visibleProducts.length === 1 && vm.visibleProducts[0].product.name === '商品A',
            'lower recaptured quote immediately updates the positive-profit filter'
        );
        vm.clearCaptureQuote(vm.friends[0], vm.products[1]);
        await vm.$nextTick();
        await importQuote(2700);
        ok(
            vm.globalMaxDiff.productName === '商品B' &&
                vm.globalMaxDiff.diff === 700 &&
                vm.visibleProducts.length === 2,
            'capture of a previously missing quote invalidates summary and filter'
        );
        vm.clearCaptureQuote(vm.friends[0], vm.products[1]);
        await vm.$nextTick();
        ok(vm.globalMaxDiff.productName === '商品A', 'clearing quote restores previous winner');
        vm.editCaptureQuote(vm.friends[0], vm.products[1], 'price', '2800');
        await vm.$nextTick();
        ok(
            vm.globalMaxDiff.productName === '商品B' &&
                vm.globalMaxDiff.diff === 800 &&
                doc.querySelector('.summary-value').textContent === '800.00',
            'manually creating a missing quote ' +
                'immediately refreshes cached and rendered summary'
        );
        vm.products = previousProducts;
        vm.friends = previousFriends;
        vm.sortOrder = '';
        vm.profitFilter = 'all';
        await vm.$nextTick();
    }
}

async function dialogLifecycle(context, { ok }) {
    const { win, vm, row } = context;
    win.confirm = () => true;
    await vm.openCaptureDialog();
    context.callbacks.onCandidate({ ...row, id: 'unsaved', image: 'crop', reasons: [] });
    vm.closeDialog();
    await vm.$nextTick();
    ok(vm.capture.rows.length === 0, 'closing discards transient rows and images');
    await vm.openCaptureDialog();
    context.callbacks.onCandidate({ ...row, id: 'cancel-close', image: 'crop', reasons: [] });
    win.confirm = () => false;
    vm.closeDialog();
    ok(
        vm.dialog === 'capture' && vm.capture.rows.length === 1,
        'cancel discard preserves review results'
    );
    win.confirm = () => true;
    vm.openImportDialog();
    ok(
        vm.dialog === 'import' && vm.capture.rows.length === 0,
        'image import and capture sessions mutually exclusive'
    );
    vm.closeDialog();
}

async function panelAndCalibration(context, { ok }) {
    const { frame, win, vm } = context;
    const doc = frame.contentDocument;
    const session = createScriptedSessions(context);
    vm.products = [
        { name: '商品A', basePrice: 2000, discount: 0 },
        { name: '商品B', basePrice: 2000, discount: 0 }
    ];
    localStorage.setItem('gameCaptureLayout:v1', '{');
    session.fake();
    await vm.openCaptureDialog();
    await vm.$nextTick();
    localStorage.removeItem('gameCaptureLayout:v1');
    ok(
        vm.captureLayout.aspect === null && vm.capture.ready,
        'corrupt saved layout falls back to the default'
    );
    const shown = doc.createElement('i');
    session.callbacks.onVideo(shown);
    session.callbacks.onState('等待商品详情');
    session.callbacks.onDiagnostic({ events: [], samples: 3 });
    ok(
        shown.parentNode === vm.$refs.captureVideo &&
            vm.capture.status === '等待商品详情' &&
            vm.capture.diagnostic.samples === 3,
        'session video, state and diagnostics reach the panel'
    );
    vm.startCapture();
    await wait(0);
    ok(
        session.starts === 1 && vm.capture.running && session.modes.at(-1) === false,
        'start shares the window with recognition on'
    );
    vm.startCapture();
    ok(session.starts === 1, 'second start while running ignored');
    vm.toggleCapture();
    ok(vm.capture.paused, 'toggle pauses');
    vm.toggleCapture();
    ok(!vm.capture.paused, 'toggle resumes');
    vm.beginCalibration();
    await vm.$nextTick();
    await doc.querySelector('.calibration-image img').decode();
    const box = vm.$refs.calibrationImage.getBoundingClientRect();
    const nameRect = vm.captureLayout.detail.name;
    const x0 = nameRect.x;
    const w0 = nameRect.w;
    const h0 = nameRect.h;
    vm.beginRegionDrag(pointerEvent(10, 10), 'name');
    vm.moveRegionDrag(pointerEvent(10 + box.width * 0.1, 10));
    vm.endRegionDrag();
    vm.moveRegionDrag(pointerEvent(500, 500));
    ok(
        Math.abs(nameRect.x - x0 - 0.1) < 1e-6 &&
            nameRect.w === w0 &&
            vm.capture.preview.startsWith('data:image/png'),
        'dragging moves the region and refreshes the preview; moves after release ignored'
    );
    vm.beginRegionDrag(pointerEvent(0, 0), 'name', true);
    vm.moveRegionDrag(pointerEvent(box.width * 0.05, box.height * 0.02));
    vm.endRegionDrag();
    ok(
        Math.abs(nameRect.w - w0 - 0.05) < 1e-6 &&
            Math.abs(nameRect.h - h0 - 0.02) < 1e-6 &&
            Math.abs(nameRect.x - x0 - 0.1) < 1e-6,
        'resize handle grows the region in place'
    );
    vm.beginRegionDrag(pointerEvent(0, 0), 'name');
    vm.moveRegionDrag(pointerEvent(box.width * 5, 0));
    vm.endRegionDrag();
    ok(
        Math.abs(nameRect.x + nameRect.w - 1) < 1e-9,
        'drag clamps the region inside the frame'
    );
    vm.capture.field = 'content';
    vm.capture.preview = '';
    vm.updateCalibrationPreview();
    ok(
        vm.capture.preview.startsWith('data:image/png'),
        'content range previews the whole area'
    );
    vm.capture.field = 'name';
    nameRect.w = 2;
    vm.saveCalibration();
    ok(
        vm.capture.error.includes('区域必须位于画面内') && vm.capture.calibrating,
        'region outside the frame cannot be saved'
    );
    nameRect.w = w0;
    const proto = win.Storage.prototype;
    const setItem = proto.setItem;
    proto.setItem = () => {
        throw new Error('配额已满');
    };
    try {
        vm.saveCalibration();
    } finally {
        proto.setItem = setItem;
    }
    ok(
        vm.capture.error.includes('配额已满') && vm.capture.calibrating,
        'storage failure keeps calibration open'
    );
    vm.saveCalibration();
    ok(
        !vm.capture.calibrating && !vm.capture.paused && !vm.capture.error,
        'saved calibration resumes recognition'
    );
}

async function reviewAndDiagnostics(context, { ok }) {
    const { frame, win, vm, row } = context;
    const doc = frame.contentDocument;
    const session = createScriptedSessions(context);
    session.fake();
    vm.products = [
        { name: '商品A', basePrice: 2000, discount: 0 },
        { name: '商品B', basePrice: 2000, discount: 0 }
    ];
    vm.friends = [
        { source: 'game-capture', name: '游戏采集', discounts: {}, quotes: {} }
    ];
    await vm.openCaptureDialog();
    await vm.$nextTick();
    session.callbacks.onDiagnostic({ events: [], samples: 3 });
    session.callbacks.onCandidate({
        ...row,
        id: 'r1',
        productName: '商品A',
        observedLocalPrice: 3000,
        image: '',
        reasons: [],
        checked: true
    });
    session.callbacks.onCandidate({
        ...row,
        id: 'r2',
        productName: '',
        detectedName: '商品AA',
        friendName: '别人#1',
        price: 2100,
        image: '',
        reasons: ['待选择商品'],
        checked: false
    });
    await vm.$nextTick();
    const [r1, r2] = vm.capture.rows;
    ok(
        vm.captureCount === 2 && vm.capturePending === 1,
        'counts collected products and pending rows'
    );
    ok(
        vm.captureLocal(r1) === 2000 &&
            vm.captureWarnings(r1).includes('游戏与计算器本地价不同'),
        'game local price that differs from the calculator is warned'
    );
    r1.observedLocalPrice = 2001;
    ok(vm.captureWarnings(r1) === '重复确认通过', 'matching local price passes');
    ok(
        vm.captureLocal(r2) === null &&
            vm.captureSuggestions(r2).includes('商品A') &&
            vm.captureWarnings(r2) === '待选择商品',
        'unassigned row lists near product names'
    );
    const cap = vm.friends.find((f) => f.source === 'game-capture');
    const pB = vm.products[1];
    vm.editCaptureQuote(cap, pB, 'friendName', '备注');
    ok(!Object.hasOwn(cap.quotes, '商品B'), 'a note alone creates no quote');
    vm.editCaptureQuote(cap, pB, 'price', '0');
    ok(!Object.hasOwn(cap.quotes, '商品B'), 'invalid typed price rejected');
    vm.editCaptureQuote(cap, pB, 'price', '2300');
    const q = cap.quotes['商品B'];
    ok(
        q.price === 2300 &&
            q.manuallyModified &&
            q.capturedAt === null &&
            vm.captureOld({ productName: '商品B' }) === 2300,
        'typed price creates a manual quote'
    );
    vm.clearCaptureQuote(cap, pB);
    ok(
        !Object.hasOwn(cap.quotes, '商品B') &&
            vm.captureOld({ productName: '商品B' }) === null,
        'quote cleared from management'
    );
    const clicked = [];
    const revoked = [];
    const click = win.HTMLAnchorElement.prototype.click;
    const revoke = win.URL.revokeObjectURL;
    win.HTMLAnchorElement.prototype.click = function () {
        clicked.push(this.download);
    };
    win.URL.revokeObjectURL = (u) => revoked.push(u);
    try {
        vm.capture.browserVersion = 'Edge 142';
        vm.exportCaptureDiagnostic();
        await wait(1100);
    } finally {
        win.HTMLAnchorElement.prototype.click = click;
        win.URL.revokeObjectURL = revoke;
    }
    const exported = revoked.length ? await (await fetch(revoked[0])).json() : {};
    if (revoked.length) {
        URL.revokeObjectURL(revoked[0]);
    }
    ok(
        clicked[0] === 'game-capture-diagnostic.json' &&
            revoked.length === 1 &&
            exported.schema === 'game-capture-diagnostic:v1' &&
            exported.browserVersion === 'Edge 142' &&
            exported.samples === 3,
        'diagnostic export downloads JSON and revokes its URL'
    );
    await vm.stopCapture();
    ok(!vm.capture.running && !vm.capture.stopping, 'stop ends the run');
    const stale = session.callbacks;
    await vm.releaseCapture();
    stale.onState('迟到');
    stale.onCandidate({ ...row, id: 'late', image: '', reasons: [] });
    stale.onDiagnostic({ events: [], samples: 99 });
    stale.onStopped();
    stale.onVideo(doc.createElement('i'));
    ok(
        vm.capture.rows.length === 0 &&
            vm.capture.status === '模型尚未加载' &&
            !vm.capture.diagnostic.samples,
        'callbacks from a released session are ignored'
    );
    vm.toggleCapture();
    vm.beginCalibration();
    ok(
        !vm.capture.paused && !vm.capture.calibrating,
        'controls without a session do nothing'
    );
}

async function failurePaths(context, { ok }) {
    const { win, vm } = context;
    const session = createScriptedSessions(context);
    session.fake({ supportError: () => '此浏览器不支持窗口共享' });
    await vm.openCaptureDialog();
    ok(
        vm.capture.error.includes('不支持') &&
            vm.capture.status === '窗口无法读取' &&
            !vm.capture.ready,
        'unsupported browser shown before model load'
    );
    vm.capture.error = '';
    await vm.prepareCapture();
    ok(
        vm.capture.error.includes('不支持') && !vm.capture.loading,
        'retry on an unsupported session reports it without loading'
    );
    let grant;
    let prepares = 0;
    session.fake({
        prepare: () => {
            prepares++;
            return new Promise((r) => {
                grant = r;
            });
        }
    });
    const opening = vm.openCaptureDialog();
    await vm.$nextTick();
    await wait(0);
    const loading = vm.capture.loading;
    await vm.prepareCapture();
    grant();
    await opening;
    ok(
        loading && prepares === 1 && !vm.capture.loading && vm.capture.ready,
        'second prepare while loading ignored'
    );
    session.fake({ prepare: () => Promise.reject(new win.OcrRecognizer.CancelledError()) });
    await vm.openCaptureDialog();
    await vm.$nextTick();
    ok(!vm.capture.error && !vm.capture.ready, 'cancelled model load shows no error');
    session.fake({ prepare: () => Promise.reject(new Error('模型损坏')) });
    await vm.openCaptureDialog();
    await vm.$nextTick();
    ok(
        vm.capture.error.includes('模型损坏') && !vm.capture.loading,
        'model load failure shown'
    );
    session.fake({ freeze: () => null });
    await vm.openCaptureDialog();
    vm.capture.running = true;
    vm.beginCalibration();
    ok(
        vm.capture.error.includes('请先共享') && !vm.capture.calibrating,
        'calibration without a readable frame is refused'
    );
    let started = 0;
    session.fake({
        start: () => {
            started++;
            return Promise.reject(
                Object.assign(new Error('denied'), { name: 'NotAllowedError' })
            );
        }
    });
    await vm.openCaptureDialog();
    vm.capture.diagnosticsOnly = true;
    vm.startCapture();
    await wait(0);
    ok(
        started === 1 &&
            session.modes.at(-1) === true &&
            vm.capture.error.includes('拒绝') &&
            !vm.capture.running,
        'sharing refusal reported, diagnostics mode forwarded'
    );
    vm.capture.ready = false;
    vm.capture.diagnosticsOnly = false;
    vm.startCapture();
    ok(started === 1, 'start before ready ignored');
    session.fake({ start: () => Promise.reject(new Error('设备忙')) });
    await vm.openCaptureDialog();
    vm.capture.ready = true;
    vm.startCapture();
    await wait(0);
    ok(
        vm.capture.error === '设备忙' && !vm.capture.running,
        'other start failure reported verbatim'
    );
}

async function discardReview(context, { ok }) {
    const { win, vm, row } = context;
    const session = createScriptedSessions(context);
    session.fake();
    await vm.openCaptureDialog();
    vm.capture.rows.push({
        ...row,
        image: 'data:image/png,x',
        detailImage: 'data:image/png,y',
        reasons: []
    });
    win.confirm = () => false;
    ok(
        vm.closeCapture() === false && vm.capture.rows[0].image,
        'cancelling the discard keeps the review'
    );
    win.confirm = () => true;
    const closing = vm.openCaptureDialog();
    ok(
        !vm.capture.rows.some((captureRow) => captureRow.image),
        'reopening clears transient images before the new session'
    );
    await closing;
    session.fake();
}

async function resetCaptureData({ win, vm }, { ok }) {
    win.confirm = () => true;
    vm.resetData();
    await vm.$nextTick();
    ok(JSON.parse(localStorage.getItem('friends')).length === 0, 'reset clears capture source');
}

const SCENARIOS = {
    'component versions': versionLoading,
    'import and quote management': importAndManage,
    'cached result refresh': refreshCachedResults,
    'dialog lifecycle': dialogLifecycle,
    'panel and calibration': panelAndCalibration,
    'review and diagnostics': reviewAndDiagnostics,
    'failure paths': failurePaths,
    'discard review': discardReview,
    'reset data': resetCaptureData
};

export async function runVueTests(reporter) {
    const scenarios = Object.fromEntries(
        Object.entries(SCENARIOS).map(([name, scenario]) => [
            name,
            async () => {
                let context;
                try {
                    context = await createVuePage();
                    await scenario(context, reporter);
                } finally {
                    await disposeVuePage(context);
                }
            }
        ])
    );
    await runScenarios(reporter, scenarios);
}
