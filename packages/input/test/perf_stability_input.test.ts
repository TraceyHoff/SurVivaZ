import { describe, expect, it } from "vitest";
import { InputSystem } from "../src/system.js";
import type { Device } from "../src/devices.js";

class MockDevice implements Device {
  readonly id = "mock";
  readonly deviceClass = "keyboardMouse" as const;
  connected = true;
  private controls = new Map<string, number>();
  set(c: string, v: number): void { if (v) this.controls.set(c, v); else this.controls.delete(c); }
  read(c: string): number { return this.controls.get(c) ?? 0; }
  *activeControls(): Iterable<string> { for (const [k, v] of this.controls) if (Math.abs(v) >= 0.5) yield k; }
  endFrame(): void {}
}

describe("InputSystem zero-alloc double-buffer & input buffering", () => {
  it("returns shared frozen empty state for unbound actions and tracks press/hold/release across ticks", () => {
    let now = 1000;
    const sys = new InputSystem({ now: () => now }, {
      actions: [{ name: "Attack", type: "button" }],
      contexts: [{ name: "Gameplay", priority: 0 }],
      profiles: [{
        id: "mock-kbm",
        deviceClass: "keyboardMouse",
        bindings: { Gameplay: [{ action: "Attack", control: "key.Space" }] },
      }],
    });
    const dev = new MockDevice();
    sys.addDevice(dev);
    sys.push("Gameplay");

    // Unbound actions return identical shared frozen object
    const u1 = sys.get("NonExistent");
    const u2 = sys.get("NonExistent");
    expect(u1).toBe(u2);

    // Tick 1: press
    dev.set("key.Space", 1);
    sys.update();
    expect(sys.pressed("Attack")).toBe(true);
    expect(sys.down("Attack")).toBe(true);
    expect(sys.pressedWithin("Attack", 120)).toBe(true);

    // Tick 2: held (40 ms later) — still within buffer window
    now += 40;
    sys.update();
    expect(sys.pressed("Attack")).toBe(false);
    expect(sys.down("Attack")).toBe(true);
    expect(sys.pressedWithin("Attack", 120)).toBe(true);
    expect(sys.consumeBuffered("Attack", 120)).toBe(true);
    // Consuming clears the buffer so it fires once
    expect(sys.consumeBuffered("Attack", 120)).toBe(false);

    // Tick 3: release
    now += 20;
    dev.set("key.Space", 0);
    sys.update();
    expect(sys.down("Attack")).toBe(false);
    expect(sys.get("Attack").released).toBe(true);

    // Tick 4: idle
    now += 20;
    sys.update();
    expect(sys.get("Attack").released).toBe(false);
  });

  it("expires buffered presses outside the window", () => {
    let now = 2000;
    const sys = new InputSystem({ now: () => now }, {
      actions: [{ name: "Interact", type: "button" }],
      contexts: [{ name: "Gameplay", priority: 0 }],
      profiles: [{
        id: "mock-kbm",
        deviceClass: "keyboardMouse",
        bindings: { Gameplay: [{ action: "Interact", control: "key.KeyE" }] },
      }],
    });
    const dev = new MockDevice();
    sys.addDevice(dev);
    sys.push("Gameplay");
    dev.set("key.KeyE", 1);
    sys.update();
    now += 200;
    dev.set("key.KeyE", 0);
    sys.update();
    expect(sys.pressedWithin("Interact", 120)).toBe(false);
    expect(sys.consumeBuffered("Interact", 120)).toBe(false);
  });
});
