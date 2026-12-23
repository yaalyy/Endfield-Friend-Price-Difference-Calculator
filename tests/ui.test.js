// 运行：python -I tests/serve.py，然后打开 /tests/ui.html。会清空该源下的 localStorage。
// 使用生成的 PNG 和可手动完成的 OCR 模拟会话；真实识别由 e2e.html 测试。
import { runSuites, runScenarios, until, wait } from './helpers/test-runner.js';
import { openApp, stored, text, findButton } from './helpers/app-page.js';

const ocrItems = () => [
    { name: '龙泡泡浮空廷货组', price: 5074, discount: 153.7 },
    { name: '武侠电影货组', price: 3556, discount: 77.8 },
    { name: '选剑铸炉货组', price: 3482, discount: 74.1 },
    { name: '冬虫夏笋货组', price: null, discount: null },
    { name: '息壤色烟花货组', price: 2473, discount: 23.6 },
    { name: '岳研避瘴茶货组', price: 2452, discount: 22.6 },
    { name: '武陵冻梨货组', price: 1895, discount: -5.3 },
    { name: '竹荀', price: 1800, discount: -10 }
];

// Fixed vocabulary keeps this test independent of the maintained product list.
function stubDictionaryFetch(win) {
    const nativeFetch = win.fetch.bind(win);
    win.fetch = (url, options) =>
        new URL(url, win.location.href).pathname.endsWith('/data/product-names.txt')
            ? Promise.resolve(new win.Response('竹笋\n龙泡泡浮空艇货组\n'))
            : nativeFetch(url, options);
}

// Each recognition run stays pending until the test resolves or rejects it.
function stubRecognizer(win) {
    const sessions = [];
    win.OcrRecognizer.createSession = ({ onProgress = () => {} } = {}) => {
        const session = {
            runs: [],
            cancelled: false,
            disposed: false,
            onProgress,
            run(file) {
                onProgress({ label: '模拟识别中', progress: 0.5 });
                return new Promise((resolve, reject) =>
                    session.runs.push({ file, resolve, reject })
                );
            },
            cancel() {
                session.cancelled = true;
            },
            dispose() {
                session.disposed = true;
            }
        };
        sessions.push(session);
        return session;
    };
    return sessions;
}

// 生成有效的 PNG，验证选图与预览流程，无需外部图片文件。
async function createPng(win) {
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 32;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#2c2f36';
    ctx.fillRect(0, 0, 32, 32);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    return new win.File([blob], 'ui-test.png', { type: 'image/png' });
}

async function openPage() {
    const page = await openApp(
        {
            products: [{ name: '武侠电影货组', basePrice: 1800, discount: 1 }],
            friends: [{ name: '好友A', discounts: { 武侠电影货组: 5 } }]
        },
        { url: '../docs/index.html' }
    );
    const { doc, win } = page;
    stubDictionaryFetch(win);
    const sessions = stubRecognizer(win);
    const file = await createPng(win);
    const dialogButton = (label) => findButton(doc.querySelector('.import-dialog'), label);
    const selectFile = () => {
        const input = doc.querySelector('.import-dialog input[type=file]');
        const dt = new win.DataTransfer();
        dt.items.add(file);
        input.files = dt.files;
        input.dispatchEvent(new win.Event('change'));
    };
    const openDialog = async () => {
        const btn = await until(() => findButton(doc, '图片导入'), { interval: 200 });
        btn?.click();
        await wait(100);
        return btn;
    };
    return { ...page, sessions, file, dialogButton, selectFile, openDialog };
}

const rowName = (tr) => tr.querySelector('.inline-input').value;
const rowBox = (tr) => tr.querySelector('input[type=checkbox]');

// 选图、预览、勾选、校验并保存：只保存勾选的一行新增和一行更新。
async function importFlow({ ok, note }) {
    const page = await openPage();
    const { doc, win, sessions } = page;
    ok(await page.openDialog(), 'import button rendered');
    ok(doc.querySelector('.import-dialog'), 'import dialog opens');
    page.selectFile();
    const firstRun = await until(() => sessions[0]?.runs[0], { interval: 200 });
    ok(firstRun?.file.name === 'ui-test.png', 'selected image passed to recognizer');
    firstRun.resolve(ocrItems());
    const rows = await until(() => {
        const found = [...doc.querySelectorAll('.import-table tbody tr')];
        return found.length ? found : null;
    });
    ok(rows?.length === 8, 'preview rows: ' + (rows ? rows.length : 0));
    const headers = [...doc.querySelectorAll('.import-table thead th')].map(text);
    ok(
        JSON.stringify(headers) === JSON.stringify(['', '商品名称', '识别售价', '折扣比（%）']),
        'preview columns ' + JSON.stringify(headers)
    );
    ok(doc.querySelector('.import-tag.update'), 'existing product marked as update');
    const footer = () => text(doc.querySelector('.import-dialog .dialog-footer-note'));
    note('footer: ' + footer());

    await checkDictionaryRows(ok, rows);
    selectRows(rows, ['武侠电影货组', '冬虫夏笋货组']);
    await wait(100);
    note('footer after selection: ' + footer());
    await validateNewRow(page, ok, rows.find((tr) => rowName(tr) === '冬虫夏笋货组'));

    win.confirm = () => true;
    page.dialogButton('确认导入').click();
    await wait(300);
    const saved = stored('products');
    note('saved ' + JSON.stringify(saved));
    checkSavedProducts(ok, saved);
    ok(!doc.querySelector('.import-dialog'), 'dialog closed after import');
    ok(sessions[0].disposed, 'recognition session disposed after import');
    ok(!page.errors.length, 'no page errors ' + JSON.stringify(page.errors));
}

async function checkDictionaryRows(ok, rows) {
    const largeIncrease = rows.find((tr) => rowName(tr) === '龙泡泡浮空艇货组');
    ok(
        largeIncrease && !largeIncrease.textContent.includes('龙泡泡浮空廷货组'),
        'dictionary correction displays the corrected name without original OCR text'
    );
    ok(rowBox(largeIncrease).checked, 'recognized increase above 100 percent selected by default');
    const uncertain = rows.find((tr) => rowName(tr) === '竹荀');
    ok(uncertain && !rowBox(uncertain).checked, 'short-name ambiguity is not silently imported');
    findButton(uncertain.querySelector('.import-candidates'), '竹笋').click();
    await wait(0);
    ok(
        rowName(uncertain) === '竹笋',
        'dictionary candidate can be selected without an existing product'
    );
}

// Leaves exactly the named rows checked (the first row of each name).
function selectRows(rows, names) {
    const pending = new Set(names);
    for (const tr of rows) {
        const keep = pending.delete(rowName(tr));
        if (rowBox(tr).checked !== keep) {
            rowBox(tr).click();
        }
    }
}

// 新增行：重复名称和缺失折扣都必须禁用确认按钮，手动填写后恢复。
async function validateNewRow(page, ok, newRow) {
    const { doc, win } = page;
    const confirmBtn = page.dialogButton('确认导入');
    const input = async (el, value) => {
        el.value = value;
        el.dispatchEvent(new win.Event('input'));
        await wait(100);
    };
    const nameInput = newRow.querySelector('.inline-input');
    await input(nameInput, '武侠电影货组');
    ok(
        confirmBtn.disabled && doc.querySelector('.import-error'),
        'duplicate name blocks confirm: ' + text(doc.querySelector('.import-error'))
    );
    await input(nameInput, '冬虫夏笋货组');
    ok(
        confirmBtn.disabled && text(newRow.querySelector('.import-error')) === '折扣无效',
        'missing discount blocks confirm even after fixing name'
    );
    ok(text(newRow.querySelector('td.price')) === '—', 'unrecognized price stays empty');
    await input(newRow.querySelector('input[type=number]'), '153');
    ok(
        !confirmBtn.disabled && !newRow.querySelector('.import-error'),
        'manually filling 153 enables import without a recognized price'
    );
}

function checkSavedProducts(ok, saved) {
    const updated = saved.find((p) => p.name === '武侠电影货组');
    const added = saved.find((p) => p.name === '冬虫夏笋货组');
    ok(saved.length === 2, 'only checked rows saved');
    ok(
        updated?.basePrice === 1800 && updated.discount === 77.8,
        'update keeps basePrice 1800, discount 77.8'
    );
    ok(
        added?.basePrice === 2000 && added.discount === 153,
        'new product saves manually filled discount 153 with basePrice 2000'
    );
    ok(
        saved.every((p) => Object.keys(p).join() === 'name,basePrice,discount'),
        'product shape unchanged'
    );
    ok(stored('friends')[0].discounts['武侠电影货组'] === 5, 'friend discounts untouched');
}

// 取消：打开、选图、立即关闭，之后数据不变且无报错。
async function cancelDuringRecognition({ ok }) {
    const page = await openPage();
    const { doc, sessions } = page;
    const before = JSON.stringify(stored('products'));
    await page.openDialog();
    page.selectFile();
    const pendingRun = await until(() => sessions[0]?.runs[0], { interval: 200 });
    ok(Boolean(pendingRun), 'recognition pending before cancel');
    page.dialogButton('取消').click();
    ok(sessions[0].disposed, 'cancel disposes pending recognition session');
    // 故意让已关闭会话仍返回结果，验证过期任务不会写回页面。
    pendingRun.resolve(ocrItems());
    await wait(100);
    ok(JSON.stringify(stored('products')) === before, 'cancel during recognition changes nothing');
    ok(!doc.querySelector('.import-dialog'), 'dialog stays closed (stale task not written back)');
    ok(!page.errors.length, 'no page errors ' + JSON.stringify(page.errors));
}

// Controls dictionary completion independently of OCR to exercise cancellation races.
// Each race opens its own page so its state cannot leak into the next one.
const race = (scenario) => async ({ ok }) => {
    const page = await openPage();
    const { win, vm, sessions } = page;
    const before = JSON.stringify(stored('products'));
    const loadDictionary = win.OcrDictionary.load;
    const holdDictionary = () => {
        let release;
        win.OcrDictionary.load = () =>
            new Promise((resolve) => {
                release = resolve;
            });
        return () => release([]);
    };
    const openDialog = () => {
        vm.openImportDialog();
        vm.importState.file = page.file;
    };
    const begin = () => {
        const task = vm.startRecognition();
        const session = sessions.at(-1);
        return { task, session, run: session.runs.at(-1) };
    };
    const result = (name) => [{ name, price: 2000, discount: 0 }];
    try {
        openDialog();
        await scenario({ ok, page, vm, win, holdDictionary, openDialog, begin, result });
        if (JSON.stringify(stored('products')) !== before) {
            throw new Error('cancellation race changed saved products');
        }
    } finally {
        win.OcrDictionary.load = loadDictionary;
        vm.closeDialog();
    }
    if (page.errors.length) {
        throw new Error('page errors ' + JSON.stringify(page.errors));
    }
};

const cancelAfterOcr = race(async ({ ok, page, vm, holdDictionary, begin, result }) => {
    const releaseDictionary = holdDictionary();
    const pending = begin();
    pending.run.resolve(result('旧商品'));
    await wait(0);
    ok(
        vm.importState.status === 'running',
        'completed OCR waits for dictionary before showing results'
    );
    page.dialogButton('取消识别').click();
    const cancelledProgress = vm.importState.progress;
    pending.session.onProgress({ label: '旧进度', progress: 1 });
    ok(vm.importState.progress === cancelledProgress, 'cancelled task cannot update progress');
    releaseDictionary();
    await pending.task;
    ok(
        vm.importState.status === 'idle' && !vm.importState.rows.length && !vm.importState.error,
        'cancel after OCR completion blocks results when dictionary finishes later'
    );
});

// The replacement task can finish before the cancelled task's dictionary.
const retryFinishesFirst = race(async ({ ok, vm, win, holdDictionary, begin, result }) => {
    const releaseOldDictionary = holdDictionary();
    const old = begin();
    old.run.resolve(result('过期商品'));
    await wait(0);
    vm.cancelRecognition();
    win.OcrDictionary.load = async () => [];
    const replacement = begin();
    replacement.run.resolve(result('最新商品'));
    await replacement.task;
    const replacementProgress = vm.importState.progress;
    old.session.onProgress({ label: '过期进度', progress: 0.9 });
    releaseOldDictionary();
    await old.task;
    ok(
        vm.importState.status === 'done' && vm.importState.rows[0]?.name === '最新商品',
        'cancelled result cannot overwrite an already completed retry'
    );
    ok(
        vm.importState.progress === replacementProgress,
        'old session progress cannot overwrite retry progress'
    );
});

// A late rejection must not reset a replacement task to idle or show its error.
const lateRejection = race(async ({ ok, vm, win, begin, result }) => {
    win.OcrDictionary.load = async () => [];
    const oldFailure = begin();
    vm.cancelRecognition();
    const retry = begin();
    oldFailure.run.reject(new Error('过期任务失败'));
    await oldFailure.task;
    ok(
        vm.importState.status === 'running' && !vm.importState.error,
        'cancelled task rejection cannot reset or display errors on a running retry'
    );
    retry.run.resolve(result('重试商品'));
    await retry.task;
    ok(
        vm.importState.status === 'done' &&
            vm.importState.rows[0]?.name === '重试商品' &&
            !vm.importState.error,
        'retry succeeds after cancellation and late rejection'
    );
});

const closeWhileDictionaryPending = race(async ({ ok, vm, holdDictionary, begin, result }) => {
    const releaseDictionary = holdDictionary();
    const closed = begin();
    closed.run.resolve(result('关闭前商品'));
    await wait(0);
    vm.closeDialog();
    releaseDictionary();
    await closed.task;
    ok(
        vm.dialog === null && vm.importState.status === 'idle' && !vm.importState.rows.length,
        'closing while dictionary is pending blocks late results'
    );
});

const withCleanStorage = (suite) => async (reporter) => {
    try {
        await suite(reporter);
    } finally {
        localStorage.clear();
    }
};

await runSuites({
    import: withCleanStorage(importFlow),
    cancel: withCleanStorage(cancelDuringRecognition),
    races: withCleanStorage((reporter) =>
        runScenarios(reporter, {
            'cancel after OCR': () => cancelAfterOcr(reporter),
            'retry finishes first': () => retryFinishesFirst(reporter),
            'late rejection': () => lateRejection(reporter),
            'close while dictionary pending': () => closeWhileDictionaryPending(reporter)
        })
    )
});
