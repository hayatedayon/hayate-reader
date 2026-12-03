// インスペクタを閉じる前に、送った命令と後片付けの応答を受け取ること。
import assert from "node:assert/strict";
import { test } from "node:test";
import { Session } from "./inspector.js";

class Socket extends EventTarget {
  readyState = WebSocket.OPEN;
  sent = [];
  closeCalls = 0;
  send(json) { this.sent.push(JSON.parse(json)); }
  reply(id, result = {}) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id, result }) })); }
  close() { this.closeCalls++; this.readyState = WebSocket.CLOSING; }
  finishClose() { this.readyState = WebSocket.CLOSED; this.dispatchEvent(new Event("close")); }
}

test("close drains the outstanding cleanup, then waits for the socket and shares its promise", async () => {
  const socket = new Socket();
  const session = new Session(socket, "cdp");
  socket.dispatchEvent(new Event("open"));
  await session.ready;
  const evaluated = session.evaluate("1");
  socket.reply(1, { result: { type: "number", value: 1 } });
  assert.equal(await evaluated, 1);
  assert.equal(socket.sent[1].method, "Runtime.releaseObjectGroup");
  let closed = false;
  const closing = session.close();
  closing.then(() => { closed = true; });
  assert.equal(session.close(), closing);
  assert.equal(socket.closeCalls, 0);
  await assert.rejects(session.call("Runtime.evaluate"), /closing/);
  socket.reply(2);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(socket.closeCalls, 1);
  assert.equal(closed, false);
  socket.finishClose();
  await closing;
  assert.equal(closed, true);
});

test("a disconnected socket rejects the pending command and can finish closing", async () => {
  const socket = new Socket();
  const session = new Session(socket, "cdp");
  socket.dispatchEvent(new Event("open"));
  await session.ready;
  const command = session.call("Runtime.evaluate");
  const rejected = assert.rejects(command, /closed the connection/);
  const closing = session.close();
  socket.finishClose();
  await rejected;
  await closing;
});

test("isOpen is true until the socket closes or close() is called", async () => {
  const socket = new Socket();
  const session = new Session(socket, "cdp");
  socket.dispatchEvent(new Event("open"));
  await session.ready;
  assert.equal(session.isOpen, true);
  const closing = session.close();
  assert.equal(session.isOpen, false);
  socket.finishClose();
  await closing;
  assert.equal(session.isOpen, false);
});
