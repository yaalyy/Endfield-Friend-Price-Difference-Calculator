import { runScenarios, wait } from '../helpers/test-runner.js';
import {
    createProducts,
    detail,
    friend,
    withCaptureDictionary
} from '../helpers/capture-fixtures.js';

const WIDTH = 1379;
const HEIGHT = 792;

// A native canvas stands in for the shared video, so drawImage reads real browser pixels.
// tick() advances the clock and delivers one requestVideoFrameCallback frame.
function createRig(createSession, products, extra = {}) {
    const r = {
        callback: null,
        clock: performance.now(),
        media: 0,
        stops: 0,
        diag: [],
        states: []
    };
    const source = document.createElement('canvas');
    source.width = WIDTH;
    source.height = HEIGHT;
    Object.assign(source, {
        videoWidth: WIDTH,
        videoHeight: HEIGHT,
        readyState: 4,
        muted: false,
        play: () => Promise.resolve(),
        pause: () => {},
        requestVideoFrameCallback: (cb) => {
            r.callback = cb;
            return 1;
        },
        cancelVideoFrameCallback: () => {
            r.callback = null;
        }
    });
    r.source = source;
    r.paint = (v) => {
        const c = source.getContext('2d');
        c.fillStyle = `rgb(${v},${v},${v})`;
        c.fillRect(0, 0, source.width, source.height);
    };
    r.paint(70);
    r.track = {
        readyState: 'live',
        muted: false,
        stop() {
            r.stops++;
        },
        getSettings: () => ({ width: WIDTH, height: HEIGHT })
    };
    r.stream = { getVideoTracks: () => [r.track], getTracks: () => [r.track] };
    r.tick = async (ms = 510) => {
        r.clock += ms;
        r.media += 1;
        const cb = r.callback;
        r.callback = null;
        if (cb) {
            cb(r.clock, { mediaTime: r.media });
        }
        await wait(0);
    };
    r.ticks = async (count, ms) => {
        for (let i = 0; i < count; i++) {
            await r.tick(ms);
        }
    };
    r.session = createSession({
        layout: GameCaptureModel.defaultLayout(),
        products: () => products,
        getDisplayMedia: () => Promise.resolve(r.stream),
        createVideo: () => source,
        createOcr: () => ({ prepare: async () => {}, dispose: async () => {} }),
        onDiagnostic: (d) => r.diag.push(d),
        onState: (s) => r.states.push(s),
        ...extra
    });
    r.last = () => r.diag.at(-1);
    r.events = (type) => (r.diag.length ? r.last().events.filter((e) => e.type === type).length : 0);
    return r;
}

// Each OCR read stays pending until the scenario resolves it.
function pendingReads() {
    const reads = [];
    return {
        reads,
        readFrame: () => new Promise((res, rej) => reads.push({ res, rej })),
        resolveLast: async (value) => {
            reads.at(-1).res(value);
            await wait(0);
        }
    };
}

// Replaces navigator.mediaDevices.getDisplayMedia for the duration of body().
async function withoutDisplayMedia(body) {
    const original = navigator.mediaDevices.getDisplayMedia;
    navigator.mediaDevices.getDisplayMedia = undefined;
    try {
        return await body();
    } finally {
        navigator.mediaDevices.getDisplayMedia = original;
    }
}

// Slow OCR, pause/resume, stale results, frame validity and the end of browser sharing.
async function slowOcrLifecycle({ ok, rig }) {
    const ocr = pendingReads();
    const observed = [];
    let disposed = 0;
    const r = rig({
        createOcr: () => ({
            prepare: () => Promise.resolve(),
            dispose: async () => {
                disposed++;
            }
        }),
        readFrame: ocr.readFrame,
        onCandidate: (c) => observed.push(c)
    });
    const { session } = r;
    await session.prepare();
    await session.start();
    await r.ticks(15);
    ok(
        ocr.reads.length === 1 && session.queueSize <= 1,
        'slow OCR keeps one running and at most latest pending frame'
    );
    session.pause();
    await ocr.resolveLast(friend());
    ok(observed.length === 0, 'pause rejects in-flight result');
    session.resume();
    r.paint(110);
    await r.ticks(3);
    ok(ocr.reads.length === 2, 'resume restarts from detail wait');
    r.paint(190);
    await r.tick();
    await ocr.resolveLast(friend());
    ok(observed.length === 0, 'page changes reject late OCR in production scheduler');

    const samples = r.last().samples;
    await r.tick(4001);
    ok(r.last().longestGapMs >= 4001, 'actual frame gap diagnostic measured');
    ok(r.last().samples > samples, 'static pixels with new video timestamps remain valid');
    const latestSamples = r.last().samples;
    const duplicate = r.callback;
    r.callback = null;
    duplicate(r.clock + 510, { mediaTime: r.media });
    await wait(0);
    ok(r.last().samples === latestSamples, 'old media timestamp is not a new frame');
    r.paint(0);
    await r.tick();
    ok(
        r.last().events.at(-1).type === 'black-frame',
        'black frame clears association instead of OCR'
    );

    r.paint(80);
    r.track.onmute();
    ok(r.events('track-muted') > 0, 'track mute diagnostic');
    r.track.muted = false;
    r.track.onunmute();
    r.track.onended();
    await wait(0);
    ok(
        !session.active && r.stops === 1 && disposed === 1,
        'browser sharing ended stops tracks and OCR'
    );
    await session.stop();
    await session.dispose();
    await session.dispose();
    ok(r.stops === 1 && r.callback === null, 'stop/dispose idempotent without callback leak');
    ok(
        r.last().events.length <= 500 && !JSON.stringify(r.last()).includes('data:image'),
        'bounded diagnostic contains no screenshots'
    );
}

// Detail confirmation followed by one friend quote, then aspect-ratio pause.
async function detailToFriend({ ok, rig }) {
    const ocr = pendingReads();
    const results = [];
    const r = rig({ readFrame: ocr.readFrame, onCandidate: (c) => results.push(c) });
    const { session } = r;
    await session.prepare();
    await session.start();
    r.paint(65);
    await r.ticks(9);
    await ocr.resolveLast(detail('商品A'));
    await r.ticks(3);
    await ocr.resolveLast(detail('商品A'));
    ok(
        ocr.reads.length === 2 && session.queueSize === 0,
        'confirmation discards a queued third OCR of unchanged detail'
    );
    r.paint(175);
    await r.ticks(3);
    await ocr.resolveLast(friend());
    await r.ticks(2);
    await ocr.resolveLast(friend());
    ok(
        results.length === 1 && results[0].productName === '商品A' && results[0].checked,
        'production scheduler carries confirmed detail into one correct friend candidate'
    );
    const completedReads = ocr.reads.length;
    await r.ticks(5);
    ok(
        ocr.reads.length === completedReads,
        'confirmed unchanged friend page does not repeatedly OCR'
    );
    r.source.videoWidth = 1000;
    await r.tick();
    ok(session.paused, 'aspect ratio change pauses automatic recognition');
    await session.dispose();
}

async function diagnosticsOnlyMode({ ok, rig }) {
    let reads = 0;
    const r = rig({
        readFrame: async () => {
            reads++;
            return friend();
        }
    });
    r.session.setDiagnosticsOnly(true);
    await r.session.start();
    await r.ticks(6);
    ok(
        r.session.diagnostic().samples > 0 && reads === 0,
        'diagnostics-only mode captures frames without model or OCR'
    );
    await r.session.dispose();
}

// Without requestVideoFrameCallback the controller polls the decoded frame count.
async function timerFallback({ ok, createSession }) {
    const r = createRig(() => null, []);
    r.source.requestVideoFrameCallback = undefined;
    let decoded = 1;
    r.source.getVideoPlaybackQuality = () => ({ totalVideoFrames: decoded });
    const fallback = createSession({
        getDisplayMedia: () => Promise.resolve(r.stream),
        createVideo: () => r.source,
        diagnosticsOnly: true
    });
    const samples = () => fallback.diagnostic().samples;
    await fallback.start();
    await wait(160);
    const first = samples();
    await wait(550);
    ok(samples() === first, 'fallback skips unchanged decoded frame count');
    decoded++;
    await wait(160);
    ok(samples() > first, 'fallback timer samples a new decoded frame');
    await fallback.stop();
    const stopped = samples();
    decoded++;
    await wait(160);
    ok(samples() === stopped, 'fallback timer stops without residual sampling');
    await fallback.dispose();
}

async function startupFailures({ ok, createSession }) {
    const refused = createSession({
        getDisplayMedia: () => Promise.reject(new DOMException('denied', 'NotAllowedError'))
    });
    try {
        await refused.start();
        ok(false, 'sharing refusal rejects');
    } catch (e) {
        ok(!refused.active, 'sharing refusal safely stops');
    }
    await refused.dispose();

    const bad = createSession({
        createOcr: () => ({
            prepare: () => Promise.reject(new Error('model fail')),
            dispose: () => Promise.resolve()
        })
    });
    try {
        await bad.prepare();
        ok(false, 'model failure');
    } catch (e) {
        ok(e.message === 'model fail', 'model load failure exposed');
    }
    await bad.dispose();

    await withoutDisplayMedia(async () => {
        const unsupported = createSession();
        ok(
            unsupported.supportError().includes('不支持'),
            'unsupported sharing API has explicit reason'
        );
        await unsupported.dispose();
    });

    let resolvePrepare;
    const late = createSession({
        createOcr: () => ({
            prepare: () =>
                new Promise((r) => {
                    resolvePrepare = r;
                }),
            dispose: () => Promise.resolve()
        })
    });
    const preparation = late.prepare().then(
        () => false,
        () => true
    );
    await late.stop();
    resolvePrepare();
    ok(await preparation, 'stopped preparation cannot report model ready');
    await late.dispose();
}

async function fastConfirmation({ ok, rig }) {
    let current = detail('商品A');
    let reads = 0;
    const seen = [];
    const r = rig({
        readFrame: async () => {
            reads++;
            return current;
        },
        onCandidate: (c) => seen.push(c)
    });
    await r.session.prepare();
    await r.session.start();
    await r.ticks(5, 140);
    ok(
        r.states.at(-1) === '等待好友价格' && reads === 2,
        'stable detail confirms within 700 ms with two independent OCR reads'
    );
    current = friend();
    r.paint(180);
    await r.ticks(5, 140);
    ok(
        seen.length === 1 && seen[0].productName === '商品A' && seen[0].checked && reads === 4,
        'stable friend quote confirms within 700 ms without removing the second OCR read'
    );
}

async function animatedTransition({ ok, rig }) {
    let current = detail('商品A');
    const seen = [];
    const r = rig({ readFrame: async () => current, onCandidate: (c) => seen.push(c) });
    await r.session.prepare();
    await r.session.start();
    await r.ticks(8, 260);
    ok(
        r.states.at(-1) === '等待好友价格',
        'animated-transition fixture confirms the initial product'
    );
    r.paint(110);
    await r.tick(260);
    r.paint(145);
    await r.tick(260);
    current = friend();
    r.paint(180);
    await r.ticks(8, 260);
    ok(
        seen.length === 1 && seen[0].productName === '商品A' && seen[0].checked,
        'production scheduler preserves product through multiple animation frames'
    );
}

async function friendRowsLoadLate({ ok, rig }) {
    let current = detail('商品A');
    const seen = [];
    const r = rig({
        readFrame: async (ocr, frame, layout, context) =>
            current.page === 'friend' ? { ...current, top: !!context } : current,
        onCandidate: (c) => seen.push(c)
    });
    await r.session.prepare();
    await r.session.start();
    await r.ticks(8, 260);
    current = { ...friend(), friendName: '', price: null, percent: null };
    r.paint(110);
    await r.ticks(3, 260);
    ok(
        r.last().currentProduct === '商品A' && seen.length === 0,
        'production scheduler retains product after the first empty friend-page read'
    );
    current = friend();
    r.paint(180);
    await r.ticks(8, 260);
    ok(
        seen.length === 1 && seen[0].productName === '商品A' && seen[0].checked,
        'production scheduler preserves context when friend rows load after the title'
    );
    const events = r.last().events;
    const loading = events.some(
        (e) => e.type === 'state' && e.currentProduct === '商品A' && e.state.includes('加载中')
    );
    const accepted = events.some(
        (e) => e.type === 'recognition' && e.productBefore === '商品A' && e.accepted
    );
    ok(
        loading && accepted,
        'diagnostics record product association while loading and when accepting a quote'
    );
}

async function busyQueue({ ok, rig }) {
    const { reads, readFrame } = pendingReads();
    const r = rig({ readFrame });
    await r.session.prepare();
    await r.session.start();
    r.paint(65);
    await r.ticks(5);
    ok(
        reads.length === 1 && r.session.queueSize === 1,
        'busy OCR queues the latest stable frame'
    );
    r.paint(150);
    await r.tick();
    reads[0].res(detail('商品A'));
    await wait(0);
    ok(
        reads.length === 1 && r.session.queueSize === 0,
        'queued frame from a superseded screen is dropped, not read'
    );
    for (let i = 0; i < 10 && reads.length < 2; i++) {
        await r.tick();
    }
    reads[1].res(detail('商品A'));
    await wait(0);
    for (let i = 0; i < 10 && reads.length < 3; i++) {
        await r.tick();
    }
    await r.ticks(2);
    const queued = r.session.queueSize;
    reads[2].res(detail('商品A'));
    await wait(0);
    ok(
        queued === 1 && r.session.queueSize === 0 && reads.length === 3,
        'frame queued behind the confirming read is discarded'
    );
}

async function ocrFailure({ ok, rig }) {
    const r = rig({ readFrame: () => Promise.reject(new Error('识别崩溃')) });
    await r.session.prepare();
    await r.session.start();
    r.paint(65);
    await r.ticks(3);
    await wait(0);
    ok(
        r.events('ocr-error') === 1 && r.states.at(-1).includes('识别崩溃'),
        'OCR failure clears association and is reported'
    );
}

// Model progress, visibility, invalid frames, freeze, layout changes and the stall watchdog.
async function frameGuards({ ok, rig }) {
    const r = rig({
        diagnosticsOnly: true,
        createOcr: (o) => ({
            prepare: async () => {
                o.onProgress({ label: '下载模型 50%' });
            },
            dispose: async () => {}
        })
    });
    ok(r.session.freeze() === null, 'freeze before sharing returns nothing');
    await r.session.prepare();
    ok(r.states.includes('下载模型 50%'), 'model progress forwarded');
    await r.session.start();
    document.dispatchEvent(new Event('visibilitychange'));
    ok(r.events('visibility') === 1, 'visibility change logged');
    await r.tick();
    r.track.muted = true;
    await r.tick();
    ok(r.events('invalid-frame') === 1, 'frame from a muted track rejected');
    r.track.muted = false;
    r.source.width = 0;
    await r.tick();
    ok(r.events('read-error') === 1, 'unreadable frame reported');
    r.source.width = WIDTH;
    r.paint(70);
    const still = r.session.freeze();
    ok(
        still && still.width === WIDTH && still.height === HEIGHT && r.session.paused,
        'freeze copies the frame and pauses'
    );
    r.session.resume();

    let threw = false;
    try {
        r.session.setLayout({});
    } catch (e) {
        threw = e.message === '区域无效';
    }
    const next = GameCaptureModel.defaultLayout();
    next.aspect = WIDTH / HEIGHT;
    r.session.setLayout(next);
    ok(threw && r.events('layout-change') === 1, 'invalid layout rejected; valid layout applied');

    r.clock -= 10000;
    await r.tick();
    const published = r.diag.length;
    await wait(1100);
    ok(
        r.events('frame-gap') === 1 &&
            r.diag.length > published + 1 &&
            r.last().longestFrameGapMs >= 3000,
        'watchdog reports a stalled stream once, then keeps publishing'
    );
}

async function startRaces({ ok, rig, createSession }) {
    await withoutDisplayMedia(async () => {
        const diag = [];
        const s = createSession({ onDiagnostic: (d) => diag.push(d) });
        let rejected = false;
        try {
            await s.start();
        } catch (e) {
            rejected = e.message.includes('不支持');
        }
        ok(
            rejected && diag.at(-1).events.some((e) => e.type === 'unsupported'),
            'start on unsupported browser rejects with reason'
        );
    });

    const picker = rig({
        getDisplayMedia: () => {
            throw new TypeError('picker unavailable');
        }
    });
    let name = '';
    try {
        await picker.session.start();
    } catch (e) {
        name = e.name;
    }
    ok(
        name === 'TypeError' && picker.events('share-error') === 1 && !picker.session.active,
        'synchronous picker failure rejects'
    );

    let grant;
    const granted = rig({
        getDisplayMedia: () =>
            new Promise((res) => {
                grant = res;
            })
    });
    const grantStart = granted.session.start();
    await granted.session.stop();
    grant(granted.stream);
    await grantStart;
    ok(
        granted.stops === 1 && !granted.session.active && granted.callback === null,
        'stream granted after stop is released immediately'
    );

    let played;
    const playing = rig();
    playing.source.play = () =>
        new Promise((res) => {
            played = res;
        });
    const playStart = playing.session.start();
    await wait(0);
    playing.session.stop();
    played();
    await playStart;
    ok(
        playing.stops === 1 && !playing.session.active && playing.callback === null,
        'stop while video starts leaves nothing running'
    );
}

// Fake OCR that answers each requested region from a fixed text table.
function tableOcr(table, calls = []) {
    return {
        calls,
        recognizeRegions: async (frame, regions) => {
            calls.push(Object.keys(regions));
            return Object.fromEntries(
                Object.keys(regions).map((k) => [k, { text: table[k] || '', confidence: 99 }])
            );
        }
    };
}

// No-scroll mode trusts only a newly confirmed detail -> friend transition.
async function noScrollReads({ ok }) {
    const layout = GameCaptureModel.defaultLayout();
    layout.noScroll = true;
    const frame = document.createElement('canvas');
    frame.width = 1367;
    frame.height = 706;
    const friendPage = { friendTitle: '好友价格', name: '好友#1', price: '3300' };
    const read = (ocr, context) => GameCapture.readFrame(ocr, frame, layout, context);

    ok(
        !(await read(tableOcr(friendPage), null)).top &&
            (await read(tableOcr(friendPage), { name: '商品A' })).top,
        'no-scroll mode requires fresh detail context'
    );

    const friendOcr = tableOcr(friendPage);
    const friendRead = await read(friendOcr, { name: '商品A' });
    ok(
        friendRead.page === 'friend' &&
            friendRead.price === 3300 &&
            !friendOcr.calls.some((keys) => keys.includes('detailTitle')),
        'a clear friend title avoids redundant OCR of the overlapping detail title'
    );

    const detailOcr = tableOcr({
        detailTitle: '购买物资',
        name: '商品A',
        localLabel: '今日售价',
        local: '3000'
    });
    const detailRead = await read(detailOcr, null);
    ok(
        detailRead.page === 'detail' &&
            detailRead.name === '商品A' &&
            detailRead.local === 3000 &&
            detailOcr.calls.some((keys) => keys.includes('detailTitle')),
        'unreadable first title falls back to the calibrated detail title'
    );
}

const SCENARIOS = {
    'slow OCR lifecycle': slowOcrLifecycle,
    'detail to friend': detailToFriend,
    'diagnostics-only mode': diagnosticsOnlyMode,
    'timer fallback': timerFallback,
    'startup failures': startupFailures,
    'fast confirmation': fastConfirmation,
    'animated transition': animatedTransition,
    'friend rows load late': friendRowsLoadLate,
    'busy queue': busyQueue,
    'OCR failure': ocrFailure,
    'frame guards': frameGuards,
    'start races': startRaces,
    'no-scroll reads': noScrollReads
};

// Every scenario gets its own sessions; they are disposed even when the scenario throws.
export async function runControllerTests(reporter) {
    return withCaptureDictionary(async () => {
        const products = createProducts();
        const scenarios = Object.fromEntries(
            Object.entries(SCENARIOS).map(([name, scenario]) => [
                name,
                async () => {
                    const sessions = [];
                    const createSession = (options) => {
                        const session = GameCapture.createSession(options);
                        sessions.push(session);
                        return session;
                    };
                    const rig = (extra) => createRig(createSession, products, extra);
                    try {
                        await scenario({ ok: reporter.ok, rig, createSession });
                    } finally {
                        await Promise.all(sessions.map((session) => session.dispose()));
                    }
                }
            ])
        );
        await runScenarios(reporter, scenarios);
    });
}
