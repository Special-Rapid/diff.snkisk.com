import assert from "node:assert/strict";
import test from "node:test";
import { compareInCloud } from "../src/cloud.ts";
import { eligibleForJob, unpackEdits } from "../src/job-edits.ts";

test("full-text jobs preflight fatal UTF-8 and independent code point budgets", () => {
  assert.equal(eligibleForJob(new Uint8Array()), true);
  assert.equal(eligibleForJob(Uint8Array.of(255)), false);
  assert.equal(eligibleForJob(Uint8Array.of(240, 159)), false);
  assert.equal(eligibleForJob(new TextEncoder().encode("x".repeat(65535) + "😀")), true);
  assert.equal(eligibleForJob(new Uint8Array(10_000_001)), false);
  assert.equal(eligibleForJob(new Uint8Array(40_000_001)), false);
  assert.equal(eligibleForJob(new TextEncoder().encode("😀".repeat(10_000_000))), true);
});

test("only complete pairs of edit streams cross the worker boundary", () => {
  for (const v of [[], [1], [16], [0, 1, 2, 3], [32, 0, 1, 0, 2]]) {
    assert.throws(() => unpackEdits(Uint32Array.from(v), true));
  }
  for (const v of [[0], [0,1,2]]) assert.throws(() => unpackEdits(Uint32Array.from(v), false));
  const frame = Uint32Array.of(16,0,2,0,4,4,8,6,10);
  assert.deepEqual(unpackEdits(frame,true),[frame.slice(1,5),frame.slice(5)]);
});

const inputs = { base: new Blob(["A"]), left: new File(["B"],"private.txt"), right: new Blob(["C"]) };

test("refused, mismatched and cancelled admissions do not upload a byte", async t => {
  for (const reason of ["429", "cancel", "mismatch"]) {
    const controller = new AbortController();
    const calls = [];
    const mock = t.mock.method(globalThis,"fetch",async (url, init) => {
      calls.push(init.method);
      if (url.endsWith("/cancel")) return new Response();
      if (reason === "429") return new Response(null,{status:429});
      const {id,mode} = JSON.parse(init.body);
      if (reason === "cancel") controller.abort();
      return Response.json({id: reason === "mismatch" ? "wrong" : id, mode, phase:"uploading"},{status:201});
    });
    const sent = t.mock.fn();
    await assert.rejects(compareInCloud(3,inputs,controller.signal,"proof",sent));
    assert.equal(sent.mock.callCount(),0);
    assert.deepEqual(calls,["POST","POST"]);
    mock.mock.restore();
  }
});

test("only the reserved comparison can release its result", async t => {
  for (const change of [null, { id: "other" }, { mode: 3 }, { phase: ["ready"] }, { phase: "unknown" }]) {
    const events = [];
    const mock = t.mock.method(globalThis, "fetch", async (url, init) => {
      events.push(url.split("/").pop());
      if (url === "/api/jobs") {
        const { id, mode } = JSON.parse(init.body);
        return Response.json({ id, mode, phase: "uploading" }, { status: 201 });
      }
      if (url.endsWith("/status")) {
        return Response.json(change && { id: url.split("/")[3], mode: 2, phase: "ready", ...change });
      }
      return new Response();
    });
    await assert.rejects(compareInCloud(2, inputs, new AbortController().signal, "proof", () => {}));
    assert.deepEqual(events, ["jobs", "left", "right", "compare", "status", "cancel"]);
    mock.mock.restore();
  }
});

test("bounded uploads omit filenames, validate results and always request cleanup", async t => {
  for (const size of [4, 12, 67108868]) {
    const events = [];
    const mock = t.mock.method(globalThis,"fetch",async (url, init) => {
      assert.equal(init.redirect,"error");
      assert.equal(init.cache,"no-store");
      events.push(url.split("/").pop());
      if(url === "/api/jobs") {
        assert.ok(!init.body.includes("private.txt"));
        const {id,mode,consent,sizes}=JSON.parse(init.body);
        assert.equal(consent,true);
        assert.deepEqual(sizes,{base:1,left:1,right:1});
        return Response.json({id,mode,phase:"uploading"},{status:201});
      }
      if(init.method === "PUT") {
        assert.equal(init.body.name,undefined);
        assert.equal(init.body.type,"application/octet-stream");
      }
      if(url.endsWith("/status"))return Response.json({id:url.split("/")[3],mode:3,phase:"ready"});
      if(url.endsWith("/result"))return new Response(new Uint8Array(4),{headers:{
        "Content-Length":String(size),"Content-Type":"application/octet-stream",
      }});
      return new Response();
    });
    const result=compareInCloud(3,inputs,new AbortController().signal,"proof",()=>events.push("sending"));
    if(size===4)assert.deepEqual(await result,Uint32Array.of(0));
    else await assert.rejects(result);
    assert.deepEqual(events,["jobs","sending","base","left","right","compare","status","result","cancel"]);
    mock.mock.restore();
  }
});
