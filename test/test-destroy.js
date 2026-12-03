'use strict';

const assert = require('assert');
const net = require('net');

const Client = require('../lib/client.js');
const Server = require('../lib/server.js');

const {
  fixture,
  mustCall,
} = require('./common.js');

const hostKeys = [ fixture('ssh_host_rsa_key') ];

// A destroy() that does nothing leaves a socket open and the process running
setTimeout(() => {
  assert(false, 'Test timed out');
}, 10 * 1000).unref();

// A peer that is gone without closing: its socket is paused, so it reads
// neither our disconnect nor our FIN and never closes its side. After end() our
// socket stays half-closed until something destroys it

// Server side
{
  const server = new Server({ hostKeys }, mustCall((conn) => {
    conn.on('authentication', mustCall((ctx) => {
      ctx.accept();
    })).on('ready', mustCall(() => {
      const sock = conn._sock;
      peer.pause();
      conn.end();
      setTimeout(mustCall(() => {
        assert(!sock.destroyed, 'end() alone must not have freed the socket');
        assert(!sock.writable, 'Socket should be half-closed');
        conn.on('close', mustCall(() => {
          assert(sock.destroyed, 'Socket not destroyed');
          peer.destroy();
          server.close();
        }));
        assert.strictEqual(conn.destroy(), conn);
        // Again is harmless
        conn.destroy();
      }), 200);
    }));
  }));

  const peer = new net.Socket({ allowHalfOpen: true });
  const client = new Client();
  client.on('error', () => {});
  server.listen(0, 'localhost', mustCall(() => {
    peer.connect(server.address().port, 'localhost');
    client.connect({ username: 'foo', password: 'bar', sock: peer });
  }));
}

// Client side
{
  let serverSock;
  const server = net.createServer({ allowHalfOpen: true }, mustCall((sock) => {
    serverSock = sock;
    sshServer.injectSocket(sock);
    sock.on('error', () => {});
    client.on('close', () => sock.destroy());
  }));
  const sshServer = new Server({ hostKeys }, mustCall((conn) => {
    conn.on('authentication', mustCall((ctx) => {
      ctx.accept();
    })).on('error', () => {});
  }));

  const client = new Client();
  client.on('error', () => {}).on('ready', mustCall(() => {
    const sock = client._sock;
    serverSock.pause();
    client.end();
    setTimeout(mustCall(() => {
      assert(!sock.destroyed, 'end() alone must not have freed the socket');
      assert(!sock.writable, 'Socket should be half-closed');
      client.on('close', mustCall(() => {
        assert(sock.destroyed, 'Socket not destroyed');
        server.close();
      }));
      assert.strictEqual(client.destroy(), client);
      client.destroy();
    }), 200);
  }));
  server.listen(0, 'localhost', mustCall(() => {
    client.connect({
      host: 'localhost',
      port: server.address().port,
      username: 'foo',
      password: 'bar',
    });
  }));
}
