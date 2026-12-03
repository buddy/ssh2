'use strict';

const assert = require('assert');

const {
  fixture,
  mustCall,
  setup,
} = require('./common.js');

const debug = false;

// A connection emits 'close' before its channels are closed, so a handler
// there can still close one. That write has nowhere to go and is dropped. With
// compression it used to throw 'Invalid Zlib instance' out of the handler.
[ 'none', 'zlib@openssh.com' ].forEach((compress) => {
  [ 'sftp', 'exec' ].forEach((type) => {
    const algorithms = { compress: [ compress ] };
    const { client, server } = setup(
      `Channel (${type}) closed after the connection is gone (${compress})`,
      {
        client: { username: 'foo', password: 'bar', algorithms },
        server: { hostKeys: [ fixture('ssh_host_rsa_key') ], algorithms },
        debug,
        noClientError: true,
        noServerError: true,
      }
    );

    server.on('connection', mustCall((conn) => {
      let channel;
      conn.on('authentication', mustCall((ctx) => {
        ctx.accept();
      })).on('ready', mustCall(() => {
        conn.on('session', mustCall((accept, reject) => {
          accept().on(type, mustCall((accept, reject) => {
            channel = accept();
            // The peer just vanishes
            client._sock.destroy();
          }));
        }));
      })).on('error', () => {
        // ECONNRESET, depending on timing
      }).on('close', mustCall(() => {
        assert(channel, 'Missing channel');
        assert.strictEqual(channel.outgoing.state, 'open');
        if (type === 'sftp')
          channel.destroy();
        else
          channel.close();
      }));
    }));

    client.on('error', () => {}).on('ready', mustCall(() => {
      if (type === 'sftp')
        client.sftp(mustCall((err) => assert(err, 'Expected error')));
      else
        client.exec('uptime', mustCall((err) => assert(err, 'Expected error')));
    }));
  });
});
