import { withFreshDictionary } from './dictionary-fixture.js';

export const createProducts = (discount = 50) => [
    { name: '商品A', basePrice: 2000, discount },
    { name: '商品B', basePrice: 2000, discount: 0 }
];

export const createCaptureRow = () => ({
    id: 'one',
    checked: true,
    productName: '商品A',
    friendName: '绘梦逐空#3847',
    price: 4657,
    observedLocalPrice: 4346,
    capturedAt: '2026-11-20T01:18:46.000Z'
});

export const detail = (name) => ({ page: 'detail', name, local: 3000 });
export const friend = (price = 3300) => ({
    page: 'friend',
    friendName: '好友#1234',
    price,
    percent: 10,
    top: true
});

export function createFrame() {
    const canvas = document.createElement('canvas');
    canvas.width = 1367;
    canvas.height = 706;
    return canvas;
}

export async function withCaptureDictionary(run) {
    return withFreshDictionary(async (dictionary) => {
        const nativeFetch = window.fetch;
        try {
            window.fetch = async () => new Response('竹笋\n龙泡泡浮空艇货组\n');
            await dictionary.load();
        } finally {
            window.fetch = nativeFetch;
        }
        return run();
    });
}
