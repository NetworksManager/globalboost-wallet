'use strict';

// [GlobalBoost] The upstream integration tests assume rooms start without a lobby. This build
// turns the lobby on by default, so the suite runs with it off unless a test says otherwise
// (tests/test-gbNoRecording.js checks the shipped default).
module.exports = {
    require: ['tests/setup-env.js'],
};
