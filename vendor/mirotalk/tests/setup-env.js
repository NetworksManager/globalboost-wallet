'use strict';

// [GlobalBoost] See .mocharc.js. Inherited by the servers the tests spawn.
if (process.env.LOBBY_ENABLED === undefined) process.env.LOBBY_ENABLED = 'false';
