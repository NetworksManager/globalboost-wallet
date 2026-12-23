'use strict';

// [GlobalBoost] Pictures put on the whiteboard or behind the camera are resized in the browser
// (downsizeImage in public/js/client.js). The canvas and the image are stand-ins here.

const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const roomSource = fs.readFileSync(path.join(__dirname, '..', 'public/js/client.js'), 'utf8');

function extract(name) {
    const start = roomSource.indexOf(`async function ${name}(`);
    assert.ok(start > -1, `${name} must exist in client.js`);
    return roomSource.slice(start, roomSource.indexOf('\n}\n', start) + 2);
}

const constant = (name) => {
    const line = roomSource.match(new RegExp(`^const ${name} = .*;$`, 'm'));
    assert.ok(line, `${name} must exist in client.js`);
    return line[0];
};

describe('picture resizing in rooms', () => {
    // bytesPerPixel stands in for how well a picture compresses
    function setup({ width, height, alpha = 255, bytesPerPixel = 0.2, opens = true }) {
        const canvases = [];
        const revoked = [];
        const context = vm.createContext({
            Math,
            console: { warn() {} },
            URL: { createObjectURL: () => 'blob:picture', revokeObjectURL: (url) => revoked.push(url) },
            Image: class {
                naturalWidth = width;
                naturalHeight = height;
                async decode() {
                    if (!opens) throw new Error('cannot decode');
                }
            },
            document: {
                createElement() {
                    const canvas = {
                        getContext: () => ({
                            drawImage() {},
                            getImageData: () => ({ data: new Uint8ClampedArray([1, 2, 3, 255, 1, 2, 3, alpha]) }),
                        }),
                        toBlob: (done, type) =>
                            done({ type, size: Math.round(canvas.width * canvas.height * bytesPerPixel) }),
                    };
                    canvases.push(canvas);
                    return canvas;
                },
            },
        });
        vm.runInContext(`${constant('imageMaxSide')}\n${extract('downsizeImage')}`, context);
        return { downsize: context.downsizeImage, canvases, revoked };
    }

    it('makes a phone photo 1800 pixels on its longest side, as JPEG', async () => {
        const { downsize, canvases, revoked } = setup({ width: 3024, height: 4032 });
        const out = await downsize({ size: 5_000_000 });
        assert.equal(out.type, 'image/jpeg');
        assert.deepEqual([canvases[0].width, canvases[0].height], [1350, 1800]);
        assert.deepEqual(revoked, ['blob:picture']);
    });

    it('keeps a picture that already fits', async () => {
        const { downsize, canvases } = setup({ width: 1800, height: 900 });
        const file = { size: 100_000 };
        assert.equal(await downsize(file, 450_000), file);
        assert.equal(canvases.length, 0);
    });

    it('goes on until the picture fits the byte budget', async () => {
        const { downsize, canvases } = setup({ width: 4000, height: 3000, bytesPerPixel: 0.6 });
        const out = await downsize({ size: 9_000_000 }, 450_000);
        assert.ok(out.size <= 450_000);
        assert.ok(canvases.length > 1);
        assert.ok(canvases.at(-1).width >= 800, 'not made smaller than it has to be');
    });

    it('keeps transparent parts by using PNG', async () => {
        const { downsize } = setup({ width: 3000, height: 3000, alpha: 0 });
        assert.equal((await downsize({ size: 5_000_000 })).type, 'image/png');
    });

    it('takes a photo that WebKit scaled for opaque (it leaves 254 instead of 255)', async () => {
        const { downsize } = setup({ width: 4000, height: 3000, alpha: 254 });
        assert.equal((await downsize({ size: 5_000_000 })).type, 'image/jpeg');
    });

    it('never makes a side smaller than one pixel', async () => {
        const { downsize, canvases } = setup({ width: 20_000, height: 2 });
        await downsize({ size: 5_000_000 });
        assert.deepEqual([canvases[0].width, canvases[0].height], [1800, 1]);
    });

    it('returns a file the browser cannot open as it is', async () => {
        const { downsize } = setup({ width: 0, height: 0, opens: false });
        const file = { size: 5_000_000 };
        assert.equal(await downsize(file), file);
    });

    it('is used for the whiteboard and the camera background, with a budget under the message cap', () => {
        assert.match(extract('renderImageToCanvas'), /await downsizeImage\(wbCanvasImg, wbImageMaxBytes\)/);
        assert.match(extract('useCameraBackgroundFile'), /file = await downsizeImage\(file\)/);
        const budget = Number(
            constant('wbImageMaxBytes')
                .match(/[\d_]+(?=;)/)[0]
                .replaceAll('_', '')
        );
        assert.ok((budget * 4) / 3 < 2_000_000);
    });
});
