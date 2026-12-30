import { describe, expect, it } from "vitest";
import {
  adbSerialFromConnect, cloudPhoneAdbConnectArgs, cloudPhoneInChat, cloudPhoneSelection, shouldConnectAdb, cloudPhoneStatus, filterCloudPhones, sortCloudPhones,
} from "./cloudPhones";

const phones = [
  { id: "3", name: "Phone 10", status: "Stopped" },
  { id: "1", name: "Phone 2", status: "Running" },
  { id: "2", name: "Android EU", folderId: "f1", status: "stopped" },
];

describe("cloud phones", () => {
  it("prefers a live status check over the list status", () => {
    expect(cloudPhoneStatus(phones[0])).toBe("stopped");
    expect(cloudPhoneStatus(phones[0], "starting")).toBe("starting");
    expect(cloudPhoneStatus(phones[1], "unknown")).toBe("running");
  });

  it("lists running phones first, then the rest by name", () => {
    const sorted = sortCloudPhones(phones, phone => cloudPhoneStatus(phone));
    expect(sorted.map(phone => phone.name)).toEqual(["Phone 2", "Android EU", "Phone 10"]);
  });

  it("filters by every word of the query", () => {
    expect(filterCloudPhones(phones, "phone 1").map(phone => phone.id)).toEqual(["3"]);
    expect(filterCloudPhones(phones, "  ")).toHaveLength(3);
  });

  it("marks only the workspace's active phone as used in chat", () => {
    const selection = cloudPhoneSelection(phones[2]);
    expect(selection).toEqual({ kind: "mobile", id: "2", name: "Android EU", folderId: "f1" });
    expect(cloudPhoneInChat(phones[2], selection)).toBe(true);
    expect(cloudPhoneInChat(phones[2], { ...selection, active: false })).toBe(false);
    expect(cloudPhoneInChat(phones[2], { ...selection, kind: "browser" })).toBe(false);
    expect(cloudPhoneInChat(phones[0], selection)).toBe(false);
  });

  it("connects ADB for a preview at most once a minute per phone", () => {
    expect(cloudPhoneAdbConnectArgs(cloudPhoneSelection(phones[2]))).toEqual([
      "--runtime", "multilogin", "--multilogin-folder-id", "f1", "--format", "json", "mobile", "adb", "connect", "2",
    ]);
    expect(shouldConnectAdb("p", 1_000)).toBe(true);
    expect(shouldConnectAdb("p", 30_000)).toBe(false);
    expect(shouldConnectAdb("other", 30_000)).toBe(true);
    expect(shouldConnectAdb("p", 61_001)).toBe(true);
  });

  it("finds the ADB address in the connect reply, preferring address-like keys", () => {
    expect(adbSerialFromConnect(JSON.stringify({ ok: true, data: { mobile_adb: { serial: "199.190.44.226:27617" } } }))).toBe("199.190.44.226:27617");
    expect(adbSerialFromConnect(JSON.stringify({ data: { proxy: "10.0.0.1:8080", adb_address: "1.2.3.4:5555" } }))).toBe("1.2.3.4:5555");
    expect(adbSerialFromConnect(JSON.stringify({ data: { host: "x", note: "phone.example.net:20934" } }))).toBe("phone.example.net:20934");
    expect(adbSerialFromConnect(JSON.stringify({ ok: true, data: { status: "connected" } }))).toBeUndefined();
    expect(adbSerialFromConnect("not json")).toBeUndefined();
  });
});
