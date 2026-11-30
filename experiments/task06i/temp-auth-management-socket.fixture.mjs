import { AsyncLocalStorage } from 'node:async_hooks';
import { Agent, request as httpsRequest } from 'node:https';
import { Duplex } from 'node:stream';

export const socketScenario = new AsyncLocalStorage();

// Node performs real HTTP serialization and parsing. Each request has its
// own socket and agent and cannot perform DNS, TCP or TLS network I/O.
export function request(options, onResponse) {
  const scenario = socketScenario.getStore();
  if (!scenario) throw new Error('OFFLINE_SOCKET_SCENARIO_REQUIRED');
  scenario.opened.push(options.hostname);
  class MemoryAgent extends Agent {
    createConnection() {
      let packet = Buffer.alloc(0);
      let responseCompleted = false;
      const socket = new Duplex({
        read() {},
        write(bytes, encoding, done) {
          if (bytes.length === 0) return done();
          scenario.nonemptyWrites.push(options.hostname);
          if (responseCompleted) return done();
          packet = Buffer.concat([packet, bytes]);
          const boundary = packet.indexOf('\r\n\r\n');
          if (boundary >= 0) {
            const headers = packet.subarray(0, boundary).toString('ascii');
            const length = Number(/^content-length: (\d+)\r?$/im.exec(headers)?.[1] ?? 0);
            if (packet.length >= boundary + 4 + length) {
              const body = packet.subarray(boundary + 4).toString('utf8');
              responseCompleted = true;
              const { status, payload } = scenario.reply(options, headers, body);
              const response = Buffer.from(payload);
              this.push(Buffer.from('HTTP/1.1 ' + status + ' Fixture\r\nConnection: close\r\nContent-Length: ' +
                response.length + '\r\n\r\n'));
              this.push(response);
              this.push(null);
            }
          }
          done();
        }
      });
      setImmediate(() => {
        scenario.beforeSecureConnect();
        socket.emit('secureConnect');
      });
      return socket;
    }
  }
  return httpsRequest({ ...options, agent: new MemoryAgent() }, onResponse);
}
