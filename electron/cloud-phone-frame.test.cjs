const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createCloudPhoneFrames, frameArgs, frameSize, parseScreenSize, validSerial } = require("./cloud-phone-frame.cjs");

function fakeSpawn(replies, calls) {
  return (file, args) => {
    calls.push([file, ...args]);
    const reply = replies.shift();
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    process.nextTick(() => {
      if (reply.stdout) child.stdout.emit("data", Buffer.from(reply.stdout));
      if (reply.stderr) child.stderr.emit("data", Buffer.from(reply.stderr));
      child.emit("close", reply.code ?? 0);
    });
    return child;
  };
}

test("accepts only host:port ADB addresses", () => {
  assert.equal(validSerial("199.190.44.226:27617"), true);
  assert.equal(validSerial("phone.example.net:5555"), true);
  for (const bad of ["", "emulator-5554", "1.2.3.4:99999", "-s:1", "a b:1", "1.2.3.4:1;rm", undefined]) {
    assert.equal(validSerial(bad), false, String(bad));
  }
  assert.throws(() => frameArgs("x; reboot", { width: 240, height: 528 }));
});

test("keeps the screen's proportions in a small frame", () => {
  assert.deepEqual(parseScreenSize("Physical size: 1080x2400\r\n"), { width: 1080, height: 2400 });
  assert.deepEqual(parseScreenSize("Physical size: 1080x2400\nOverride size: 720x1600"), { width: 720, height: 1600 });
  assert.equal(parseScreenSize("error"), undefined);
  assert.deepEqual(frameSize({ width: 1080, height: 2400 }), { width: 240, height: 528 });
  assert.deepEqual(frameSize({ width: 720, height: 1440 }), { width: 240, height: 480 });
  assert.deepEqual(frameSize(undefined), { width: 240, height: 480 });
});

test("reads the screen size once, then records a small H.264 frame", async () => {
  const calls = [];
  const frames = createCloudPhoneFrames({
    adbPath: "/sdk/adb",
    spawnImpl: fakeSpawn([
      { stdout: "Physical size: 1080x2400\n" },
      { stdout: "\u0000\u0000\u0000\u0001frame-1" },
      { stdout: "\u0000\u0000\u0000\u0001frame-2" },
    ], calls),
  });
  assert.equal((await frames.capture("1.2.3.4:5555")).toString().slice(4), "frame-1");
  assert.equal((await frames.capture("1.2.3.4:5555")).toString().slice(4), "frame-2");
  assert.deepEqual(calls[0], ["/sdk/adb", "-s", "1.2.3.4:5555", "shell", "wm", "size"]);
  assert.deepEqual(calls[1], ["/sdk/adb", "-s", "1.2.3.4:5555", "exec-out",
    "screenrecord --size 240x528 --bit-rate 300000 --time-limit 1 --output-format=h264 -"]);
  assert.equal(calls.length, 3);
});

test("reports adb failures and missing adb", async () => {
  const failing = createCloudPhoneFrames({ adbPath: "/sdk/adb", spawnImpl: fakeSpawn([
    { stdout: "Physical size: 720x1440" }, { code: 1, stderr: "error: device offline" },
  ], []) });
  await assert.rejects(failing.capture("1.2.3.4:5555"), /device offline/);
  await assert.rejects(createCloudPhoneFrames({ adbPath: () => null }).capture("1.2.3.4:5555"), /not installed/);
  await assert.rejects(createCloudPhoneFrames({ adbPath: "/sdk/adb" }).capture("bad"), /Invalid/);
});
