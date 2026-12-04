'use strict';

const assert = require('assert');

const {
  fixture,
  fixtureKey,
  mustCall,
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

// What the server tells a client about public key algorithms: the list it
// accepts (server-sig-algs) and, in its answer to a key query, the algorithm
// of that query (RFC 4252, 7). OpenSSH 10 drops the connection when the answer
// names another one, as 'ssh-rsa' for a query with 'rsa-sha2-512'.
[
  { desc: 'RSA', clientKey: fixtureKey('id_rsa'), queried: 'rsa-sha2-256' },
  { desc: 'ECDSA', clientKey: fixtureKey('id_ecdsa') },
  { desc: 'Ed25519', clientKey: ed25519Key },
].forEach(({ desc, clientKey, queried }) => {
  const { client, server } = setup(
    `publickey, ${desc}: algorithm names sent by the server`,
    {
      client: { username: 'foo', privateKey: clientKey.raw },
      server: serverCfg,
      debug,
    }
  );

  // The key type, which is what the application is given as `ctx.key.algo`
  const keyType = clientKey.key.type;
  const expected = queried || keyType;

  server.on('connection', mustCall((conn) => {
    conn.on('authentication', mustCall((ctx) => {
      if (ctx.method !== 'publickey')
        return ctx.reject();
      assert.strictEqual(ctx.key.algo, keyType);
      ctx.accept();
    }, 3)).on('ready', mustCall(() => {
      conn.end();
    }));
  }));

  // The handlers exist once the socket is connected, before anything is read
  client.on('connect', mustCall(() => {
    const handlers = client._protocol._handlers;

    const onExtInfo = handlers.EXT_INFO;
    handlers.EXT_INFO = mustCall((p, exts) => {
      const ext = exts.find((e) => e.name === 'server-sig-algs');
      assert(ext, 'Missing server-sig-algs');
      assert.deepStrictEqual(ext.algs, [
        'ssh-ed25519',
        'ecdsa-sha2-nistp256',
        'ecdsa-sha2-nistp384',
        'ecdsa-sha2-nistp521',
        'rsa-sha2-512',
        'rsa-sha2-256',
        'ssh-rsa',
        'ssh-dss',
      ]);
      onExtInfo(p, exts);
    });

    const onPKOK = handlers.USERAUTH_PK_OK;
    handlers.USERAUTH_PK_OK = mustCall((p, keyAlgo, key) => {
      assert.strictEqual(keyAlgo, expected);
      assert.deepStrictEqual(key, clientKey.key.getPublicSSH());
      onPKOK(p, keyAlgo, key);
    });
  }));
});
