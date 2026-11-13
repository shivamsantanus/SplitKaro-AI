// In-memory RESP2 stand-in for Redis, so local tests never touch the shared
// cloud Redis in .env. No dependencies; data lives only as long as the process.
// Usage (from expense-ai/): node scripts/dev-redis.mjs [port | --port N] [--chaos]   (default 6399,
// or DEV_REDIS_PORT). Then run the app/scripts with REDIS_URL=redis://127.0.0.1:<port>.
// --chaos (or DEV_REDIS_CHAOS=1) enables the DEVCTL fault-injection commands used by the
// resilience e2e area. Each affects every connection except the one that sent it:
//   DEVCTL HANG <ms> [DROP]     hold input and output; at the deadline process it (DROP: close those sockets)
//   DEVCTL DOWN <ms>            close every socket now and refuse new ones until the deadline
//   DEVCTL ERROR <ms> [cmd ...] reply -ERR to the listed commands (default: all)
//   DEVCTL RESET                end the current fault now (as if its deadline had passed)
//   DEVCTL STATS                JSON: open connections, and each subscribed one's id and channels (read-only)
import net from "node:net";

const argv = process.argv.slice(2);
const portFlag = argv.indexOf("--port");
const portArg = portFlag >= 0 ? argv[portFlag + 1] : argv.find((arg) => /^\d+$/.test(arg));
const port = Number(portArg ?? process.env.DEV_REDIS_PORT ?? 6399);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`dev-redis: invalid port "${portArg ?? process.env.DEV_REDIS_PORT}"`);
  process.exit(1);
}
const CHAOS = argv.includes("--chaos") || process.env.DEV_REDIS_CHAOS === "1";
const store = new Map(); // key -> { value: Buffer, expiresAt: number | null }
const channels = new Map(); // channel -> Set<Conn>

const ok = () => "+OK\r\n";
const err = (message) => `-${message}\r\n`;
const int = (n) => `:${n}\r\n`;
const nil = () => "$-1\r\n";
const bulk = (value) => {
  if (value === null || value === undefined) return nil();
  const buf = Buffer.isBuffer(value) ? value : Buffer.from(String(value));
  return Buffer.concat([Buffer.from(`$${buf.length}\r\n`), buf, Buffer.from("\r\n")]);
};
const array = (items) => {
  if (items === null) return "*-1\r\n";
  return Buffer.concat([Buffer.from(`*${items.length}\r\n`), ...items.map(toBuffer)]);
};
const toBuffer = (reply) => (Buffer.isBuffer(reply) ? reply : Buffer.from(reply));

const WRONG_ARGS = (name) => err(`ERR wrong number of arguments for '${name}' command`);
const NOT_INTEGER = err("ERR value is not an integer or out of range");
const SYNTAX = err("ERR syntax error");

function liveEntry(key) {
  const entry = store.get(key);
  if (!entry) return null;
  if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
    store.delete(key);
    return null;
  }
  return entry;
}

// Redis glob: * ? [abc] [^a] [a-z] and backslash escapes.
function globToRegExp(pattern) {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "*") re += ".*";
    else if (c === "?") re += ".";
    else if (c === "\\" && i + 1 < pattern.length) re += "\\" + pattern[++i];
    else if (c === "[") {
      const end = pattern.indexOf("]", i + 1);
      if (end === -1) re += "\\[";
      else {
        let cls = pattern.slice(i + 1, end).replace(/\\/g, "\\\\");
        if (cls.startsWith("^")) cls = "^" + cls.slice(1);
        re += `[${cls}]`;
        i = end;
      }
    } else re += c.replace(/[.+^${}()|\\/]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "s");
}

function parseInteger(buf) {
  const s = buf.toString();
  return /^-?\d+$/.test(s) ? Number(s) : NaN;
}

const COMMANDS = {
  ping: (args) => (args.length ? bulk(args[0]) : "+PONG\r\n"),
  echo: (args) => (args.length === 1 ? bulk(args[0]) : WRONG_ARGS("echo")),
  // node-redis v5 handshake (CLIENT SETINFO) and URL-driven SELECT/AUTH.
  client: () => ok(),
  select: () => ok(),
  auth: () => ok(),
  get: (args) => {
    if (args.length !== 1) return WRONG_ARGS("get");
    return bulk(liveEntry(args[0].toString())?.value ?? null);
  },
  set: (args) => {
    if (args.length < 2) return WRONG_ARGS("set");
    const key = args[0].toString();
    let expiresAt = null;
    let keepTtl = false;
    let mode = null;
    for (let i = 2; i < args.length; i++) {
      const opt = args[i].toString().toLowerCase();
      if (opt === "ex" || opt === "px") {
        const n = i + 1 < args.length ? parseInteger(args[++i]) : NaN;
        if (!Number.isSafeInteger(n) || n <= 0) return err("ERR invalid expire time in 'set' command");
        expiresAt = Date.now() + (opt === "ex" ? n * 1000 : n);
      } else if (opt === "nx" || opt === "xx") mode = opt;
      else if (opt === "keepttl") keepTtl = true;
      else return SYNTAX;
    }
    const existing = liveEntry(key);
    if ((mode === "nx" && existing) || (mode === "xx" && !existing)) return nil();
    if (keepTtl && existing) expiresAt = existing.expiresAt;
    store.set(key, { value: args[1], expiresAt });
    return ok();
  },
  setex: (args) => {
    if (args.length !== 3) return WRONG_ARGS("setex");
    const seconds = parseInteger(args[1]);
    if (!Number.isSafeInteger(seconds) || seconds <= 0) return err("ERR invalid expire time in 'setex' command");
    store.set(args[0].toString(), { value: args[2], expiresAt: Date.now() + seconds * 1000 });
    return ok();
  },
  del: (args) => {
    if (!args.length) return WRONG_ARGS("del");
    let removed = 0;
    for (const key of args) if (liveEntry(key.toString()) && store.delete(key.toString())) removed++;
    return int(removed);
  },
  exists: (args) => {
    if (!args.length) return WRONG_ARGS("exists");
    return int(args.filter((key) => liveEntry(key.toString())).length);
  },
  keys: (args) => {
    if (args.length !== 1) return WRONG_ARGS("keys");
    let re;
    try {
      re = globToRegExp(args[0].toString());
    } catch {
      return err("ERR invalid pattern");
    }
    return array([...store.keys()].filter((key) => liveEntry(key) && re.test(key)).map(bulk));
  },
  expire: (args) => {
    if (args.length !== 2) return WRONG_ARGS("expire");
    const seconds = parseInteger(args[1]);
    if (!Number.isSafeInteger(seconds)) return NOT_INTEGER;
    const key = args[0].toString();
    const entry = liveEntry(key);
    if (!entry) return int(0);
    if (seconds <= 0) store.delete(key);
    else entry.expiresAt = Date.now() + seconds * 1000;
    return int(1);
  },
  ttl: (args) => {
    if (args.length !== 1) return WRONG_ARGS("ttl");
    const entry = liveEntry(args[0].toString());
    if (!entry) return int(-2);
    if (entry.expiresAt === null) return int(-1);
    return int(Math.round((entry.expiresAt - Date.now()) / 1000));
  },
  incr: (args) => {
    if (args.length !== 1) return WRONG_ARGS("incr");
    const key = args[0].toString();
    const entry = liveEntry(key);
    const current = entry ? parseInteger(entry.value) : 0;
    if (!Number.isSafeInteger(current)) return NOT_INTEGER;
    const next = current + 1;
    store.set(key, { value: Buffer.from(String(next)), expiresAt: entry?.expiresAt ?? null });
    return int(next);
  },
  dbsize: () => int([...store.keys()].filter((key) => liveEntry(key)).length),
  flushall: () => {
    store.clear();
    return ok();
  },
  flushdb: () => {
    store.clear();
    return ok();
  },
  publish: (args) => {
    if (args.length !== 2) return WRONG_ARGS("publish");
    const subscribers = channels.get(args[0].toString());
    if (!subscribers) return int(0);
    const message = array([bulk("message"), bulk(args[0]), bulk(args[1])]);
    for (const conn of subscribers) conn.write(message);
    return int(subscribers.size);
  },
};

// A handler bug must cost one -ERR reply, not the whole stand-in.
function run(handler, args) {
  try {
    return handler(args);
  } catch (error) {
    return err(`ERR ${error instanceof Error ? error.message : "internal error"}`);
  }
}

const PUBSUB_ALLOWED = new Set(["subscribe", "unsubscribe", "ping", "quit", "reset"]);

const conns = new Set();
let nextConnId = 1;
const DEVCTL_MAX_MS = 600_000;
const chaos = { mode: null, owner: null, drop: false, commands: null, timer: null, held: new Set() };
const isAffected = (conn, mode) => chaos.mode === mode && conn !== chaos.owner;

function endChaos() {
  const { mode, drop, held, timer } = chaos;
  clearTimeout(timer);
  Object.assign(chaos, { mode: null, owner: null, drop: false, commands: null, timer: null, held: new Set() });
  if (mode !== "hang") return;
  for (const conn of held) {
    if (drop) conn.socket.destroy();
    else conn.release();
  }
}

function startChaos(owner, mode, ms, options = {}) {
  endChaos();
  Object.assign(chaos, { mode, owner, ...options });
  chaos.timer = setTimeout(endChaos, ms);
  if (mode === "down") for (const conn of conns) if (conn !== owner) conn.socket.destroy();
}

class Conn {
  constructor(socket) {
    this.socket = socket;
    this.id = nextConnId++;
    this.buffer = Buffer.alloc(0);
    this.subscriptions = new Set();
    this.queue = null; // non-null while inside MULTI
    this.queueFailed = false;
    this.outbox = []; // replies and pub/sub messages held during DEVCTL HANG
    conns.add(this);
    socket.on("data", (chunk) => this.onData(chunk));
    socket.on("close", () => this.closed());
    socket.on("error", () => this.closed());
  }

  // A socket that closes while held loses its buffered input, like a half-open link: those
  // commands never ran, which is what a client that gave up on them must be able to rely on.
  closed() {
    conns.delete(this);
    chaos.held.delete(this);
    this.buffer = Buffer.alloc(0);
    this.outbox = [];
    this.unsubscribeAll();
  }

  write(reply) {
    if (this.socket.destroyed) return;
    if (isAffected(this, "hang")) {
      this.outbox.push(toBuffer(reply));
      chaos.held.add(this);
      return;
    }
    this.socket.write(toBuffer(reply));
  }

  release() {
    if (this.socket.destroyed) return;
    for (const reply of this.outbox) this.socket.write(reply);
    this.outbox = [];
    this.drain();
  }

  onData(chunk) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    if (isAffected(this, "hang")) {
      chaos.held.add(this);
      return;
    }
    this.drain();
  }

  drain() {
    for (;;) {
      let parsed;
      try {
        parsed = this.parseOne();
      } catch {
        this.write(err("ERR Protocol error"));
        this.socket.destroy();
        return;
      }
      if (!parsed) return;
      this.buffer = this.buffer.subarray(parsed.consumed);
      if (parsed.args.length) this.execute(parsed.args);
    }
  }

  // Returns null until a whole command has arrived (clients pipeline and split frames).
  parseOne() {
    const buf = this.buffer;
    if (!buf.length) return null;
    const lineEnd = (from) => {
      const at = buf.indexOf("\r\n", from);
      return at === -1 ? null : at;
    };

    // RESP arrays only. Inline commands would let any web page drive this server with
    // a cross-protocol POST to 127.0.0.1 (real Redis has a POST/Host: guard for that).
    if (buf[0] !== 0x2a /* '*' */) throw new Error("expected RESP array");

    const headerEnd = lineEnd(0);
    if (headerEnd === null) return null;
    const count = Number(buf.subarray(1, headerEnd).toString());
    if (!Number.isInteger(count)) throw new Error("bad array length");
    let pos = headerEnd + 2;
    const args = [];
    for (let i = 0; i < count; i++) {
      if (pos >= buf.length) return null;
      if (buf[pos] !== 0x24 /* '$' */) throw new Error("expected bulk string");
      const lenEnd = lineEnd(pos);
      if (lenEnd === null) return null;
      const len = Number(buf.subarray(pos + 1, lenEnd).toString());
      if (!Number.isInteger(len) || len < 0) throw new Error("bad bulk length");
      const start = lenEnd + 2;
      if (buf.length < start + len + 2) return null;
      args.push(Buffer.from(buf.subarray(start, start + len)));
      pos = start + len + 2;
    }
    return { args, consumed: pos };
  }

  execute(args) {
    const name = args[0].toString().toLowerCase();
    const rest = args.slice(1);

    if (isAffected(this, "error") && name !== "quit" && (!chaos.commands || chaos.commands.has(name))) {
      if (name === "exec" || name === "discard") this.queue = null;
      else if (this.queue) this.queueFailed = true;
      return this.write(err("ERR devctl injected"));
    }
    if (name === "devctl") return this.devctl(rest);

    if (this.subscriptions.size && !PUBSUB_ALLOWED.has(name)) {
      this.write(err(`ERR Can't execute '${name}': only (P|S)SUBSCRIBE / (P|S)UNSUBSCRIBE / PING / QUIT / RESET are allowed in this context`));
      return;
    }

    if (name === "quit") {
      this.write(ok());
      this.socket.end();
      return;
    }
    if (name === "reset") {
      this.unsubscribeAll();
      this.queue = null;
      return this.write("+RESET\r\n");
    }
    if (name === "subscribe") return this.subscribe(rest);
    if (name === "unsubscribe") return this.unsubscribe(rest);
    if (name === "ping" && this.subscriptions.size) {
      this.write(array([bulk("pong"), bulk(rest[0] ?? "")]));
      return;
    }

    if (name === "multi") {
      if (this.queue) return this.write(err("ERR MULTI calls can not be nested"));
      this.queue = [];
      this.queueFailed = false;
      return this.write(ok());
    }
    if (name === "discard") {
      if (!this.queue) return this.write(err("ERR DISCARD without MULTI"));
      this.queue = null;
      return this.write(ok());
    }
    if (name === "exec") {
      if (!this.queue) return this.write(err("ERR EXEC without MULTI"));
      const queued = this.queue;
      const failed = this.queueFailed;
      this.queue = null;
      if (failed) return this.write(err("EXECABORT Transaction discarded because of previous errors."));
      // Single-threaded, so running the queue back to back is atomic like real Redis.
      return this.write(array(queued.map(([cmd, cmdArgs]) => toBuffer(run(COMMANDS[cmd], cmdArgs)))));
    }

    // Own properties only, so names like __proto__ or constructor aren't "commands".
    const handler = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
    if (this.queue) {
      if (!handler) {
        this.queueFailed = true;
        return this.write(err(`ERR unknown command '${name}'`));
      }
      this.queue.push([name, rest]);
      return this.write("+QUEUED\r\n");
    }
    if (!handler) return this.write(err(`ERR unknown command '${name}'`));
    this.write(run(handler, rest));
  }

  devctl(rest) {
    if (!CHAOS) return this.write(err("ERR unknown command 'devctl'"));
    if (this.queue || this.subscriptions.size) return this.write(err("ERR DEVCTL is not allowed in this context"));
    const sub = rest[0]?.toString().toLowerCase();
    if (sub === "reset" && rest.length === 1) {
      endChaos();
      return this.write(ok());
    }
    if (sub === "stats" && rest.length === 1) {
      const live = [...conns].filter((conn) => !conn.socket.destroyed);
      const subscribed = live.filter((conn) => conn.subscriptions.size)
        .map((conn) => ({ id: conn.id, channels: [...conn.subscriptions] }));
      return this.write(bulk(JSON.stringify({ connections: live.length, subscribed })));
    }
    if (sub !== "hang" && sub !== "down" && sub !== "error") {
      return this.write(err("ERR DEVCTL expects HANG <ms> [DROP], DOWN <ms>, ERROR <ms> [cmd ...], RESET or STATS"));
    }
    const ms = rest.length > 1 ? parseInteger(rest[1]) : NaN;
    if (!Number.isSafeInteger(ms) || ms < 1 || ms > DEVCTL_MAX_MS) {
      return this.write(err(`ERR DEVCTL <ms> must be an integer from 1 to ${DEVCTL_MAX_MS}`));
    }
    const extra = rest.slice(2).map((arg) => arg.toString().toLowerCase());
    if (sub === "hang") {
      if (extra.length > 1 || (extra.length === 1 && extra[0] !== "drop")) return this.write(SYNTAX);
      startChaos(this, "hang", ms, { drop: extra.length === 1 });
    } else if (sub === "down") {
      if (extra.length) return this.write(SYNTAX);
      startChaos(this, "down", ms);
    } else {
      startChaos(this, "error", ms, { commands: extra.length ? new Set(extra) : null });
    }
    this.write(ok());
  }

  subscribe(names) {
    if (!names.length) return this.write(WRONG_ARGS("subscribe"));
    for (const raw of names) {
      const channel = raw.toString();
      this.subscriptions.add(channel);
      if (!channels.has(channel)) channels.set(channel, new Set());
      channels.get(channel).add(this);
      this.write(array([bulk("subscribe"), bulk(raw), int(this.subscriptions.size)]));
    }
  }

  unsubscribe(names) {
    const targets = names.length ? names.map((n) => n.toString()) : [...this.subscriptions];
    if (!targets.length) {
      this.write(array([bulk("unsubscribe"), nil(), int(0)]));
      return;
    }
    for (const channel of targets) {
      this.subscriptions.delete(channel);
      const set = channels.get(channel);
      set?.delete(this);
      if (set && !set.size) channels.delete(channel);
      this.write(array([bulk("unsubscribe"), bulk(channel), int(this.subscriptions.size)]));
    }
  }

  unsubscribeAll() {
    for (const channel of this.subscriptions) {
      const set = channels.get(channel);
      set?.delete(this);
      if (set && !set.size) channels.delete(channel);
    }
    this.subscriptions.clear();
  }
}

// Lazy expiry alone would let never-read keys pile up in a long dev session.
setInterval(() => {
  for (const key of store.keys()) liveEntry(key);
}, 60_000).unref();

const server = net.createServer((socket) => {
  if (chaos.mode === "down") {
    socket.on("error", () => {});
    socket.destroy();
    return;
  }
  new Conn(socket);
});
server.on("error", (error) => {
  console.error(`dev-redis: ${error.message}`);
  process.exit(1);
});
// Loopback only: the stand-in has no auth, so it must never be reachable from the LAN.
server.listen(port, "127.0.0.1", () => {
  console.log(`dev-redis listening on redis://127.0.0.1:${port}${CHAOS ? " (DEVCTL chaos commands enabled)" : ""}`);
});
