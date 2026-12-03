'use strict';

const assert = require('assert');
const { Socket } = require('net');

const {
  fixture,
  mustCall,
  setup,
} = require('./common.js');

const debug = false;

// Which sockets had setNoDelay() called on them, and with what
const calls = new Map();
const setNoDelay = Socket.prototype.setNoDelay;
Socket.prototype.setNoDelay = function(noDelay) {
  calls.set(this, noDelay);
  return setNoDelay.call(this, noDelay);
};

// Before connect() there is no socket yet: the setting has to wait for it
[
  { desc: 'no argument', args: [], expected: true },
  { desc: 'true', args: [ true ], expected: true },
  { desc: 'false', args: [ false ], expected: false },
  { desc: 'not called', args: undefined, expected: undefined },
].forEach(({ desc, args, expected }) => {
  const { client, server } = setup(
    `setNoDelay() before connect() (${desc})`,
    {
      client: { username: 'foo', password: 'bar' },
      server: { hostKeys: [ fixture('ssh_host_rsa_key') ] },
      debug,
    }
  );

  if (args)
    assert.strictEqual(client.setNoDelay(...args), client);

  server.on('connection', mustCall((conn) => {
    conn.on('authentication', mustCall((ctx) => {
      ctx.accept();
    }));
  }));

  client.on('ready', mustCall(() => {
    assert.strictEqual(calls.get(client._sock), expected);
    // And still reaches a socket that exists
    client.setNoDelay(false);
    assert.strictEqual(calls.get(client._sock), false);
    client.end();
  }));
});
