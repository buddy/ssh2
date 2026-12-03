'use strict';

const assert = require('assert');

const {
  DEFAULT_KEX,
  mlkem768x25519Supported,
} = require('../lib/protocol/constants.js');

const {
  fixture,
  mustCall,
  setup,
} = require('./common.js');

const KEX = 'mlkem768x25519-sha256';
const debug = false;

if (!mlkem768x25519Supported) {
  assert(!DEFAULT_KEX.includes(KEX),
         'Unsupported kex must not be offered');
  console.log(`Skipping ${KEX} tests: no ML-KEM in this node`);
  process.exit(0);
}

assert.strictEqual(DEFAULT_KEX[0], KEX, 'Wrong most preferred kex');

function serve(server, onHandshake, sessions = 1) {
  server.on('connection', mustCall((conn) => {
    conn.on('handshake', onHandshake);
    conn.on('authentication', mustCall((ctx) => {
      ctx.accept();
    })).on('ready', mustCall(() => {
      conn.on('session', mustCall((accept, reject) => {
        accept().on('exec', mustCall((accept, reject, info) => {
          const stream = accept();
          stream.end(`ran: ${info.command}`);
          stream.exit(0);
        }));
      }, sessions));
    }));
  }));
}

function exec(client, done) {
  client.exec('uptime', mustCall((err, stream) => {
    assert(!err, `Unexpected exec error: ${err}`);
    let out = '';
    stream.on('data', (chunk) => {
      out += chunk;
    }).on('close', mustCall(() => {
      assert.strictEqual(out, 'ran: uptime');
      done();
    }));
    stream.resume();
  }));
}

// What both sides negotiate, with it requested explicitly and with nothing
// requested at all
[
  { desc: 'explicitly requested', algorithms: { kex: [ KEX ] } },
  { desc: 'by default', algorithms: undefined },
].forEach(({ desc, algorithms }) => {
  const { client, server } = setup(
    `${KEX} ${desc}`,
    {
      client: { username: 'foo', password: 'bar', algorithms },
      server: { hostKeys: [ fixture('ssh_host_rsa_key') ], algorithms },
      debug,
    }
  );

  serve(server, mustCall((negotiated) => {
    assert.strictEqual(negotiated.kex, KEX, 'Wrong server kex');
  }));

  client.on('handshake', mustCall((negotiated) => {
    assert.strictEqual(negotiated.kex, KEX, 'Wrong client kex');
  })).on('ready', mustCall(() => {
    exec(client, () => client.end());
  }));

  if (algorithms) {
    // The exchange class is not exported, so it is taken from a connection
    // that has used it
    let Exchange;
    client.on('handshake', () => {
      Exchange = client._protocol._kex.constructor;
    }).on('close', mustCall(() => testMalformed(Exchange)));
  }
});

// A peer without it still gets a classical exchange
[
  { desc: 'client without it', which: 'client' },
  { desc: 'server without it', which: 'server' },
].forEach(({ desc, which }) => {
  const classical = { kex: [ 'curve25519-sha256' ] };
  const { client, server } = setup(
    `${KEX} fallback, ${desc}`,
    {
      client: {
        username: 'foo',
        password: 'bar',
        algorithms: (which === 'client' ? classical : undefined),
      },
      server: {
        hostKeys: [ fixture('ssh_host_rsa_key') ],
        algorithms: (which === 'server' ? classical : undefined),
      },
      debug,
    }
  );

  serve(server, mustCall((negotiated) => {
    assert.strictEqual(negotiated.kex, 'curve25519-sha256');
  }));

  client.on('ready', mustCall(() => {
    exec(client, () => client.end());
  }));
});

// A rekey makes new keys with it too, and the connection goes on with them
{
  const algorithms = { kex: [ KEX ] };
  const { client, server } = setup(
    `${KEX} rekey`,
    {
      client: { username: 'foo', password: 'bar', algorithms },
      server: { hostKeys: [ fixture('ssh_host_rsa_key') ], algorithms },
      debug,
    }
  );

  let rekeyed;
  server.on('connection', mustCall((conn) => {
    rekeyed = (done) => conn.rekey(mustCall((err) => {
      assert(!err, `Unexpected rekey error: ${err}`);
      done();
    }));
  }));
  serve(server, mustCall((negotiated) => {
    assert.strictEqual(negotiated.kex, KEX, 'Wrong server kex');
  }, 2), 2);

  client.on('handshake', mustCall((negotiated) => {
    assert.strictEqual(negotiated.kex, KEX, 'Wrong client kex');
  }, 2)).on('ready', mustCall(() => {
    exec(client, () => {
      rekeyed(() => exec(client, () => client.end()));
    });
  }));
}

// A value of the wrong size ends the handshake instead of being used. Both
// directions, one after the other as they patch the same prototype: the
// client's public keys cut short, then the server's reply.
function testMalformed(Exchange, which = 'client') {
  const getPublicKey = Exchange.prototype.getPublicKey;
  const algorithms = { kex: [ KEX ] };
  const { client, server } = setup(
    `${KEX} malformed ${which} value`,
    {
      client: { username: 'foo', password: 'bar', algorithms },
      server: { hostKeys: [ fixture('ssh_host_rsa_key') ], algorithms },
      debug,
      noForceClientReady: true,
      noForceServerReady: true,
      noClientError: true,
      noServerError: true,
    }
  );

  // The side whose value is cut short
  let bad;
  Exchange.prototype.getPublicKey = function() {
    const value = getPublicKey.call(this);
    return (this._protocol === bad ? value.slice(1) : value);
  };

  // Reported by the side that received it
  const onError = mustCall((err) => {
    assert(/Invalid length of the remote key exchange value/.test(err),
           `Wrong error: ${err}`);
  });
  const notReady = () => assert(false, 'Handshake must not complete');

  server.on('connection', mustCall((conn) => {
    if (which === 'server')
      bad = conn._protocol;
    conn.on('error', (which === 'client' ? onError : () => {}))
        .on('ready', notReady);
  }));

  const connect = client.connect;
  client.connect = function(...args) {
    const ret = connect.apply(this, args);
    if (which === 'client')
      bad = this._protocol;
    return ret;
  };
  client.on('error', (which === 'server' ? onError : () => {}))
        .on('ready', notReady)
        .on('close', mustCall(() => {
    Exchange.prototype.getPublicKey = getPublicKey;
    if (which === 'client')
      testMalformed(Exchange, 'server');
  }));
}
