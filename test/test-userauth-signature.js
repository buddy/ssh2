'use strict';

const assert = require('assert');

const {
  fixture,
  fixtureKey,
  mustCall,
  mustNotCall,
  setup,
} = require('./common.js');

const { generateKeyPairSync, parseKey } = require('../lib/index.js').utils;

const serverCfg = { hostKeys: [ fixture('ssh_host_rsa_key') ] };
// There is no Ed25519 fixture
const ed25519Key = (() => {
  const raw = generateKeyPairSync('ed25519').private;
  return { raw, key: parseKey(raw) };
})();
const debug = false;

// accept() only logs a client in with a signature made with the key it
// offered. An application that accepts as soon as it recognizes the public
// key, which is not a secret, must not be logging in whoever knows that key.
const otherKey = fixtureKey('openssh_new_rsa');
const forgeries = {
  'signature changed': (ctx) => {
    ctx.signature[ctx.signature.length - 1] ^= 0x01;
  },
  'signature of other data': (ctx) => {
    ctx.blob = Buffer.concat([ ctx.blob, Buffer.from('x') ]);
  },
  'signature of another key': (ctx) => {
    ctx.key = {
      algo: otherKey.key.type,
      data: otherKey.key.getPublicSSH(),
    };
  },
  'no data that was signed': (ctx) => {
    ctx.blob = undefined;
  },
};

[
  { desc: 'RSA', clientKey: fixtureKey('id_rsa') },
  { desc: 'ECDSA', clientKey: fixtureKey('id_ecdsa') },
  { desc: 'Ed25519', clientKey: ed25519Key },
].forEach(({ desc, clientKey }) => {
  // What the client really sent is accepted
  {
    const { server } = setup(
      `publickey, ${desc}: valid signature`,
      {
        client: { username: 'foo', privateKey: clientKey.raw },
        server: serverCfg,
        debug,
      }
    );

    server.on('connection', mustCall((conn) => {
      conn.on('authentication', mustCall((ctx) => {
        if (ctx.method !== 'publickey')
          return ctx.reject();
        ctx.accept();
      }, 3)).on('ready', mustCall(() => {
        conn.end();
      }));
    }));
  }

  for (const [ how, forge ] of Object.entries(forgeries)) {
    const { client, server } = setup(
      `publickey, ${desc}: ${how}`,
      {
        client: { username: 'foo', privateKey: clientKey.raw },
        server: serverCfg,
        debug,
        noForceClientReady: true,
        noForceServerReady: true,
        noClientError: true,
      }
    );

    server.on('connection', mustCall((conn) => {
      conn.on('authentication', mustCall((ctx) => {
        if (ctx.method !== 'publickey')
          return ctx.reject();
        // The key query, which authenticates nobody, goes through as it is
        if (ctx.signature)
          forge(ctx);
        ctx.accept();
      }, 3)).on('ready', mustNotCall());
    }));

    client.on('ready', mustNotCall()).on('error', mustCall((err) => {
      assert.strictEqual(err.level, 'client-authentication');
      assert(/All configured authentication methods failed/.test(err.message),
             `Wrong error: ${err.message}`);
    }));
  }
});

// The same for hostbased, where the signature is the host's
{
  const clientKey = fixtureKey('id_rsa');
  const clientCfg = {
    username: 'foo',
    privateKey: clientKey.raw,
    localUsername: 'Local User',
    localHostname: 'Local Host',
  };

  {
    const { server } = setup(
      'hostbased: valid signature',
      { client: clientCfg, server: serverCfg, debug }
    );

    server.on('connection', mustCall((conn) => {
      conn.on('authentication', mustCall((ctx) => {
        if (ctx.method !== 'hostbased')
          return ctx.reject();
        ctx.accept();
      }, 3)).on('ready', mustCall(() => {
        conn.end();
      }));
    }));
  }

  {
    const { client, server } = setup(
      'hostbased: signature changed',
      {
        client: clientCfg,
        server: serverCfg,
        debug,
        noForceClientReady: true,
        noForceServerReady: true,
        noClientError: true,
      }
    );

    server.on('connection', mustCall((conn) => {
      conn.on('authentication', mustCall((ctx) => {
        if (ctx.method !== 'hostbased')
          return ctx.reject();
        forgeries['signature changed'](ctx);
        ctx.accept();
      }, 3)).on('ready', mustNotCall());
    }));

    client.on('ready', mustNotCall()).on('error', mustCall((err) => {
      assert.strictEqual(err.level, 'client-authentication');
    }));
  }
}
