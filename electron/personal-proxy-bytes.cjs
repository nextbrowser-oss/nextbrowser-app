const net = require("node:net");
const { URL } = require("node:url");

// Only raw TCP reads/writes on a socket opened by the proxy connect job
// qualify. TLS-layer events would count the same data twice.
function createSocketCounter({ addresses, port, scheme, observe }) {
  const peers = new Set(addresses.map(ip => new URL("http://" + (net.isIPv6(ip) ? "[" + ip + "]" : ip)).hostname));
  const jobs = new Set();
  const sockets = new Set();
  const candidates = new Set();
  function matchesPeer(address) {
    if (typeof address !== "string") return false;
    const end = address.lastIndexOf(":");
    return Number(address.slice(end + 1)) === port && peers.has(address.slice(0, end));
  }
  let types, sources, offset;
  let tail = "", dropping = false;
  const maxLine = 256 * 1024;

  function line(value) {
    if (!value.startsWith("{")) return;
    try {
      if (!types) {
        if (!value.startsWith('{"constants":')) return;
        const constants = JSON.parse(value.replace(/,\s*$/, "") + "}").constants;
        types = constants.logEventTypes;
        sources = constants.logSourceType;
        offset = Number(constants.timeTickOffset);
        return;
      }
      // Avoid parsing request URLs, headers and other unrelated metadata.
      const match = /"type":(\d+)}[,]?\s*$/.exec(value);
      if (!match) return;
      const type = Number(match[1]);
      if (type !== types.HTTP_PROXY_CONNECT_JOB_CONNECT && type !== types.SOCKS_CONNECT_JOB_CONNECT &&
          type !== types.CONNECT_JOB && type !== types.TCP_CONNECT_JOB_CONNECTOR_CONNECT_START &&
          type !== types.TCP_CONNECT && type !== types.SOCKET_ALIVE && type !== types.SOCKET_BYTES_RECEIVED && type !== types.SOCKET_BYTES_SENT) return;
      const e = JSON.parse(value.replace(/,\s*$/, ""));
      const id = e.source.id;
      if (e.phase === 1 && type === (scheme === "http" ? types.HTTP_PROXY_CONNECT_JOB_CONNECT : types.SOCKS_CONNECT_JOB_CONNECT)) {
        jobs.add(id);
      } else if (type === types.CONNECT_JOB && e.phase === 2) {
        jobs.delete(id);
      } else if (type === types.TCP_CONNECT_JOB_CONNECTOR_CONNECT_START && jobs.has(id) && e.params?.source_dependency?.type === sources.SOCKET) {
        if (matchesPeer(e.params.address)) sockets.add(e.params.source_dependency.id);
      } else if (e.source.type === sources.SOCKET && type === types.SOCKET_ALIVE) {
        if (e.phase === 1 && jobs.has(e.params?.source_dependency?.id)) candidates.add(id);
        if (e.phase === 2) { sockets.delete(id); candidates.delete(id); }
      } else if (e.source.type === sources.SOCKET && type === types.TCP_CONNECT && e.phase === 2) {
        if (candidates.has(id) && matchesPeer(e.params?.remote_address)) sockets.add(id);
        if (sockets.has(id) && e.params?.remote_address) observe(new Date(Number(e.time) + offset).toISOString().slice(0, 10), 0, 0);
      } else if (e.source.type === sources.SOCKET && sockets.has(id)) {
        const received = type === types.SOCKET_BYTES_RECEIVED;
        if (!received && type !== types.SOCKET_BYTES_SENT) return;
        const bytes = e.params?.byte_count;
        const time = Number(e.time) + offset;
        if (Number.isSafeInteger(bytes) && bytes > 0 && Number.isFinite(time)) {
          observe(new Date(time).toISOString().slice(0, 10), received ? bytes : 0, received ? 0 : bytes);
        }
      }
    } catch { /* Ignore unsupported events and incomplete lines. */ }
  }
  return chunk => {
    const lines = chunk.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (tail.length + lines[i].length > maxLine) { tail = ""; dropping = true; }
      if (!dropping) tail += lines[i];
      if (i < lines.length - 1) {
        if (!dropping) line(tail);
        tail = "";
        dropping = false;
      }
    }
  };
}

module.exports = { createSocketCounter };

