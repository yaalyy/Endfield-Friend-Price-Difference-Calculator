import { until } from './test-runner.js';

// Seeds localStorage, loads the real app into the #app iframe and waits for Vue to mount.
// Values that are not strings are stored as JSON, matching what the app itself writes.
export async function openApp(state, { url = '../docs/index.html?t=' + Date.now() } = {}) {
    const frame = document.getElementById('app');
    if (state) {
        localStorage.clear();
        for (const [key, value] of Object.entries(state)) {
            localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
        }
    }
    await new Promise((resolve) => {
        frame.addEventListener('load', resolve, { once: true });
        frame.src = url;
    });
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    const errors = [];
    win.addEventListener('error', (e) => errors.push(e.message));
    win.addEventListener('unhandledrejection', (e) => errors.push(String(e.reason)));
    const app = await until(() => doc.getElementById('app').__vue_app__);
    if (!app) {
        throw new Error('Vue app did not mount');
    }
    return { frame, doc, win, vm: app._instance.proxy, errors };
}

export const stored = (key) => JSON.parse(localStorage.getItem(key));
export const text = (el) => (el ? el.textContent.trim() : null);
export const findButton = (root, label) =>
    [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
