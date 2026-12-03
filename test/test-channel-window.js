'use strict';

const assert = require('assert');

const Client = require('../lib/client.js');
const Server = require('../lib/server.js');
const { MAX_WINDOW } = require('../lib/Channel.js');

const {
  fixture,
  mustCall,
  setup,
} = require('./common.js');

const debug = false;
const hostKeys = [ fixture('ssh_host_rsa_key') ];

// Bad values are refused where the option is given
[ 0, MAX_WINDOW - 1, 2 ** 32, 1.5 * MAX_WINDOW + 0.5, '8388608', NaN ]
.forEach((channelWindow) => {
  assert.throws(() => new Server({ hostKeys, channelWindow }),
                /Invalid channelWindow/,
                `Server accepted ${channelWindow}`);
  assert.throws(() => {
    new Client().connect({ username: 'foo', sock: {}, channelWindow });
  }, /Invalid channelWindow/, `Client accepted ${channelWindow}`);
});

// The window each side announces, and what it is topped up to afterwards.
// The refill is the half that matters: with only the initial window raised a
// transfer would run on the default from the first refill on.
[
  { desc: 'default on both sides', client: undefined, server: undefined },
  { desc: 'larger on the server', client: undefined, server: 8 * MAX_WINDOW },
  { desc: 'larger on the client', client: 4 * MAX_WINDOW, server: undefined },
  { desc: 'larger on both sides',
    client: 4 * MAX_WINDOW,
    server: 8 * MAX_WINDOW },
].forEach((test) => {
  const clientWindow = (test.client || MAX_WINDOW);
  const serverWindow = (test.server || MAX_WINDOW);
  // More than the larger window, so both directions have to be refilled
  const total = 3 * Math.max(clientWindow, serverWindow);
  const chunk = Buffer.alloc(64 * 1024, 'a');

  const { client, server } = setup(
    `Channel window, ${test.desc}`,
    {
      client: { username: 'foo', password: 'bar', channelWindow: test.client },
      server: { hostKeys, channelWindow: test.server },
      debug,
      timeout: 60 * 1000,
    }
  );

  // Every window adjustment a side sends, as the window it results in
  const watchRefills = (conn, window, into) => {
    const proto = conn._protocol;
    const channelWindowAdjust = proto.channelWindowAdjust;
    proto.channelWindowAdjust = function(id, amount) {
      into.push(amount);
      assert(amount <= window, `Refill of ${amount} is over the window`);
      return channelWindowAdjust.call(this, id, amount);
    };
  };

  const pump = (stream, done) => {
    let sent = 0;
    (function write() {
      while (sent < total) {
        sent += chunk.length;
        if (!stream.write(chunk))
          return stream.once('drain', write);
      }
      done();
    })();
  };

  const serverRefills = [];
  const clientRefills = [];

  server.on('connection', mustCall((conn) => {
    conn.on('authentication', mustCall((ctx) => {
      ctx.accept();
    })).on('ready', mustCall(() => {
      watchRefills(conn, serverWindow, serverRefills);
      conn.on('session', mustCall((accept, reject) => {
        accept().on('exec', mustCall((accept, reject) => {
          const stream = accept();
          assert.strictEqual(stream.incoming.window, serverWindow);
          let received = 0;
          stream.on('data', (data) => {
            received += data.length;
            if (received === total) {
              // And back, to exercise the client's window the same way
              pump(stream, () => {
                stream.exit(0);
                stream.end();
              });
            }
          });
        }));
      }));
    }));
  }));

  client.on('ready', mustCall(() => {
    watchRefills(client, clientWindow, clientRefills);
    client.exec('cat', mustCall((err, stream) => {
      assert(!err, `Unexpected exec error: ${err}`);
      assert.strictEqual(stream.incoming.window, clientWindow);
      // What the other side announced is what we may send before waiting
      assert.strictEqual(stream.outgoing.window, serverWindow);

      let received = 0;
      stream.on('data', (data) => {
        received += data.length;
      }).on('close', mustCall(() => {
        assert.strictEqual(received, total);
        // A window that is only ever topped up to the default needs a refill
        // per megabyte or so. Topped up to its own size it needs a handful
        const fewerThan = (window) => Math.ceil(total / (window / 2)) + 2;
        const sum = (list) => list.reduce((a, b) => a + b, 0);
        for (const [ which, refills, window ] of [
          [ 'server', serverRefills, serverWindow ],
          [ 'client', clientRefills, clientWindow ],
        ]) {
          assert(refills.length > 0, `No ${which} refills`);
          assert(refills.length <= fewerThan(window),
                 `Too many ${which} refills: ${refills.length}`);
          // All of it was let through, in pieces of at least half a window
          assert(sum(refills) >= total - window,
                 `Too little refilled by the ${which}: ${sum(refills)}`);
          assert(Math.max(...refills) >= window / 2,
                 `The ${which} never refilled half of its window`);
        }
        client.end();
      }));
      pump(stream, () => {});
    }));
  }));
});
