import assert from "node:assert/strict";
import test from "node:test";
import tell from "./tell.js";

function setup({ hasUI = true, busy = false } = {}) {
  const commands = new Map();
  const messages = [];
  const notifications = [];
  tell({
    registerCommand: (name, command) => commands.set(name, command),
    sendMessage: (message, options) => messages.push({ message, options }),
    sendUserMessage: () => assert.fail("Must not request an agent turn"),
  });
  const ctx = {
    hasUI,
    isIdle: () => !busy,
    ui: { notify: (...args) => notifications.push(args) },
  };
  return { commands, messages, notifications, submit: args => commands.get("tell").handler(args, ctx) };
}

test("registers /tell and stores visible context without triggering a turn", async () => {
  const s = setup();
  assert.match(s.commands.get("tell").description, /without waking/);
  await s.submit("The app uses React.");
  assert.deepEqual(s.messages, [{
    message: { customType: "tell", content: "The app uses React.", display: true },
    options: { triggerTurn: false },
  }]);
  assert.deepEqual(s.notifications, []);
});

test("preserves multiline content, indentation, punctuation and trailing whitespace", async () => {
  const s = setup();
  const text = "First statement.\n\n  indented code\n/tell is literal here\n${notExpanded}\n";
  await s.submit(text);
  assert.equal(s.messages[0].message.content, text);
});

test("multiple statements are submitted independently in order", async () => {
  const s = setup();
  await s.submit("One");
  await s.submit("Two");
  assert.deepEqual(s.messages.map(m => m.message.content), ["One", "Two"]);
  assert.ok(s.messages.every(m => m.options.triggerTurn === false));
});

test("busy sessions also explicitly suppress steering and follow-up turns", async () => {
  const s = setup({ busy: true });
  await s.submit("For later.");
  assert.deepEqual(s.messages[0].options, { triggerTurn: false });
});

for (const text of ["", " \t\n"]) {
  test(`rejects blank text ${JSON.stringify(text)} without a model call`, async () => {
    const s = setup();
    await s.submit(text);
    assert.deepEqual(s.messages, []);
    assert.deepEqual(s.notifications, [["Usage: /tell <text>", "warning"]]);
  });
}

test("works without a UI", async () => {
  const s = setup({ hasUI: false });
  await s.submit("");
  await s.submit("Context");
  assert.equal(s.messages.length, 1);
  assert.deepEqual(s.notifications, []);
});
