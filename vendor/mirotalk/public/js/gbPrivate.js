'use strict';

/**
 * [GlobalBoost] Private-room switches for this build. Loaded before every other script
 * of the room page.
 *
 * thirdPartyModels
 *   Virtual backgrounds, auto framing and hand-gesture reactions run MediaPipe, which
 *   upstream downloads from cdn.jsdelivr.net together with model files from
 *   storage.googleapis.com the first time one of them is switched on. That request tells
 *   both companies the participant's IP address. They stay off until the files are
 *   served locally: copy @mediapipe/tasks-vision and the four model files under
 *   public/vendor/mediapipe/, point the URLs in background-effects.js and
 *   handGesture.js at them, then set this to true.
 */
window.GB_PRIVATE = Object.freeze({
    thirdPartyModels: false,
    // Emoji table for the pickers, served locally (the picker would fetch it from a CDN).
    emojiData: (() => {
        let cached = null;
        return () => {
            if (!cached) {
                cached = fetch('../vendor/emoji-mart/data/native.json').then((response) => {
                    if (!response.ok) throw new Error('emoji data unavailable');
                    return response.json();
                });
                cached.catch(() => (cached = null));
            }
            return cached;
        };
    })(),
});

document.addEventListener('DOMContentLoaded', () => {
    if (window.GB_PRIVATE.thirdPartyModels) return;
    // Controls of the features above: nothing behind them can work, so they are not shown.
    for (const id of ['gestureHandRaiseDiv', 'myHandGestureBtn']) {
        const element = document.getElementById(id);
        if (element) element.hidden = true;
    }
});
